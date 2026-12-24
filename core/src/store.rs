//! Stockage local : SQLite pour les documents et l'index, fichiers rangés par empreinte.
#[cfg(not(target_arch = "wasm32"))]
use anyhow::Context;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub struct Store {
    pub db: Connection,
    pub dir: PathBuf,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS snapshots(board TEXT PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS updates(seq INTEGER PRIMARY KEY, board TEXT NOT NULL, data BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS updates_board ON updates(board, seq);
CREATE TABLE IF NOT EXISTS boards(
  id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '{}',
  parent TEXT, trashed INTEGER NOT NULL DEFAULT 0, viewed INTEGER NOT NULL DEFAULT 0,
  modified INTEGER NOT NULL DEFAULT 0, project TEXT, pushed BLOB, cards INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS boards_parent ON boards(parent);
CREATE TABLE IF NOT EXISTS items(
  rid INTEGER PRIMARY KEY, board TEXT NOT NULL, item TEXT NOT NULL, type TEXT NOT NULL,
  body TEXT NOT NULL, labels TEXT NOT NULL, modified INTEGER NOT NULL, due INTEGER, remind INTEGER,
  who TEXT, done INTEGER NOT NULL DEFAULT 0, ref TEXT, sync TEXT, trashed INTEGER NOT NULL DEFAULT 0,
  UNIQUE(board, item));
CREATE INDEX IF NOT EXISTS items_sync ON items(sync) WHERE sync IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_remind ON items(remind) WHERE remind IS NOT NULL;
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(body, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
CREATE TABLE IF NOT EXISTS files(hash TEXT NOT NULL, board TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY(hash, board, item)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS uploads(project TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(project, hash)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, root TEXT NOT NULL, relay TEXT NOT NULL, secret BLOB NOT NULL,
  signer BLOB, verifier BLOB NOT NULL, role TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', since INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS labels(id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notices(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, board TEXT, item TEXT, body TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS claude_log(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, board TEXT NOT NULL, title TEXT NOT NULL,
  what TEXT NOT NULL, undo TEXT, undone INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS versions(id INTEGER PRIMARY KEY, board TEXT NOT NULL, at INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '',
  cards INTEGER NOT NULL DEFAULT 0, data BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS versions_board ON versions(board, at);
CREATE TABLE IF NOT EXISTS version_files(version INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(hash, version)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
";

impl Store {
    pub fn open(dir: &Path) -> Result<Self> {
        #[cfg(not(target_arch = "wasm32"))]
        std::fs::create_dir_all(dir.join("files")).context("dossier de données")?;
        let db = Connection::open(dir.join("creanote.db"))?;
        // Le stockage d'un navigateur ne permet pas le journal partagé.
        let journal = if cfg!(target_arch = "wasm32") { "TRUNCATE" } else { "WAL" };
        db.execute_batch(&format!(
            "PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode={journal}; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-2000; PRAGMA foreign_keys=ON;",
        ))?;
        #[cfg(target_arch = "wasm32")]
        db.execute_batch(files::SCHEMA)?;
        db.execute_batch(SCHEMA)?;
        // Colonne ajoutée par la 0.1.2.
        if !db.prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name='gone'")?.exists([])? {
            db.execute_batch("ALTER TABLE projects ADD COLUMN gone INTEGER NOT NULL DEFAULT 0")?;
        }
        // Colonnes ajoutées par la 0.1.3.
        if !db.prepare("SELECT 1 FROM pragma_table_info('boards') WHERE name='unsorted'")?.exists([])? {
            db.execute_batch(
                "ALTER TABLE boards ADD COLUMN subs INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE boards ADD COLUMN unsorted INTEGER NOT NULL DEFAULT 0;",
            )?;
        }
        // Colonne ajoutée par la 0.1.5.
        if !db.prepare("SELECT 1 FROM pragma_table_info('items') WHERE name='inside'")?.exists([])? {
            db.execute_batch("ALTER TABLE items ADD COLUMN inside TEXT")?;
        }
        Ok(Self { db, dir: dir.into() })
    }

    pub fn kv(&self, k: &str) -> Option<Value> {
        let s: Option<String> =
            self.db.query_row("SELECT v FROM kv WHERE k=?", [k], |r| r.get(0)).optional().ok().flatten();
        s.and_then(|s| serde_json::from_str(&s).ok())
    }
    pub fn set_kv(&self, k: &str, v: &Value) -> Result<()> {
        self.db.execute("INSERT INTO kv VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v=?2", params![k, v.to_string()])?;
        Ok(())
    }

    #[allow(clippy::type_complexity)]
    pub fn load_board(&self, id: &str) -> Result<Option<(Option<Vec<u8>>, Vec<Vec<u8>>)>> {
        let snap: Option<Vec<u8>> =
            self.db.query_row("SELECT data FROM snapshots WHERE board=?", [id], |r| r.get(0)).optional()?;
        let mut st = self.db.prepare_cached("SELECT data FROM updates WHERE board=? ORDER BY seq")?;
        let ups = st.query_map([id], |r| r.get(0))?.collect::<Result<Vec<Vec<u8>>, _>>()?;
        Ok(if snap.is_none() && ups.is_empty() { None } else { Some((snap, ups)) })
    }
    pub fn append_update(&self, id: &str, data: &[u8]) -> Result<()> {
        self.db.prepare_cached("INSERT INTO updates(board,data) VALUES(?,?)")?.execute(params![id, data])?;
        Ok(())
    }
    pub fn write_snapshot(&self, id: &str, data: &[u8]) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        tx.execute("INSERT INTO snapshots VALUES(?1,?2) ON CONFLICT(board) DO UPDATE SET data=?2", params![id, data])?;
        tx.execute("DELETE FROM updates WHERE board=?", [id])?;
        tx.commit()?;
        Ok(())
    }

    // --- Fichiers -------------------------------------------------------------

    /// Un même fichier n'est stocké qu'une fois, même utilisé sur dix tableaux.
    pub fn put_file(&self, data: &[u8]) -> Result<String> {
        let hash = blake3::hash(data).to_hex().to_string();
        if !self.has_file(&hash) {
            self.write_file(&hash, data)?;
        }
        Ok(hash)
    }

    pub fn labels(&self) -> Result<Value> {
        let mut st = self.db.prepare_cached("SELECT id,name,color FROM labels ORDER BY name COLLATE NOCASE")?;
        let rows = st
            .query_map([], |r| {
                Ok(json!({"id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "color": r.get::<_, String>(2)?}))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!(rows))
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod files;
#[cfg(target_arch = "wasm32")]
#[path = "store/files_web.rs"]
mod files;
#[cfg(not(target_arch = "wasm32"))]
pub use files::thumbnail;
