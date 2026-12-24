//! État de l'application : tableaux ouverts, annulation, index, partage.
use crate::{
    compte::BOOK,
    board::{Board, META, TEXT_KEYS, plain},
    crypto::{Device, Keys, b64, random, unb64},
    page::PAGE,
    store::Store,
};
use crate::langue;
use anyhow::{Result, anyhow, bail};
use loro::VersionVector;
use rusqlite::{OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::Path,
    sync::Arc,
};

pub type Sink = Arc<dyn Fn(Value) + Send + Sync>;
/// Prévient la synchronisation qu'un projet a des modifications à envoyer.
pub type Wake = Arc<dyn Fn(&str) + Send + Sync>;

const MAX_OPEN: usize = 6;
const TRASH_DAYS: i64 = 90;
pub const UNSORTED: &str = "unsorted";
/// Carte `i` visible : ni elle, ni la liste, la colonne ou la carte qui la porte n'est à la corbeille.
const SHOWN: &str = "i.trashed=0 AND NOT EXISTS(SELECT 1 FROM items p
  LEFT JOIN items q ON q.board=p.board AND q.item=p.inside LEFT JOIN items r ON r.board=q.board AND r.item=q.inside
  WHERE p.board=i.board AND p.item=i.inside AND (p.trashed=1 OR q.trashed=1 OR r.trashed=1))";

pub struct Core {
    pub store: Store,
    boards: HashMap<String, Board>,
    /// Du plus ancien au plus récemment utilisé.
    recent: Vec<String>,
    undo: Vec<Vec<String>>,
    redo: Vec<Vec<String>>,
    /// Tableaux partagés dont le relais a déjà tout : inutile de les rouvrir à chaque frappe.
    sent: HashSet<String>,
    pub sink: Sink,
    pub wake: Wake,
    pub me: String,
    /// Date de la dernière version gardée, par tableau.
    pub(crate) versioned: HashMap<String, i64>,
    pub(crate) pages: crate::page::Pages,
}

pub fn now() -> i64 {
    crate::net::unix_ms()
}
pub fn new_id() -> String {
    const ABC: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    random::<12>().iter().map(|b| ABC[*b as usize % ABC.len()] as char).collect()
}
pub(crate) fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

#[derive(Clone)]
pub struct Project {
    pub id: String,
    pub root: String,
    pub relay: String,
    pub keys: Keys,
    pub role: String,
    pub since: i64,
    /// La clé a changé sans moi : il reste la copie locale.
    pub gone: bool,
}

const HOME_NAMES: [&str; 2] = ["Accueil", "Home"];

impl Core {
    pub fn open(dir: &Path, sink: Sink, wake: Wake) -> Result<Self> {
        let store = Store::open(dir)?;
        let me = match store.kv("me") {
            Some(m) => s(&m, "id").to_string(),
            None => {
                let id = new_id();
                store.set_kv("me", &json!({"id": id, "name": "", "color": "#0F6B5C"}))?;
                id
            }
        };
        let mut core =
            Self { store, boards: HashMap::new(), recent: vec![], undo: vec![], redo: vec![], sent: HashSet::new(), sink, wake, me, versioned: HashMap::new(), pages: Default::default() };
        if let Some(l) = core.store.kv("settings").and_then(|s| Some(s["lang"].as_str()?.to_string())).filter(|l| !l.is_empty()) {
            crate::langue::set(&l);
        }
        if core.store.kv("home").is_none() {
            let id = core.new_board(&langue::t("Accueil"), None)?;
            core.store.set_kv("home", &json!(id))?;
        }
        core.name_home()?;
        core.recount()?;
        core.place_items()?;
        core.prune_versions(None)?;
        core.open_pages()?;
        Ok(core)
    }

