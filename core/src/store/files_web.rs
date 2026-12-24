//! Fichiers sur un téléphone : dans la base, par morceaux. Le Mac et le relais gardent les
//! originaux ; ici, un fichier déjà envoyé n'est qu'une copie, qu'on peut effacer pour faire de la place.
use super::Store;
use anyhow::Result;
use rusqlite::{OptionalExtension, params};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY, size INTEGER NOT NULL, used INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS blob_parts(hash TEXT NOT NULL, i INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(hash, i));
";
const PART: usize = 900_000;
/// Copies gardées pour le hors ligne ; au-delà, les moins récemment vues s'en vont.
const KEEP: i64 = 400_000_000;

impl Store {
    pub fn file_size(&self, hash: &str) -> Option<u64> {
        self.db.query_row("SELECT size FROM blobs WHERE hash=?", [hash], |r| r.get::<_, i64>(0)).optional().ok().flatten().map(|n| n as u64)
    }
    pub fn has_file(&self, hash: &str) -> bool {
        self.file_size(hash).is_some()
    }
    pub fn read_part(&self, hash: &str, i: u64) -> Result<Vec<u8>> {
        Ok(self.db.query_row("SELECT data FROM blob_parts WHERE hash=? AND i=?", params![hash, i as i64], |r| r.get(0))?)
    }
    pub fn read_file(&self, hash: &str) -> Option<Vec<u8>> {
        let size = self.file_size(hash)?;
        let _ = self.db.execute("UPDATE blobs SET used=? WHERE hash=?", params![crate::core::now(), hash]);
        let mut out = Vec::with_capacity(size as usize);
        for i in 0..size.div_ceil(PART as u64).max(1) {
            out.extend(self.read_part(hash, i).ok()?);
        }
        Some(out)
    }
    pub(crate) fn write_file(&self, hash: &str, data: &[u8]) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        for i in 0..data.len().div_ceil(PART).max(1) {
            let part = &data[i * PART..data.len().min((i + 1) * PART)];
            tx.execute("INSERT OR REPLACE INTO blob_parts VALUES(?,?,?)", params![hash, i as i64, part])?;
        }
        tx.execute("INSERT OR REPLACE INTO blobs VALUES(?,?,?)", params![hash, data.len() as i64, crate::core::now()])?;
        tx.commit()?;
        Ok(())
    }
    /// Fait de la place, sans jamais toucher à ce que le relais n'a pas encore.
    pub fn collect_garbage(&self) -> Result<u32> {
        let mut size: i64 = self.db.query_row("SELECT COALESCE(SUM(size),0) FROM blobs", [], |r| r.get(0))?;
        let old: Vec<(String, i64)> = self
            .db
            .prepare("SELECT hash,size FROM blobs b WHERE EXISTS(SELECT 1 FROM uploads u WHERE u.hash=b.hash) ORDER BY used")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let mut n = 0;
        for (hash, s) in old {
            if size <= KEEP {
                break;
            }
            self.db.execute("DELETE FROM blobs WHERE hash=?", [&hash])?;
            self.db.execute("DELETE FROM blob_parts WHERE hash=?", [&hash])?;
            size -= s;
            n += 1;
        }
        Ok(n)
    }
}