    /// Une seule fois : les nombres enregistrés avant la 0.1.3 comptaient aussi des cartes invisibles.
    fn recount(&self) -> Result<()> {
        if self.store.kv("counts").is_some() {
            return Ok(());
        }
        let ids: Vec<String> = self
            .store
            .db
            .prepare("SELECT id FROM boards")?
            .query_map([], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        for id in ids {
            // Un tableau illisible ne doit pas empêcher l'application de s'ouvrir.
            let Ok(Some((snap, ups))) = self.store.load_board(&id) else { continue };
            let Ok(b) = Board::load(&id, snap, ups) else { continue };
            let n = b.counts();
            self.store.db.execute(
                "UPDATE boards SET cards=?,subs=?,unsorted=? WHERE id=?",
                params![n.cards, n.boards, n.unsorted, id],
            )?;
        }
        self.store.set_kv("counts", &json!(1))
    }

    /// Une seule fois : jusqu'à la 0.1.4, l'index ne disait pas dans quelle liste ou colonne est une carte.
    fn place_items(&self) -> Result<()> {
        if self.store.kv("inside").is_some() {
            return Ok(());
        }
        let ids: Vec<String> =
            self.store.db.prepare("SELECT id FROM boards")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        let tx = self.store.db.unchecked_transaction()?;
        for id in ids {
            let Ok(Some((snap, ups))) = self.store.load_board(&id) else { continue };
            let Ok(b) = Board::load(&id, snap, ups) else { continue };
            for i in b.ids() {
                let Some(v) = b.item(&i) else { continue };
                if let Some(p) = v["on"].as_str().or(v["in"].as_str()) {
                    tx.prepare_cached("UPDATE items SET inside=? WHERE board=? AND item=?")?.execute([p, &id, &i])?;
                }
            }
        }
        tx.commit()?;
        self.store.set_kv("inside", &json!(1))
    }

    /// L'accueil porte son nom dans la langue de l'application, quelle que soit celle où il a été créé.
    pub fn name_home(&self) -> Result<()> {
        self.store.db.execute(
            "UPDATE boards SET title=?1,meta=json_set(meta,'$.title',?1) WHERE id=?2 AND title IN(?3,?4)",
            params![langue::t("Accueil"), self.home(), HOME_NAMES[0], HOME_NAMES[1]],
        )?;
        Ok(())
    }

    pub fn home(&self) -> String {
        self.store.kv("home").and_then(|v| v.as_str().map(String::from)).unwrap_or_default()
    }

    // --- Chargement -----------------------------------------------------------

    pub fn board(&mut self, id: &str) -> Result<&mut Board> {
        if !self.boards.contains_key(id) {
            let board = match self.store.load_board(id)? {
                Some((snap, ups)) => Board::load(id, snap, ups)?,
                None => Board::new(id)?,
            };
            self.boards.insert(id.into(), board);
            if id == BOOK {
                // Consulté pendant l'écriture des autres : il ne doit en faire sortir aucun.
                return Ok(self.boards.get_mut(id).unwrap());
            }
            self.recent.push(id.into());
            while self.recent.len() > MAX_OPEN {
                // De préférence un tableau sans rien à annuler : son historique partirait avec lui.
                let last = self.recent.len() - 1;
                let busy = |b: &String| self.undo.iter().chain(&self.redo).any(|g| g.contains(b));
                let at = self.recent[..last].iter().position(|b| !busy(b)).unwrap_or(0);
                let old = self.recent.remove(at);
                self.unload(&old)?;
            }
        } else if id != BOOK && self.recent.last().map(String::as_str) != Some(id) {
            self.recent.retain(|b| b != id);
            self.recent.push(id.into());
        }
        Ok(self.boards.get_mut(id).unwrap())
    }

    /// Tableau déjà en mémoire, sans l'y charger ni changer l'ordre d'usage.
    pub fn opened(&self, id: &str) -> Option<&Board> {
        self.boards.get(id)
    }

    /// Efface tout ce que cet appareil a d'un tableau.
    pub(crate) fn forget(&mut self, id: &str) -> Result<()> {
        self.boards.remove(id);
        self.recent.retain(|b| b != id);
        self.undo.retain(|g| !g.iter().any(|b| b == id));
        self.redo.retain(|g| !g.iter().any(|b| b == id));
        self.sent.remove(id);
        let tx = self.store.db.unchecked_transaction()?;
        tx.execute("DELETE FROM fts WHERE rowid IN (SELECT rid FROM items WHERE board=?)", [id])?;
        for t in ["snapshots", "updates", "items", "files", "versions"] {
            tx.execute(&format!("DELETE FROM {t} WHERE board=?"), [id])?;
        }
        tx.execute("DELETE FROM boards WHERE id=?", [id])?;
        Ok(tx.commit()?)
    }

    fn unload(&mut self, id: &str) -> Result<()> {
        self.compact(id)?;
        self.boards.remove(id);
        self.undo.retain(|g| !g.iter().any(|b| b == id));
        self.redo.retain(|g| !g.iter().any(|b| b == id));
        Ok(())
    }

    fn compact(&mut self, id: &str) -> Result<()> {
        // Un tableau qui a été partagé garde son historique : sans lui, il ne pourrait plus rejoindre le projet.
        let shared = self.project_of(id)?.is_some() || self.store.kv(&format!("history:{id}")).is_some();
        let Some(b) = self.boards.get_mut(id) else { return Ok(()) };
        if b.pending_updates > 0 && !b.incomplete() {
            // Sans partage, l'historique ancien ne sert à rien : on ne garde que l'état.
            let snap = if shared { b.snapshot()? } else { b.compact_snapshot()? };
            b.pending_updates = 0;
            self.store.write_snapshot(id, &snap)?;
        }
        Ok(())
    }

    pub fn shutdown(&mut self) {
        for id in self.boards.keys().cloned().collect::<Vec<_>>() {
            let _ = self.compact(&id);
        }
        let _ = self.store.db.execute_batch("PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);");
    }

    // --- Écriture -------------------------------------------------------------

    /// Enregistre, indexe et diffuse ce qui vient de changer dans un tableau.
    fn flush(&mut self, id: &str, emit: bool, remote: bool) -> Result<BTreeSet<String>> {
        let b = self.boards.get_mut(id).ok_or_else(|| anyhow!("tableau fermé"))?;
        let changed = b.commit();
        let vv = b.doc.oplog_vv();
        if vv != b.saved {
            let up = b.updates_since(&b.saved)?;
            self.store.append_update(id, &up)?;
            b.saved = vv;
            b.pending_updates += 1;
            self.sent.remove(id);
        }
        if changed.is_empty() {
            return Ok(changed);
        }
        self.index(id, &changed, remote)?;
        if self.boards[id].pending_updates > 400 {
            self.compact(id)?;
        }
        if emit && id != BOOK {
            let b = &self.boards[id];
            let items: Map<String, Value> = changed
                .iter()
                .filter(|k| *k != META)
                .map(|k| (k.clone(), b.item(k).unwrap_or(Value::Null)))
                .collect();
            let meta = changed.contains(META).then(|| b.meta());
            (self.sink)(json!({"t":"change","b":id,"items":items,"meta":meta}));
        }
        if !remote && let Some(p) = self.project_of(id)? {
            self.store.db.prepare_cached("INSERT OR IGNORE INTO kv VALUES(?,'1')")?.execute([format!("attente:{id}")])?;
            (self.wake)(&p);
        }
        if self.role_of(id)?.as_deref() != Some(PAGE) {
            self.version_after_change(id);
            self.touch_pages(id);
        }
        Ok(changed)
    }
    /// Enregistre un tableau qu'on vient de remplir, sans rien laisser à annuler.
    pub(crate) fn settle(&mut self, id: &str) -> Result<()> {
        self.flush(id, false, false)?;
        self.boards[id].undo.clear();
        Ok(())
    }

    fn record(&mut self, group: Vec<String>) {
        if !group.is_empty() {
            self.undo.push(group);
            self.redo.clear();
            if self.undo.len() > 200 {
                self.undo.remove(0);
            }
        }
    }

    pub(crate) fn check_writable(&self, id: &str) -> Result<()> {
        if matches!(self.role_of(id)?.as_deref(), Some("reader" | PAGE)) {
            bail!("Ce tableau est partagé avec toi en lecture seule.");
        }
        Ok(())
    }

    /// `groups` : `[{b, ops:[{o:"new"|"set"|"text"|"del"|"meta", id, k, v}]}]`, annulé d'un seul coup.
    pub fn apply(&mut self, groups: &Value) -> Result<()> {
        self.apply_from(groups, false)
    }
    /// `emit` : prévient l'interface, quand le changement ne vient pas d'elle.
    pub fn apply_from(&mut self, groups: &Value, emit: bool) -> Result<()> {
        let groups = groups.as_array().ok_or_else(|| anyhow!("groupes attendus"))?;
        for g in groups {
            self.check_writable(s(g, "b"))?;
        }
        let mut touched = vec![];
        for g in groups {
            let id = s(g, "b").to_string();
            let board = self.board(&id)?;
            let mut failure = None;
            for op in g["ops"].as_array().into_iter().flatten() {
                let (item, key) = (s(op, "id"), s(op, "k"));
                let done = match s(op, "o") {
                    "new" => board.create(item, &op["v"]),
                    "set" => board.set(item, key, &op["v"]),
                    "text" => board.set_text(item, key, &op["v"]),
                    "del" => board.remove(item),
                    "meta" => board.set_meta(key, &op["v"]),
                    other => Err(anyhow!("opération inconnue : {other}")),
                };
                if let Err(e) = done {
                    failure = Some(e);
                    break;
                }
            }
            if !self.flush(&id, emit, false)?.is_empty() {
                touched.push(id.clone());
            }
            if let Some(e) = failure {
                self.record(touched);
                return Err(e);
            }
            for op in g["ops"].as_array().into_iter().flatten().filter(|op| op["o"] == "text" && op["k"] == "text") {
                self.mirror(&id, s(op, "id"), &op["v"])?;
            }
        }
        self.record(touched);
        Ok(())
    }

    /// Remplace un texte si l'interface partait bien de la dernière révision ; sinon renvoie
    /// la version à jour, que l'interface fusionne avant de réessayer.
    pub fn text(&mut self, id: &str, item: &str, key: &str, rev: u64, d: &Value) -> Result<Value> {
        self.check_writable(id)?;
        let board = self.board(id)?;
        let (cur, cur_d) = board.text(item, key)?;
        if cur != rev {
            return Ok(json!({"ok": false, "r": cur, "d": cur_d}));
        }
        board.set_text(item, key, d)?;
        if !self.flush(id, false, false)?.is_empty() {
            self.record(vec![id.into()]);
        }
        let (r, _) = self.board(id)?.text(item, key)?;
        if key == "text" {
            self.mirror(id, item, d)?;
        }
        Ok(json!({"ok": true, "r": r}))
    }

    /// Notes synchronisées : recopie le texte dans les autres exemplaires.
    fn mirror(&mut self, id: &str, item: &str, d: &Value) -> Result<()> {
        for (b, i) in self.copies(id, item)? {
            if self.check_writable(&b).is_err() {
                continue;
            }
            let board = self.board(&b)?;
            board.doc.set_next_commit_origin("sys");
            if board.set_text(&i, "text", d).is_ok() {
                self.flush(&b, true, false)?;
            }
        }
        Ok(())
    }
    pub fn copies(&self, id: &str, item: &str) -> Result<Vec<(String, String)>> {
        let mut st = self.store.db.prepare_cached(
            "SELECT o.board,o.item FROM items m JOIN items o ON o.sync=m.sync
             WHERE m.board=?1 AND m.item=?2 AND o.trashed=0 AND NOT (o.board=?1 AND o.item=?2)",
        )?;
        Ok(st.query_map([id, item], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?)
    }

    pub fn step(&mut self, back: bool) -> Result<Value> {
        let Some(group) = (if back { self.undo.pop() } else { self.redo.pop() }) else {
            return Ok(json!([]));
        };
        for id in group.iter().rev() {
            let b = self.board(id)?;
            if back { b.undo.undo()? } else { b.undo.redo()? };
            self.flush(id, true, false)?;
        }
        if back { &mut self.redo } else { &mut self.undo }.push(group.clone());
        Ok(json!(group))
    }

    // --- Index ----------------------------------------------------------------

    fn index(&mut self, id: &str, changed: &BTreeSet<String>, remote: bool) -> Result<()> {
        if id == BOOK {
            // Il contient des clés : ni index, ni recherche, ni rien vers l'écran.
            return Ok(());
        }
        let t = now();
        self.store.db.execute("INSERT OR IGNORE INTO boards(id) VALUES(?)", [id])?;
        let tx_items: Vec<(String, Option<Value>)> = {
            let b = &self.boards[id];
            changed.iter().filter(|k| *k != META).map(|k| (k.clone(), b.item(k))).collect()
        };
        self.store.db.execute_batch("SAVEPOINT idx")?;
        let children = match self.index_items(id, &tx_items, t, remote) {
            Ok(c) => c,
            Err(e) => {
                // Resté ouvert, il retiendrait toutes les écritures suivantes, perdues à la fermeture.
                self.store.db.execute_batch("ROLLBACK TO idx; RELEASE idx")?;
                return Err(e);
            }
        };
        self.store.db.execute_batch("RELEASE idx")?;
        let project = self.project_of(id)?;
        for c in &children {
            self.adopt(c, project.as_deref())?;
        }
        let mut infos = self.infos(&children)?;
        infos.insert(id.into(), self.info(id)?);
        (self.sink)(json!({"t":"boards","infos":infos}));
        Ok(())
    }

    /// Rend les sous-tableaux à rattacher au même projet.
    fn index_items(&self, id: &str, items: &[(String, Option<Value>)], t: i64, remote: bool) -> Result<Vec<String>> {
        let project = self.project_of(id)?;
        let mut children = vec![];
        for (item, v) in items {
            let db = &self.store.db;
            let old: Option<(i64, Option<String>, Option<String>, bool)> = db
                .prepare_cached("SELECT rid,ref,who,trashed FROM items WHERE board=? AND item=?")?
                .query_row([id, item], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .optional()?;
            if let Some((rid, ..)) = &old {
                db.prepare_cached("DELETE FROM fts WHERE rowid=?")?.execute([rid])?;
                db.prepare_cached("DELETE FROM files WHERE board=? AND item=?")?.execute([id, item])?;
            }
            let Some(v) = v else {
                if let Some((rid, r, ..)) = old {
                    db.execute("DELETE FROM items WHERE rid=?", [rid])?;
                    if let Some(r) = r {
                        // Déplacé ailleurs, le sous-tableau a déjà un autre parent : on n'y touche pas.
                        db.execute("UPDATE boards SET trashed=1 WHERE id=? AND parent=?", [&r, &id.to_string()])?;
                    }
                }
                continue;
            };
            let o = v.as_object().unwrap();
            let mut body = String::new();
            let mut labels = String::new();
            for (k, val) in o {
                let piece = if TEXT_KEYS.contains(&k.as_str()) {
                    plain(&val["d"])
                } else if matches!(k.as_str(), "title" | "url" | "name" | "desc" | "hex" | "label" | "place") {
                    val.as_str().unwrap_or("").to_string()
                } else if k.starts_with("c:") {
                    val["v"].as_str().unwrap_or("").to_string()
                } else {
                    if let Some(l) = k.strip_prefix("l:") {
                        labels.push_str(l);
                        labels.push(' ');
                    }
                    if matches!(k.as_str(), "file" | "prev") && let Some(h) = val.as_str() {
                        db.prepare_cached("INSERT OR IGNORE INTO files VALUES(?,?,?)")?.execute([h, id, item])?;
                    }
                    continue;
                };
                if !piece.trim().is_empty() {
                    body.push_str(piece.trim());
                    body.push('\n');
                }
            }
            let shortcut = v["sc"].as_bool().unwrap_or(false);
            let trashed = v["del"].is_number();
            let child = (s(v, "type") == "board" && !shortcut).then(|| s(v, "ref").to_string());
            let rid: i64 = db
                .prepare_cached(
                    "INSERT INTO items(board,item,type,body,labels,modified,due,remind,who,done,ref,sync,trashed,inside)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)
                     ON CONFLICT(board,item) DO UPDATE SET type=?3,body=?4,labels=?5,modified=?6,due=?7,remind=?8,
                       who=?9,done=?10,ref=?11,sync=?12,trashed=?13,inside=?14 RETURNING rid",
                )?
                .query_row(
                    params![
                        id, item, s(v, "type"), body, labels, t, v["due"].as_i64(), v["remind"].as_i64(),
                        v["who"].as_str(), v["done"].as_bool().unwrap_or(false), child, v["sync"].as_str(), trashed,
                        v["on"].as_str().or(v["in"].as_str())
                    ],
                    |r| r.get(0),
                )?;
            db.prepare_cached("INSERT INTO fts(rowid,body) VALUES(?,?)")?.execute(params![rid, body])?;
            if let Some(c) = child {
                db.execute("INSERT OR IGNORE INTO boards(id) VALUES(?)", [&c])?;
                // Seul un geste fait ici peut partager un tableau d'ici : jamais une carte venue de quelqu'un d'autre.
                let known = old.as_ref().is_some_and(|o| o.1.as_ref() == Some(&c) && o.3 == trashed);
                // Dans le compte, « quelqu'un d'autre » est un autre de mes appareils.
                if !(remote || known) || self.trusts(project.as_deref()) || !self.outside(&c, project.as_deref())? {
                    db.execute("UPDATE boards SET parent=?,trashed=? WHERE id=?", params![id, trashed, c])?;
                    children.push(c);
                }
            }
            if remote {
                let was_me = old.as_ref().and_then(|o| o.2.as_deref()) == Some(&self.me);
                if v["who"].as_str() == Some(&self.me) && !was_me {
                    self.notice("assign", id, item, &langue::t(&format!("Une tâche t'a été assignée : {}", body.trim())))?;
                }
                let mentioned = v["text"]["d"]
                    .as_array()
                    .is_some_and(|d| d.iter().any(|run| run[1]["m"].as_str() == Some(&self.me)));
                if mentioned {
                    self.notice("mention", id, item, &langue::t(&format!("On t'a mentionné : {}", body.trim())))?;
                }
            }
        }
        let (mut meta, n) = (self.boards[id].meta(), self.boards[id].counts());
        if id == self.home() && HOME_NAMES.contains(&s(&meta, "title")) {
            meta["title"] = json!(langue::t("Accueil"));
        }
        self.store.db.execute(
            "UPDATE boards SET title=?,meta=?,modified=?,cards=?,subs=?,unsorted=? WHERE id=?",
            params![s(&meta, "title"), meta.to_string(), t, n.cards, n.boards, n.unsorted, id],
        )?;
        Ok(children)
    }

    /// Tableau présent sur ce Mac, mais privé ou membre d'un autre projet que `project`.
    fn outside(&self, id: &str, project: Option<&str>) -> Result<bool> {
        if self.project_of(id)?.as_deref() == project {
            return Ok(false);
        }
        Ok(self.store.db.query_row(
            "SELECT (EXISTS(SELECT 1 FROM snapshots WHERE board=?1) OR EXISTS(SELECT 1 FROM updates WHERE board=?1))
               AND NOT EXISTS(SELECT 1 FROM projects WHERE root=?1)",
            [id],
            |r| r.get(0),
        )?)
    }

    /// Un sous-tableau suit le partage de son parent.
    pub(crate) fn adopt(&mut self, id: &str, project: Option<&str>) -> Result<()> {
        let mut stack = vec![id.to_string()];
        let mut seen = HashSet::new();
        while let Some(b) = stack.pop() {
            if !seen.insert(b.clone()) {
                continue;
            }
            let cur = self.project_of(&b)?;
            let is_root: bool =
                self.store.db.query_row("SELECT EXISTS(SELECT 1 FROM projects WHERE root=?)", [&b], |r| r.get(0))?;
            if cur.as_deref() == project || is_root || (self.trusts(project) && self.kept_here(&b)) {
                continue;
            }
            self.note_move(&b, cur.as_deref(), project)?;
            if cur.is_some() {
                self.store.set_kv(&format!("history:{b}"), &json!(1))?;
            }
            self.store.db.execute("UPDATE boards SET project=?,pushed=NULL WHERE id=?", params![project, b])?;
            self.sent.remove(&b);
            stack.extend(self.children(&b)?);
        }
        if let Some(p) = project {
            (self.wake)(p);
        }
        Ok(())
    }

    pub(crate) fn children(&self, id: &str) -> Result<Vec<String>> {
        let mut st = self.store.db.prepare_cached("SELECT id FROM boards WHERE parent=?")?;
        Ok(st.query_map([id], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }

    pub fn info(&self, id: &str) -> Result<Value> {
        Ok(self
            .store
            .db
            .prepare_cached("SELECT meta,cards,subs,project,unsorted FROM boards WHERE id=?")?
            .query_row([id], |r| {
                let meta: String = r.get(0)?;
                let mut m: Value = serde_json::from_str(&meta).unwrap_or(json!({}));
                m["cards"] = json!(r.get::<_, i64>(1)?);
                m["boards"] = json!(r.get::<_, i64>(2)?);
                m["shared"] = json!(r.get::<_, Option<String>>(3)?.is_some_and(|p| !self.trusts(Some(&p))));
                m["unsorted"] = json!(r.get::<_, i64>(4)?);
                if self.store.kv(&format!("ailleurs:{id}")).is_some() {
                    m["away"] = json!(true);
                }
                Ok(m)
            })
            .optional()?
            .unwrap_or(json!({"missing": true})))
    }
    fn infos(&self, ids: &[String]) -> Result<Map<String, Value>> {
        ids.iter().map(|i| Ok((i.clone(), self.info(i)?))).collect()
    }

    pub fn path(&self, id: &str) -> Result<Vec<Value>> {
        let mut out = vec![];
        let mut cur = Some(id.to_string());
        while let Some(b) = cur {
            if out.len() > 50 {
                break;
            }
            let row: Option<(String, Option<String>)> = self
                .store
                .db
                .query_row("SELECT title,parent FROM boards WHERE id=?", [&b], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let Some((title, parent)) = row else { break };
            out.push(json!({"id": b, "title": title}));
            cur = parent;
        }
        out.reverse();
        Ok(out)
    }

    fn notice(&self, kind: &str, board: &str, item: &str, body: &str) -> Result<()> {
        let known: bool = self.store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM notices WHERE kind=? AND board=? AND item=? AND at>?)",
            params![kind, board, item, if kind == "remind" { now() - 1000 } else { 0 }],
            |r| r.get(0),
        )?;
        if known {
            return Ok(());
        }
        let short: String = body.chars().take(200).collect();
        self.store.db.execute(
            "INSERT INTO notices(at,kind,board,item,body) VALUES(?,?,?,?,?)",
            params![now(), kind, board, item, short],
        )?;
        (self.sink)(json!({"t":"notice","kind":kind,"b":board,"item":item,"body":short}));
        Ok(())
    }

    /// Rappels arrivés à échéance depuis le dernier passage.
    pub fn check_reminders(&self) -> Result<()> {
        let t = now();
        let last = self.store.kv("reminded").and_then(|v| v.as_i64()).unwrap_or(t);
        let rows: Vec<(String, String, String)> = self
            .store
            .db
            .prepare_cached(&format!(
                "SELECT i.board,i.item,i.body FROM items i WHERE i.remind>?1 AND i.remind<=?2 AND i.done=0 AND {SHOWN} AND (i.who IS NULL OR i.who=?3)"
            ))?
            .query_map(params![last, t, self.me], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<_, _>>()?;
        for (b, i, body) in rows.into_iter().filter(|(b, ..)| self.alive(b)) {
            self.notice("remind", &b, &i, &langue::t(&format!("Rappel : {}", body.trim())))?;
        }
        self.store.set_kv("reminded", &json!(t))
    }

    // --- Tableaux -------------------------------------------------------------

    pub fn new_board(&mut self, title: &str, extra: Option<&Value>) -> Result<String> {
        let id = new_id();
        self.make_board(&id, title, extra)?;
        Ok(id)
    }
    pub fn make_board(&mut self, id: &str, title: &str, extra: Option<&Value>) -> Result<()> {
        let b = self.board(id)?;
        b.doc.set_next_commit_origin("sys");
        b.set_meta("title", &json!(title))?;
        for (k, v) in extra.and_then(|e| e.as_object()).into_iter().flatten() {
            b.set_meta(k, v)?;
        }
        self.flush(id, false, false)?;
        self.boards[id].undo.clear();
        Ok(())
    }

    pub fn open_board(&mut self, id: &str) -> Result<Value> {
        let known: bool =
            self.store.db.query_row("SELECT EXISTS(SELECT 1 FROM boards WHERE id=?)", [id], |r| r.get(0))?;
        if !known {
            bail!("Ce tableau n'existe plus.");
        }
        self.store.db.execute("UPDATE boards SET viewed=? WHERE id=?", params![now(), id])?;
        self.version_on_open(id);
        if self.check_writable(id).is_ok() {
            self.purge(id, now() - TRASH_DAYS * 86_400_000)?;
        }
        let b = self.board(id)?;
        let items: Map<String, Value> = b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect();
        let mut meta = b.meta();
        if id == self.home() && HOME_NAMES.contains(&s(&meta, "title")) {
            meta["title"] = json!(langue::t("Accueil"));
        }
        let refs: Vec<String> = items.values().filter_map(|v| v["ref"].as_str().map(String::from)).collect();
        let project = self.shared_of(id)?;
        let shared = project.as_deref().map(|p| self.project(p)).transpose()?.flatten();
        let (role, gone, root) = shared.map_or((None, false, None), |p| (Some(p.role), p.gone, Some(p.root)));
        Ok(json!({"id": id, "meta": meta, "items": items, "infos": self.infos(&refs)?, "path": self.path(id)?,
                  "project": project, "root": root, "role": role, "claude": self.claude_here(id)?, "gone": gone, "web": self.page(id)?.is_some(), "sync": self.project_of(id)?, "members": self.members(id)?}))
    }

    /// Vide la corbeille d'un tableau (éléments supprimés avant `before`).
    pub fn purge(&mut self, id: &str, before: i64) -> Result<()> {
        let b = self.board(id)?;
        let mut gone: HashSet<String> = HashSet::new();
        let all: Vec<(String, Value)> = b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect();
        for (i, v) in &all {
            if v["del"].as_i64().is_some_and(|t| t <= before) {
                gone.insert(i.clone());
            }
        }
        if gone.is_empty() {
            return Ok(());
        }
        loop {
            let n = gone.len();
            for (i, v) in &all {
                if gone.contains(s(v, "in")) {
                    gone.insert(i.clone());
                }
            }
            if gone.len() == n {
                break;
            }
        }
        b.doc.set_next_commit_origin("sys");
        for i in &gone {
            b.remove(i)?;
        }
        self.flush(id, true, false)?;
        Ok(())
    }

    /// Copie ou déplace des cartes (avec leur contenu) vers un tableau, éventuellement le même.
    /// `set` : valeurs à imposer par carte, par exemple sa nouvelle position.
    pub fn transfer(&mut self, src: &str, ids: &[String], dst: &str, copy: bool, set: &Value, sync: bool) -> Result<Value> {
        self.check_writable(dst)?;
        if !copy {
            self.check_writable(src)?;
        }
        let b = self.board(src)?;
        let all: Vec<(String, Value)> = b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect();
        let mut take: HashSet<String> = ids.iter().cloned().collect();
        loop {
            let n = take.len();
            for (i, v) in &all {
                if v["del"].is_number() {
                    continue;
                }
                let attached = |k: &str| v[k].as_str().is_some_and(|p| take.contains(p));
                let line = s(v, "type") == "line"
                    && [&v["a"], &v["b"]].iter().all(|e| e["id"].as_str().is_some_and(|p| take.contains(p)));
                if attached("in") || attached("on") || line {
                    take.insert(i.clone());
                }
            }
            if take.len() == n {
                break;
            }
        }
        let fresh: HashMap<String, String> =
            take.iter().map(|i| (i.clone(), if copy { new_id() } else { i.clone() })).collect();
        let mut group = vec![];
        let mut created = vec![];
        // Des cartes groupées restent groupées entre elles, sans se mêler aux originales.
        let mut packs: HashMap<String, String> = HashMap::new();
        for (i, v) in all.iter().filter(|(i, _)| take.contains(i)) {
            let mut v = v.clone();
            let o = v.as_object_mut().unwrap();
            let top = ids.contains(i);
            for k in ["in", "on"] {
                if let Some(p) = o.get(k).and_then(|p| p.as_str()).map(String::from) {
                    match fresh.get(&p) {
                        Some(n) => o.insert(k.into(), json!(n)),
                        None if top && p != UNSORTED => o.remove(k),
                        None => None,
                    };
                }
            }
            for k in ["a", "b"] {
                if let Some(n) = o.get(k).and_then(|e| e["id"].as_str()).and_then(|p| fresh.get(p)).cloned() {
                    o.get_mut(k).unwrap()["id"] = json!(n);
                }
            }
            if copy {
                if let Some(g) = o.get("grp").and_then(|g| g.as_str()).map(String::from) {
                    o.insert("grp".into(), json!(packs.entry(g).or_insert_with(new_id)));
                }
                if sync && s(&Value::Object(o.clone()), "type") == "note" {
                    let g = o.get("sync").and_then(|g| g.as_str()).map(String::from).unwrap_or_else(new_id);
                    if !o.contains_key("sync") {
                        let sb = self.board(src)?;
                        sb.set(i, "sync", &json!(g))?;
                        if src != dst {
                            self.flush(src, true, false)?;
                            group.push(src.to_string());
                        }
                    }
                    o.insert("sync".into(), json!(g));
                } else {
                    o.remove("sync");
                }
                if o.get("type") == Some(&json!("board")) && !o.contains_key("sc") {
                    let r = o["ref"].as_str().unwrap_or("").to_string();
                    let n = self.duplicate(&r, 0)?;
                    o.insert("ref".into(), json!(n));
                }
            }
            if let Some(over) = set.get(i).and_then(|x| x.as_object()) {
                for (k, x) in over {
                    if x.is_null() { o.remove(k) } else { o.insert(k.clone(), x.clone()) };
                }
            }
            created.push((fresh[i].clone(), v));
        }
        if !copy && src == dst {
            bail!("déplacement dans le même tableau");
        }
        if !copy {
            // Un tableau ne peut pas être rangé dans lui-même ou dans un de ses sous-tableaux.
            let above: HashSet<String> = self.path(dst)?.iter().map(|p| s(p, "id").to_string()).collect();
            if created.iter().any(|(_, v)| v["sc"].is_null() && above.contains(s(v, "ref"))) {
                bail!("Un tableau ne peut pas être rangé dans lui-même.");
            }
        }
        let d = self.board(dst)?;
        for (i, v) in &created {
            d.create(i, v)?;
        }
        if !self.flush(dst, true, false)?.is_empty() {
            group.push(dst.into());
        }
        if !copy {
            let b = self.board(src)?;
            for i in &take {
                b.remove(i)?;
            }
            if !self.flush(src, true, false)?.is_empty() {
                group.push(src.into());
            }
        }
        self.record(group);
        Ok(json!(ids.iter().filter_map(|i| fresh.get(i)).collect::<Vec<_>>()))
    }

    /// Copie complète d'un tableau et de ses sous-tableaux.
    pub fn duplicate(&mut self, id: &str, depth: usize) -> Result<String> {
        if depth > 30 {
            bail!("trop de tableaux imbriqués");
        }
        let b = self.board(id)?;
        let mut meta = b.meta();
        let items: Vec<(String, Value)> = b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect();
        let m = meta.as_object_mut().unwrap();
        m.retain(|k, _| !k.starts_with("m:") && k != "tpl");
        let title = m.remove("title").and_then(|t| t.as_str().map(String::from)).unwrap_or_default();
        let new = self.new_board(&title, Some(&meta))?;
        let mut copies = vec![];
        for (i, mut v) in items.into_iter().filter(|(_, v)| !v["del"].is_number()) {
            let o = v.as_object_mut().unwrap();
            o.remove("sync");
            if o.get("type") == Some(&json!("board")) && !o.contains_key("sc") {
                let child = self.duplicate(o["ref"].as_str().unwrap_or(""), depth + 1)?;
                o.insert("ref".into(), json!(child));
            }
            copies.push((i, v));
        }
        let d = self.board(&new)?;
        d.doc.set_next_commit_origin("sys");
        for (i, v) in &copies {
            d.create(i, v)?;
        }
        self.flush(&new, false, false)?;
        self.boards[&new].undo.clear();
        Ok(new)
    }

    // --- Recherche ------------------------------------------------------------

    /// Relié à l'accueil : ni ce tableau, ni aucun de ceux qui le contiennent n'est à la corbeille.
    pub(crate) fn alive(&self, id: &str) -> bool {
        let (home, mut cur) = (self.home(), Some(id.to_string()));
        for _ in 0..50 {
            // Sans parent, seul l'accueil est atteignable : le reste n'est posé nulle part.
            let Some(b) = cur else { return false };
            if b == home {
                return true;
            }
            let row: Option<(Option<String>, bool)> = self
                .store
                .db
                .prepare_cached("SELECT parent,trashed FROM boards WHERE id=?")
                .and_then(|mut st| st.query_row([&b], |r| Ok((r.get(0)?, r.get(1)?))).optional())
                .unwrap_or(None);
            match row {
                Some((p, false)) => cur = p,
                _ => return false,
            }
        }
        true
    }

    /// Toutes les tâches visibles, de tous les tableaux. Les terminées seulement si elles sont récentes.
    pub fn tasks(&mut self) -> Result<Value> {
        type Row = (String, String, String, Option<i64>, bool, Option<String>, bool, String, Option<String>);
        let rows: Vec<Row> = self
            .store
            .db
            .prepare_cached(&format!(
                "SELECT i.board,i.item,i.body,i.due,i.remind IS NOT NULL,i.who,i.done,b.title,b.project
                 FROM items i JOIN boards b ON b.id=i.board
                 WHERE i.type='task' AND trim(i.body,char(10)||' ')<>'' AND (i.done=0 OR i.modified>?) AND {SHOWN}
                   AND json_extract(b.meta,'$.tpl') IS NULL
                 ORDER BY i.due IS NULL, i.due, b.viewed DESC, i.rid LIMIT 2000"
            ))?
            .query_map([now() - 7 * 86_400_000], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?))
            })?
            .collect::<Result<_, _>>()?;
        let mut alive: HashMap<String, bool> = HashMap::new();
        let mut people: HashMap<Option<String>, Value> = HashMap::new();
        let mut out = vec![];
        for (b, item, body, due, remind, who, done, title, project) in rows {
            if !*alive.entry(b.clone()).or_insert_with(|| self.alive(&b)) {
                continue;
            }
            if who.is_some() && !people.contains_key(&project) {
                let m = self.members(&b)?;
                people.insert(project.clone(), m);
            }
            let face = who.as_ref().map(|w| people[&project][w].clone());
            let ro = self.check_writable(&b).is_err();
            out.push(json!({"b": b, "item": item, "body": body.trim(), "due": due, "remind": remind, "who": who, "face": face,
                "done": done, "title": title, "ro": ro}));
        }
        Ok(json!(out))
    }

    /// Titre et aspect de tableaux choisis, sans ceux qui n'existent plus.
    pub fn cards_of(&self, ids: &[String]) -> Result<Value> {
        let mut out = vec![];
        for id in ids.iter().filter(|i| self.alive(i)) {
            let i = self.info(id)?;
            out.push(json!({"id": id, "title": i["title"], "icon": i["icon"], "color": i["color"], "tpl": i["tpl"]}));
        }
        Ok(json!(out))
    }

    pub fn search(&self, a: &Value) -> Result<Value> {
        let words: Vec<String> = s(a, "q")
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(|w| format!("\"{w}\"*"))
            .collect();
        let (label, only) = (s(a, "label"), s(a, "board"));
        let order = if s(a, "sort") == "modified" { "b.modified" } else { "b.viewed" };
        let mut boards = vec![];
        if label.is_empty() {
            let mut st = self.store.db.prepare(&format!(
                "SELECT b.id,b.title,b.viewed,b.modified,b.meta FROM boards b WHERE b.trashed=0 ORDER BY {order} DESC LIMIT 2000"
            ))?;
            let needle = fold(s(a, "q"));
            let mut rows = st.query([])?;
            while let Some(r) = rows.next()? {
                let (id, title): (String, String) = (r.get(0)?, r.get(1)?);
                if boards.len() < 12 && fold(&title).contains(&needle) && self.alive(&id) {
                    let meta: Value = serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or(json!({}));
                    boards.push(json!({"id": id, "title": title, "viewed": r.get::<_, i64>(2)?, "modified": r.get::<_, i64>(3)?,
                        "icon": meta["icon"], "color": meta["color"], "tpl": meta["tpl"]}));
                }
            }
        }
        let mut items = vec![];
        if !words.is_empty() || !label.is_empty() {
            let mut sql = String::from(
                "SELECT i.board,i.item,i.type,i.body,b.title,i.modified FROM items i JOIN boards b ON b.id=i.board",
            );
            let mut args: Vec<String> = vec![];
            if !words.is_empty() {
                sql += " JOIN fts ON fts.rowid=i.rid";
            }
            sql += &format!(" WHERE {SHOWN}");
            if !words.is_empty() {
                sql += " AND fts MATCH ?";
                args.push(words.join(" "));
            }
            if !label.is_empty() {
                sql += " AND instr(i.labels, ?)";
                args.push(format!("{label} "));
            }
            if !only.is_empty() {
                sql += " AND i.board=?";
                args.push(only.into());
            }
            sql += &format!(" ORDER BY {} DESC LIMIT 80", if s(a, "sort") == "modified" { "i.modified" } else { "b.viewed" });
            let mut st = self.store.db.prepare(&sql)?;
            let mut rows = st.query(rusqlite::params_from_iter(args))?;
            while let Some(r) = rows.next()? {
                let b: String = r.get(0)?;
                if self.alive(&b) {
                    let body: String = r.get::<_, String>(3)?.chars().take(180).collect();
                    items.push(json!({"b": b, "item": r.get::<_, String>(1)?, "type": r.get::<_, String>(2)?,
                        "body": body, "title": r.get::<_, String>(4)?, "modified": r.get::<_, i64>(5)?}));
                }
            }
        }
        Ok(json!({"boards": boards, "items": items}))
    }

    pub fn templates(&self) -> Result<Value> {
        let mut st = self
            .store
            .db
            .prepare("SELECT id,title,meta FROM boards WHERE trashed=0 AND json_extract(meta,'$.tpl') ORDER BY title")?;
        let rows = st
            .query_map([], |r| {
                let m: Value = serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or(json!({}));
                Ok(json!({"id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?, "icon": m["icon"], "color": m["color"]}))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!(rows))
    }

    // --- Étiquettes -----------------------------------------------------------

    /// Renomme, recolore ou supprime une étiquette sur toutes les cartes qui la portent.
    pub fn save_label(&mut self, id: &str, name: Option<&str>, color: &str) -> Result<()> {
        match name {
            Some(n) => self.store.db.execute(
                "INSERT INTO labels VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET name=?2,color=?3",
                [id, n, color],
            )?,
            None => self.store.db.execute("DELETE FROM labels WHERE id=?", [id])?,
        };
        let uses: Vec<(String, String)> = self
            .store
            .db
            .prepare("SELECT board,item FROM items WHERE instr(labels,?) ORDER BY board")?
            .query_map([format!("{id} ")], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let value = name.map(|n| json!({"n": n, "c": color})).unwrap_or(Value::Null);
        for (b, i) in uses {
            if self.check_writable(&b).is_err() {
                continue;
            }
            // La liste des étiquettes ne s'annule pas : ⌘Z doit viser la dernière action sur les cartes.
            let board = self.board(&b)?;
            board.doc.set_next_commit_origin("sys");
            board.set(&i, &format!("l:{id}"), &value)?;
            self.flush(&b, true, false)?;
        }
        Ok(())
    }

    // --- Partage --------------------------------------------------------------

    pub fn project_of(&self, board: &str) -> Result<Option<String>> {
        Ok(self
            .store
            .db
            .prepare_cached("SELECT project FROM boards WHERE id=?")?
            .query_row([board], |r| r.get(0))
            .optional()?
            .flatten())
    }

    pub fn projects(&self) -> Result<Vec<Project>> {
        let mut st =
            self.store.db.prepare_cached("SELECT id,root,relay,secret,signer,verifier,role,since,gone FROM projects")?;
        let rows = st.query_map([], |r| {
            Ok(Project {
                id: r.get(0)?,
                root: r.get(1)?,
                relay: r.get(2)?,
                keys: Keys { secret: r.get(3)?, signer: r.get(4)?, verifier: r.get(5)? },
                role: r.get(6)?,
                since: r.get(7)?,
                gone: r.get(8)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
    pub fn project(&self, id: &str) -> Result<Option<Project>> {
        Ok(self.projects()?.into_iter().find(|p| p.id == id))
    }

    /// Enregistre un projet partagé, créé ici ou rejoint par invitation.
    pub fn add_project(&mut self, keys: &Keys, relay: &str, root: &str, role: &str) -> Result<String> {
        let id = keys.room();
        if let Some(p) = self.project_of(root)? {
            if p == id {
                // Un lecteur qui reçoit ensuite un lien d'édition change de rôle.
                self.store.db.execute(
                    "UPDATE projects SET signer=COALESCE(?1,signer), role=CASE WHEN ?1 IS NULL THEN role ELSE 'editor' END WHERE id=?2 AND role='reader'",
                    params![keys.signer, id],
                )?;
                return Ok(id);
            }
            // Privé jusqu'ici, sur tous mes appareils : il quitte le compte pour ce projet.
            let private = self.trusts(Some(&p));
            // Retiré puis invité de nouveau : le tableau reprend sa place, sous la nouvelle clé.
            if self.project(&p)?.is_some_and(|p| p.gone) && self.switch_project(&p, keys, relay)? {
                return Ok(id);
            }
            if !private {
                bail!("Ce tableau fait déjà partie d'un projet partagé.");
            }
        }
        self.store.db.execute("INSERT OR IGNORE INTO boards(id) VALUES(?)", [root])?;
        self.adopt(root, Some(&id))?;
        self.store.db.execute(
            "INSERT INTO projects(id,root,relay,secret,signer,verifier,role) VALUES(?,?,?,?,?,?,?)",
            params![id, root, relay, keys.secret, keys.signer, keys.verifier, role],
        )?;
        self.note_share(&id, root)?;
        Ok(id)
    }

    /// Le projet change de clé, donc de salle. Rien n'est supposé présent dans la nouvelle : ce
    /// qui n'y est pas encore partira à la connexion. `false` si le changement est déjà fait.
    pub fn switch_project(&mut self, old: &str, keys: &Keys, relay: &str) -> Result<bool> {
        let id = keys.room();
        let role = if keys.signer.is_some() { "editor" } else { "reader" };
        let tx = self.store.db.unchecked_transaction()?;
        let n = tx.execute(
            "UPDATE projects SET id=?2,secret=?3,signer=?4,verifier=?5,relay=?6,since=0,gone=0,
               role=CASE WHEN role='mine' OR role='owner' AND gone=0 THEN role ELSE ?7 END WHERE id=?1",
            params![old, id, keys.secret, keys.signer, keys.verifier, relay, role],
        )?;
        tx.execute("UPDATE boards SET project=?2,pushed=NULL WHERE project=?1", [old, &id])?;
        tx.execute("DELETE FROM uploads WHERE project=?", [old])?;
        tx.execute("DELETE FROM kv WHERE k=?", [format!("people:{old}")])?;
        tx.commit()?;
        self.sent.clear();
        self.account_moved(old, &id)?;
        Ok(n > 0)
    }

    pub fn device(&self) -> Result<Device> {
        if let Some(d) = self.store.kv("device").and_then(|v| unb64(v.as_str()?).ok()?.try_into().ok()) {
            return Ok(Device(d));
        }
        let d = Device(random());
        self.store.set_kv("device", &json!(b64(&d.0)))?;
        Ok(d)
    }

    /// Ma carte, pour qu'on puisse me remettre une nouvelle clé. Signée par un éditeur : un
    /// lecteur ne peut donc pas se faire passer pour l'un d'eux.
    pub fn my_card(&self, p: &Project) -> Result<Vec<u8>> {
        let (me, dev) = (self.store.kv("me").unwrap_or_default(), self.device()?);
        let name: String = s(&me, "name").chars().take(80).collect();
        let card = json!({"u": self.me, "name": name, "color": s(&me, "color"), "key": b64(&dev.public())}).to_string();
        let sealed = if p.keys.signer.is_some() { p.keys.seal_signed(card.as_bytes(), "card")? } else { p.keys.seal(card.as_bytes(), "card")? };
        Ok([&dev.slot(&p.id)[..], &sealed].concat())
    }

    /// Personnes dont ce Mac connaît la clé. La première clé vue pour quelqu'un est la bonne : une
    /// autre carte à son nom est ignorée. Gardé ici pour qui n'est pas revenu depuis le dernier changement.
    pub fn people(&self, p: &Project, cards: &[Vec<u8>]) -> Result<Vec<Value>> {
        let slot = format!("people:{}", p.id);
        let mut memo = self.store.kv(&slot).unwrap_or(json!({"keep": [], "out": []}));
        let keep = memo["keep"].as_array_mut().ok_or_else(|| anyhow!("liste illisible"))?;
        for c in cards {
            let (clear, role) = match p.keys.open_signed(c, "card") {
                Ok(b) => (b, "editor"),
                Err(_) => match p.keys.open(c, "card") {
                    Ok(b) => (b, "reader"),
                    Err(_) => continue,
                },
            };
            let Ok(mut v) = serde_json::from_slice::<Value>(&clear) else { continue };
            let u = s(&v, "u").to_string();
            if u.is_empty() || u == self.me || !unb64(s(&v, "key")).is_ok_and(|k| k.len() == 32) {
                continue;
            }
            v["role"] = json!(role);
            match keep.iter_mut().find(|k| s(k, "u") == u) {
                Some(k) if k["key"] == v["key"] => *k = v,
                Some(_) => {}
                None => keep.push(v),
            }
        }
        let list = keep.clone();
        self.store.set_kv(&slot, &memo)?;
        Ok(list)
    }

    pub fn leave_project(&mut self, id: &str) -> Result<()> {
        self.store.db.execute("DELETE FROM projects WHERE id=?", [id])?;
        self.store.db.execute("DELETE FROM uploads WHERE project=?", [id])?;
        self.store.db.execute("DELETE FROM kv WHERE k=?", [format!("people:{id}")])?;
        self.store.db.execute("INSERT OR IGNORE INTO kv SELECT 'history:'||id,'1' FROM boards WHERE project=?", [id])?;
        self.store.db.execute("UPDATE boards SET project=NULL,pushed=NULL WHERE project=?", [id])?;
        self.sent.clear();
        Ok(())
    }

    /// Inscrit mon nom dans le projet, pour les mentions et les assignations.
    pub fn sign_in(&mut self, project: &Project) -> Result<()> {
        if matches!(project.role.as_str(), "reader" | PAGE) || self.trusts(Some(&project.id)) {
            return Ok(());
        }
        let me = self.store.kv("me").unwrap_or_default();
        let card = json!({"name": s(&me, "name"), "color": s(&me, "color")});
        let mut set = vec![(format!("m:{}", self.me), card)];
        // Les personnes retirées gardent leur nom sur ce qu'elles ont fait, mais quittent les listes.
        let slot = format!("people:{}", project.id);
        let memo = self.store.kv(&slot);
        let b = self.board(&project.root)?;
        let meta = b.meta();
        for u in memo.iter().flat_map(|m| m["out"].as_array()).flatten().filter_map(|u| u.as_str()) {
            let key = format!("m:{u}");
            if let Some(mut v) = meta.get(&key).filter(|v| v.is_object()).cloned() {
                v["out"] = json!(true);
                set.push((key, v));
            }
        }
        set.retain(|(k, v)| &meta[k] != v);
        if !set.is_empty() {
            b.doc.set_next_commit_origin("sys");
            for (k, v) in &set {
                b.set_meta(k, v)?;
            }
            self.flush(&project.root, true, false)?;
        }
        if let Some(mut m) = memo {
            m["out"] = json!([]);
            self.store.set_kv(&slot, &m)?;
        }
        Ok(())
    }

    pub fn members(&mut self, board: &str) -> Result<Value> {
        let me = self.store.kv("me").unwrap_or_default();
        let mut out = Map::new();
        out.insert(self.me.clone(), json!({"name": s(&me, "name"), "color": s(&me, "color")}));
        if let Some(p) = self.shared_of(board)?
            && let Some(p) = self.project(&p)?
        {
            let meta = self.board(&p.root)?.meta();
            for (k, v) in meta.as_object().into_iter().flatten() {
                if let Some(id) = k.strip_prefix("m:") {
                    out.insert(id.into(), v.clone());
                }
            }
        }
        Ok(Value::Object(out))
    }

    /// Fait renvoyer tout le projet sous forme d'instantanés.
    pub fn resend(&mut self, project: &str) -> Result<()> {
        self.store.db.execute("UPDATE boards SET pushed=NULL WHERE project=?", [project])?;
        self.sent.clear();
        Ok(())
    }

    /// Modifications pas encore confirmées par le relais : `(tableau, données, version)`.
    pub fn outgoing(&mut self, project: &str) -> Result<Vec<(String, Vec<u8>, Vec<u8>)>> {
        let rows: Vec<(String, Option<Vec<u8>>)> = self
            .store
            .db
            .prepare_cached("SELECT id,pushed FROM boards WHERE project=? ORDER BY modified")?
            .query_map([project], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let mut out = vec![];
        for (id, pushed) in rows {
            if self.sent.contains(&id) {
                continue;
            }
            let first = pushed.is_none();
            let pushed = match pushed {
                Some(p) => VersionVector::decode(&p)?,
                None => VersionVector::new(),
            };
            // Tableau annoncé par quelqu'un d'autre mais pas encore reçu.
            if !self.boards.contains_key(&id) && self.store.load_board(&id)?.is_none() {
                continue;
            }
            let b = self.board(&id)?;
            let vv = b.doc.oplog_vv();
            if pushed.includes_vv(&vv) {
                self.store.db.prepare_cached("DELETE FROM kv WHERE k=?")?.execute([format!("attente:{id}")])?;
                self.sent.insert(id);
                continue;
            }
            let data = if first { b.snapshot()? } else { b.updates_since(&pushed)? };
            out.push((id, data, vv.encode()));
        }
        Ok(out)
    }
    /// Ce que le relais n'a pas encore : tableaux modifiés ici, et fichiers.
    pub fn unsent(&self) -> Result<Value> {
        let n = |q: &str| self.store.db.query_row(q, [], |r| r.get::<_, i64>(0));
        let mut files = 0;
        for h in self.unsent_files()? {
            files += self.store.has_file(&h) as i64;
        }
        Ok(json!({"boards": n("SELECT count(*) FROM kv k JOIN boards b ON b.id=substr(k.k,9) WHERE k.k LIKE 'attente:%' AND b.project IS NOT NULL AND b.id<>'~compte'")?, "files": files}))
    }
    fn unsent_files(&self) -> Result<Vec<String>> {
        let mut st = self.store.db.prepare_cached(
            "SELECT DISTINCT f.hash FROM files f JOIN boards b ON b.id=f.board JOIN projects p ON p.id=b.project
             WHERE p.signer IS NOT NULL AND NOT EXISTS(SELECT 1 FROM uploads u WHERE u.hash=f.hash AND u.project=b.project)",
        )?;
        Ok(st.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }
    pub fn confirm(&self, board: &str, vv: &[u8]) -> Result<()> {
        let cur: Option<Vec<u8>> =
            self.store.db.query_row("SELECT pushed FROM boards WHERE id=?", [board], |r| r.get(0)).optional()?.flatten();
        let mut new = VersionVector::decode(vv)?;
        if let Some(c) = cur {
            new.merge(&VersionVector::decode(&c)?);
        }
        self.store.db.execute("UPDATE boards SET pushed=? WHERE id=?", params![new.encode(), board])?;
        Ok(())
    }

    pub fn incoming(&mut self, project: &str, board: &str, data: &[u8]) -> Result<()> {
        let known = self.project_of(board)?;
        if known.as_deref() != Some(project) {
            // Mes appareils peuvent reprendre un tableau d'un projet ; un projet ne prend jamais un tableau privé.
            let back = self.trusts(Some(project)) && known.is_some() && !self.projects()?.iter().any(|p| p.root == board);
            if !back && (known.is_some() || self.store.load_board(board)?.is_some()) {
                bail!("mise à jour pour un tableau hors du projet");
            }
            self.store.db.execute(
                "INSERT INTO boards(id,project) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET project=?2,pushed=NULL",
                [board, project],
            )?;
        }
        self.store.db.execute("DELETE FROM kv WHERE k=?", [format!("ailleurs:{board}")])?;
        let b = self.board(board)?;
        let status = b.doc.import_with(data, "remote")?;
        // Ce que contient le message est chez le relais, même si je l'avais déjà.
        if let Some(p) = &status.pending {
            // Arrivé avant ce qui le précède : gardé tel quel, sinon une fermeture le perdrait pour de bon.
            for (peer, (_, end)) in p.iter() {
                b.awaited.set_end(loro::ID::new(*peer, *end));
            }
            b.pending_updates += 1;
            self.store.append_update(board, data)?;
        }
        let mut seen = match &status.pending {
            None => loro::LoroDoc::decode_import_blob_meta(data, false)?.partial_end_vv,
            Some(_) => VersionVector::new(),
        };
        for (peer, (_, end)) in status.success.iter() {
            if seen.get(peer).is_none_or(|e| e < end) {
                seen.set_end(loro::ID::new(*peer, *end));
            }
        }
        self.flush(board, true, true)?;
        self.confirm(board, &seen.encode())
    }

    /// Fichiers utilisés par un projet, présents ici ou non.
    pub fn project_files(&self, project: &str) -> Result<Vec<String>> {
        let mut st = self.store.db.prepare_cached(
            "SELECT DISTINCT f.hash FROM files f JOIN boards b ON b.id=f.board WHERE b.project=?",
        )?;
        Ok(st.query_map([project], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn core(dir: &Path) -> Core {
        Core::open(dir, Arc::new(|_| ()), Arc::new(|_| ())).unwrap()
    }
    #[test]
    fn after_a_key_change_only_missing_edits_are_sent() {
        let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (mut a, mut b) = (core(da.path()), core(db.path()));
        let (k1, k2) = (Keys::generate(), Keys::generate());
        let root = a.new_board("Projet", None).unwrap();
        let p1 = a.add_project(&k1, "r", &root, "owner").unwrap();
        b.add_project(&k1, "r", &root, "editor").unwrap();
        let send = |from: &mut Core, to: &mut Core, p: &str| {
            let out = from.outgoing(p).unwrap();
            for (board, data, vv) in &out {
                to.incoming(p, board, data).unwrap();
                from.confirm(board, vv).unwrap();
            }
            out.len()
        };
        assert_eq!(send(&mut a, &mut b, &p1), 1);
        for c in [&mut a, &mut b] {
            assert!(c.switch_project(&p1, &k2, "r").unwrap());
            assert!(!c.switch_project(&p1, &k2, "r").unwrap());
        }
        let p2 = k2.room();
        assert_eq!((a.project(&p2).unwrap().unwrap().role, b.project(&p2).unwrap().unwrap().role), ("owner".into(), "editor".into()));
        assert_eq!(send(&mut a, &mut b, &p2), 1);
        assert_eq!(b.outgoing(&p2).unwrap().len(), 0);
        b.apply(&json!([{"b": root, "ops": [{"o":"new","id":"n","v":{"type":"note","x":1}}]}])).unwrap();
        assert_eq!(send(&mut b, &mut a, &p2), 1);
        assert_eq!(a.board(&root).unwrap().item("n").unwrap()["x"], 1);
    }
    /// Fait passer à `to` tout ce que `from` n'a pas encore envoyé.
    fn send(from: &mut Core, to: &mut Core, p: &str) -> usize {
        let out = from.outgoing(p).unwrap();
        for (board, data, vv) in &out {
            to.incoming(p, board, data).unwrap();
            from.confirm(board, vv).unwrap();
        }
        out.len()
    }
    fn set(c: &mut Core, b: &str, id: &str, k: &str, v: i64) {
        c.apply(&json!([{"b": b, "ops": [{"o":"set","id":id,"k":k,"v":v}]}])).unwrap();
    }
    fn note(c: &mut Core, b: &str, id: &str) {
        c.apply(&json!([{"b": b, "ops": [{"o":"new","id":id,"v":{"type":"note","x":1}}]}])).unwrap();
    }
    #[test]
    fn leaving_then_joining_again_keeps_syncing() {
        let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (mut a, mut b) = (core(da.path()), core(db.path()));
        let k = Keys::generate();
        let root = a.new_board("Projet", None).unwrap();
        note(&mut a, &root, "n");
        let p = a.add_project(&k, "r", &root, "owner").unwrap();
        b.add_project(&k, "r", &root, "editor").unwrap();
        send(&mut a, &mut b, &p);
        b.leave_project(&p).unwrap();
        set(&mut b, &root, "n", "x", 2);
        b.shutdown();
        drop(b);
        let mut b = core(db.path());
        set(&mut a, &root, "n", "y", 3);
        b.add_project(&k, "r", &root, "editor").unwrap();
        a.resend(&p).unwrap();
        send(&mut a, &mut b, &p);
        send(&mut b, &mut a, &p);
        for c in [&mut a, &mut b] {
            let n = c.board(&root).unwrap().item("n").unwrap();
            assert_eq!((&n["x"], &n["y"]), (&json!(2), &json!(3)));
        }
    }
    #[test]
    fn a_remote_card_never_shares_a_private_board() {
        let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (mut a, mut b) = (core(da.path()), core(db.path()));
        let k = Keys::generate();
        let root = a.new_board("Projet", None).unwrap();
        let p = a.add_project(&k, "r", &root, "owner").unwrap();
        b.add_project(&k, "r", &root, "editor").unwrap();
        let secret = a.new_board("Secret", None).unwrap();
        note(&mut a, &secret, "s");
        send(&mut a, &mut b, &p);
        b.apply(&json!([{"b": root, "ops": [{"o":"new","id":"piege","v":{"type":"board","ref":secret,"x":0}}]}])).unwrap();
        send(&mut b, &mut a, &p);
        assert_eq!(a.project_of(&secret).unwrap(), None);
        // Déplacer cette carte ici ne la partage pas non plus.
        set(&mut a, &root, "piege", "x", 50);
        assert_eq!(a.project_of(&secret).unwrap(), None);
        assert!(a.outgoing(&p).unwrap().iter().all(|(id, ..)| *id != secret));
        // Un nouveau sous-tableau du projet arrive, lui, normalement.
        let sub = b.new_board("Sous-tableau", None).unwrap();
        note(&mut b, &sub, "n");
        b.apply(&json!([{"b": root, "ops": [{"o":"new","id":"ok","v":{"type":"board","ref":sub}}]}])).unwrap();
        send(&mut b, &mut a, &p);
        assert_eq!(a.project_of(&sub).unwrap().as_deref(), Some(p.as_str()));
        assert!(a.board(&sub).unwrap().item("n").is_some());
    }
    #[test]
    fn undoing_a_move_out_of_a_project_shares_again() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let root = c.new_board("Projet", None).unwrap();
        let sub = c.new_board("Sous-tableau", None).unwrap();
        note(&mut c, &sub, "n");
        c.apply(&json!([{"b": root, "ops": [{"o":"new","id":"carte","v":{"type":"board","ref":sub}}]}])).unwrap();
        let p = c.add_project(&Keys::generate(), "r", &root, "owner").unwrap();
        let home = c.home();
        c.transfer(&root, &["carte".into()], &home, false, &json!({}), false).unwrap();
        assert_eq!(c.project_of(&sub).unwrap(), None);
        c.step(true).unwrap();
        assert_eq!(c.project_of(&sub).unwrap().as_deref(), Some(p.as_str()));
        assert_eq!(c.path(&sub).unwrap().len(), 2);
    }
    #[test]
    fn undo_ignores_label_changes() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let b = c.new_board("Test", None).unwrap();
        note(&mut c, &b, "n");
        c.apply(&json!([{"b": b, "ops": [{"o":"set","id":"n","k":"l:e1","v":{"n":"Urgent","c":"rouge"}}]}])).unwrap();
        set(&mut c, &b, "n", "x", 2);
        c.save_label("e1", Some("Plus tard"), "bleu").unwrap();
        c.step(true).unwrap();
        let n = c.board(&b).unwrap().item("n").unwrap();
        assert_eq!((&n["x"], &n["l:e1"]["n"]), (&json!(1), &json!("Plus tard")));
    }
    #[test]
    fn early_updates_survive_a_restart() {
        let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (mut a, mut b) = (core(da.path()), core(db.path()));
        let k = Keys::generate();
        let root = a.new_board("Projet", None).unwrap();
        note(&mut a, &root, "n");
        let p = a.add_project(&k, "r", &root, "owner").unwrap();
        b.add_project(&k, "r", &root, "editor").unwrap();
        send(&mut a, &mut b, &p);
        let mut late = vec![];
        for x in [2, 3] {
            set(&mut a, &root, "n", "x", x);
            let out = a.outgoing(&p).unwrap();
            a.confirm(&out[0].0, &out[0].2).unwrap();
            late.push(out[0].1.clone());
        }
        b.incoming(&p, &root, &late[1]).unwrap();
        b.shutdown();
        drop(b);
        let mut b = core(db.path());
        b.incoming(&p, &root, &late[0]).unwrap();
        assert_eq!(b.board(&root).unwrap().item("n").unwrap()["x"], 3);
    }
    #[test]
    fn boards_placed_nowhere_are_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let (lost, shown) = (c.new_board("Perdu", None).unwrap(), c.new_board("Trouvable", None).unwrap());
        let home = c.home();
        c.apply(&json!([{"b": home, "ops": [{"o":"new","id":"c","v":{"type":"board","ref":shown}}]}])).unwrap();
        let r = c.search(&json!({"q": ""})).unwrap().to_string();
        assert!(r.contains(&shown) && !r.contains(&lost));
    }
    #[test]
    fn only_visible_cards_are_counted() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let b = c.new_board("TEST", None).unwrap();
        let shown = |c: &Core| {
            let i = c.info(&b).unwrap();
            [&i["boards"], &i["cards"], &i["unsorted"]].map(|v| v.as_i64().unwrap())
        };
        let mut ops = vec![
            json!({"o":"new","id":"seule","v":{"type":"note","x":0}}),
            json!({"o":"new","id":"col","v":{"type":"column","x":1}}),
            json!({"o":"new","id":"sous","v":{"type":"board","ref":"enfant","in":"col"}}),
            json!({"o":"new","id":"avis","v":{"type":"comment","on":"seule"}}),
        ];
        ops.extend((0..11).map(|i| json!({"o":"new","id":format!("n{i}"),"v":{"type":"note","in":"col"}})));
        c.apply(&json!([{"b": b, "ops": ops}])).unwrap();
        assert_eq!(shown(&c), [1, 13, 0]);
        c.apply(&json!([{"b": b, "ops": [{"o":"set","id":"col","k":"del","v":1}]}])).unwrap();
        assert_eq!(shown(&c), [0, 1, 0]);
        c.apply(&json!([{"b": b, "ops": [{"o":"new","id":"tri","v":{"type":"note","in":"unsorted"}}]}])).unwrap();
        assert_eq!(shown(&c), [0, 1, 1]);
        // Un nombre faux enregistré par une ancienne version est corrigé à l'ouverture.
        c.store.db.execute("UPDATE boards SET cards=12,subs=0,unsorted=0", []).unwrap();
        c.store.db.execute("DELETE FROM kv WHERE k='counts'", []).unwrap();
        drop(c);
        assert_eq!(shown(&core(dir.path())), [0, 1, 1]);
    }
    #[test]
    fn tasks_come_from_every_visible_board() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let (a, b, home) = (c.new_board("Film", None).unwrap(), c.new_board("Jeté", None).unwrap(), c.home());
        c.apply(&json!([{"b": home, "ops": [{"o":"new","id":"a","v":{"type":"board","ref":a}}, {"o":"new","id":"b","v":{"type":"board","ref":b}}]}])).unwrap();
        let list = |l: &str, t: &str| json!([{"o":"new","id":l,"v":{"type":"todo","x":0}}, {"o":"new","id":t,"v":{"type":"task","in":l,"o":1,"text":t,"remind":now()-10}}]);
        let col = json!([{"o":"new","id":"col","v":{"type":"column","x":0}}, {"o":"new","id":"l3","v":{"type":"todo","in":"col"}}, {"o":"new","id":"t3","v":{"type":"task","in":"l3","text":"t3","due":5}}]);
        c.apply(&json!([{"b": a, "ops": list("l1", "t1")}, {"b": a, "ops": list("l2", "t2")}, {"b": a, "ops": col}, {"b": b, "ops": list("l4", "t4")}])).unwrap();
        let names = |c: &mut Core| c.tasks().unwrap().as_array().unwrap().iter().map(|t| t["item"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(names(&mut c), ["t3", "t1", "t2", "t4"]);
        let trash = json!({"o":"set","k":"del","v":1});
        let del = |id: &str| { let mut t = trash.clone(); t["id"] = json!(id); t };
        c.apply(&json!([{"b": a, "ops": [del("l2"), del("col")]}, {"b": home, "ops": [del("b")]}])).unwrap();
        assert_eq!(names(&mut c), ["t1"]);
        // Une base de la 0.1.4 ne connaît pas encore l'emplacement des cartes.
        c.store.db.execute("UPDATE items SET inside=NULL", []).unwrap();
        c.store.db.execute("DELETE FROM kv WHERE k='inside'", []).unwrap();
        drop(c);
        let mut c = core(dir.path());
        assert_eq!(names(&mut c), ["t1"]);
        c.store.set_kv("reminded", &json!(now() - 5000)).unwrap();
        c.check_reminders().unwrap();
        let told: Vec<String> = c.store.db.prepare("SELECT item FROM notices").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(told, ["t1"]);
        assert_eq!(c.search(&json!({"q": "t3"})).unwrap()["items"].as_array().unwrap().len(), 0);
    }
    #[test]
    fn a_copied_group_is_a_new_group() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let b = c.new_board("Film", None).unwrap();
        c.apply(&json!([{"b": b, "ops": [{"o":"new","id":"x","v":{"type":"note","grp":"g"}}, {"o":"new","id":"y","v":{"type":"note","grp":"g"}}]}])).unwrap();
        let made = c.transfer(&b, &["x".into(), "y".into()], &b, true, &json!({}), false).unwrap();
        let grp = |c: &mut Core, i: &str| c.board(&b).unwrap().item(i).unwrap()["grp"].clone();
        let (p, q) = (grp(&mut c, made[0].as_str().unwrap()), grp(&mut c, made[1].as_str().unwrap()));
        assert_eq!(p, q);
        assert_ne!(p, "g");
    }
    #[test]
    fn cards_cannot_be_hijacked() {
        let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (mut a, b) = (core(da.path()), core(db.path()));
        let k = Keys::generate();
        let root = a.new_board("Projet", None).unwrap();
        let id = a.add_project(&k, "r", &root, "owner").unwrap();
        let p = a.project(&id).unwrap().unwrap();
        let card = b.my_card(&p).unwrap()[32..].to_vec();
        let fake = p.keys.seal_signed(json!({"u": b.me, "name": "Sam", "key": b64(&[7; 32])}).to_string().as_bytes(), "card").unwrap();
        let mut reader = p.clone();
        reader.keys.signer = None;
        let low = reader.keys.seal(json!({"u": "autre", "name": "Lea", "role": "editor", "key": b64(&[8; 32])}).to_string().as_bytes(), "card").unwrap();
        let l = a.people(&p, &[card, fake, low, vec![1; 90]]).unwrap();
        assert_eq!(l.len(), 2);
        assert_eq!(l[0]["key"], b64(&b.device().unwrap().public()));
        assert_eq!((&l[0]["role"], &l[1]["role"]), (&json!("editor"), &json!("reader")));
    }
}

fn fold(t: &str) -> String {
    t.to_lowercase()
        .chars()
        .map(|c| match c {
            'à' | 'â' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' => 'i',
            'ô' | 'ö' => 'o',
            'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            c => c,
        })
        .collect()
}
