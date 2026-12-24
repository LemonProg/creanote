//! Versions d'un tableau : son état, gardé sur ce Mac à mesure du travail. En reprendre une crée
//! une copie à côté ; le tableau d'aujourd'hui, et ce que voient les autres, ne bougent pas.
use crate::{
    board::Board,
    core::{Core, new_id, now},
};
use anyhow::{Result, anyhow};
use rusqlite::params;
use serde_json::{Value, json};
use std::collections::HashSet;

const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;
/// Écart minimal entre deux versions automatiques.
const EVERY: i64 = HOUR / 2;
/// Au-delà d'un jour, une version par jour ; au-delà de trente, plus rien, sauf ce qui a un nom.
const KEEP: i64 = 30 * DAY;

impl Core {
    /// Garde l'état actuel. Avec un nom, la version ne s'efface que sur demande.
    pub fn save_version(&mut self, id: &str, name: &str) -> Result<()> {
        let b = self.board(id)?;
        let n = b.counts();
        let count = n.cards + n.boards + n.unsorted;
        let data = b.compact_snapshot()?;
        let files: HashSet<String> = (b.ids().iter().filter_map(|i| b.item(i)))
            .flat_map(|v| ["file", "prev"].map(|k| v[k].as_str().map(String::from)))
            .flatten()
            .collect();
        let at = now();
        let tx = self.store.db.unchecked_transaction()?;
        tx.execute("INSERT INTO versions(board,at,name,cards,data) VALUES(?,?,?,?,?)", params![id, at, name, count, data])?;
        let v = tx.last_insert_rowid();
        for f in files {
            tx.execute("INSERT OR IGNORE INTO version_files VALUES(?,?)", params![v, f])?;
        }
        tx.commit()?;
        self.versioned.insert(id.into(), at);
        self.prune_versions(Some(id))
    }

    /// Après une modification : au plus une version toutes les demi-heures. Rien pour un tableau vide.
    pub(crate) fn auto_version(&mut self, id: &str, gap: i64) -> Result<()> {
        let last = match self.versioned.get(id) {
            Some(t) => *t,
            None => {
                let t = self.store.db.query_row("SELECT COALESCE(MAX(at),0) FROM versions WHERE board=?", [id], |r| r.get(0))?;
                self.versioned.insert(id.into(), t);
                t
            }
        };
        if now() - last < gap || self.board(id)?.ids().is_empty() {
            return Ok(());
        }
        self.save_version(id, "")
    }
    pub(crate) fn version_after_change(&mut self, id: &str) {
        // Une copie de sécurité qui échoue ne doit jamais empêcher d'écrire.
        if let Err(e) = self.auto_version(id, EVERY) {
            eprintln!("version non gardée : {e}");
        }
    }
    /// À l'ouverture : l'état où le tableau a été laissé, si aucune version ne l'a déjà.
    pub(crate) fn version_on_open(&mut self, id: &str) {
        let left = "SELECT modified > COALESCE((SELECT MAX(at) FROM versions WHERE board=?1),0) FROM boards WHERE id=?1";
        if self.store.db.query_row(left, [id], |r| r.get(0)).unwrap_or(false) {
            let _ = self.auto_version(id, 60_000);
        }
    }

    pub fn versions(&self, id: &str) -> Result<Value> {
        let mut st = self.store.db.prepare("SELECT id,at,name,cards FROM versions WHERE board=? ORDER BY at DESC, id DESC")?;
        let rows = st
            .query_map([id], |r| {
                Ok(json!({"id": r.get::<_, i64>(0)?, "at": r.get::<_, i64>(1)?, "name": r.get::<_, String>(2)?, "cards": r.get::<_, i64>(3)?}))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!(rows))
    }

    /// Une version, ou toutes celles du tableau.
    pub fn forget_versions(&mut self, id: &str, one: Option<i64>) -> Result<()> {
        self.store.db.execute("DELETE FROM versions WHERE board=?1 AND (?2 IS NULL OR id=?2)", params![id, one])?;
        self.store.db.execute("DELETE FROM version_files WHERE version NOT IN (SELECT id FROM versions)", [])?;
        // Sinon une nouvelle version naîtrait aussitôt après l'effacement.
        self.versioned.insert(id.into(), now());
        Ok(())
    }

    pub fn prune_versions(&self, only: Option<&str>) -> Result<()> {
        let t = now();
        let mut st = self.store.db.prepare_cached(
            "SELECT id,board,at FROM versions WHERE name='' AND at<?1 AND (?2 IS NULL OR board=?2) ORDER BY board, at DESC",
        )?;
        let rows: Vec<(i64, String, i64)> =
            st.query_map(params![t - DAY, only], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
        let mut days = HashSet::new();
        let mut n = 0;
        for (v, board, at) in rows {
            if t - at > KEEP || !days.insert((board, at / DAY)) {
                self.store.db.prepare_cached("DELETE FROM versions WHERE id=?")?.execute([v])?;
                n += 1;
            }
        }
        if n > 0 {
            self.store.db.execute("DELETE FROM version_files WHERE version NOT IN (SELECT id FROM versions)", [])?;
        }
        Ok(())
    }

    /// Pose sur l'accueil une copie du tableau tel qu'il était. Ses sous-tableaux y sont des
    /// raccourcis vers ceux d'aujourd'hui.
    pub fn open_version(&mut self, version: i64, title: &str) -> Result<Value> {
        let data: Vec<u8> = self
            .store
            .db
            .query_row("SELECT data FROM versions WHERE id=?", [version], |r| r.get(0))
            .map_err(|_| anyhow!("Cette version n'existe plus."))?;
        let old = Board::load("version", Some(data), vec![])?;
        let mut meta = old.meta();
        if let Some(m) = meta.as_object_mut() {
            m.retain(|k, _| !k.starts_with("m:") && k != "tpl" && k != "title");
        }
        let id = self.new_board(title, Some(&meta))?;
        let items = old.ids().into_iter().filter_map(|i| old.item(&i).map(|v| (i, v))).filter(|(_, v)| !v["del"].is_number());
        let items: Vec<(String, Value)> = items
            .map(|(i, mut v)| {
                let o = v.as_object_mut().unwrap();
                o.remove("sync");
                if o.get("type") == Some(&json!("board")) {
                    o.insert("sc".into(), json!(true));
                }
                (i, v)
            })
            .collect();
        self.fill_board(&id, &items)?;
        self.place_on_home(&id)?;
        Ok(json!({"id": id}))
    }

    /// Remplit un tableau neuf, sans que ⌘Z puisse le vider ensuite.
    pub(crate) fn fill_board(&mut self, id: &str, items: &[(String, Value)]) -> Result<()> {
        let b = self.board(id)?;
        b.doc.set_next_commit_origin("sys");
        for (i, v) in items {
            b.create(i, v)?;
        }
        self.settle(id)
    }

    /// Range un tableau sur l'accueil, sous ce qui s'y trouve déjà.
    pub(crate) fn place_on_home(&mut self, id: &str) -> Result<()> {
        let home = self.home();
        let b = self.board(&home)?;
        let here = b.ids().into_iter().filter_map(|i| b.item(&i)).filter(|v| v["in"].is_null() && v["del"].is_null());
        let y = here.filter_map(|v| v["y"].as_f64()).fold(-120.0, f64::max) + 160.0;
        self.apply_from(&json!([{"b": home, "ops": [{"o":"new","id":new_id(),"v":{"type":"board","ref":id,"x":40,"y":y}}]}]), true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    fn core(dir: &std::path::Path) -> Core {
        Core::open(dir, Arc::new(|_| ()), Arc::new(|_| ())).unwrap()
    }
    fn dates(c: &Core, b: &str) -> usize {
        c.versions(b).unwrap().as_array().unwrap().len()
    }

    #[test]
    fn an_old_state_comes_back_as_a_copy() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let (b, sub) = (c.new_board("Film", None).unwrap(), c.new_board("Repérages", None).unwrap());
        assert_eq!(dates(&c, &b), 0, "rien à garder d'un tableau vide");
        let hash = c.store.put_file(b"image").unwrap();
        c.apply(&json!([{"b": b, "ops": [
            {"o":"new","id":"n","v":{"type":"note","x":1,"text":"Première idée"}},
            {"o":"new","id":"i","v":{"type":"image","x":2,"file":hash}},
            {"o":"new","id":"s","v":{"type":"board","ref":sub,"x":3}}]}])).unwrap();
        assert_eq!(dates(&c, &b), 1);
        c.apply(&json!([{"b": b, "ops": [{"o":"del","id":"n"},{"o":"del","id":"i"}]}])).unwrap();
        assert_eq!(dates(&c, &b), 1, "pas deux versions en une demi-heure");
        let v = c.versions(&b).unwrap()[0]["id"].as_i64().unwrap();
        let copy = c.open_version(v, "Film (avant)").unwrap()["id"].as_str().unwrap().to_string();
        let d = c.open_board(&copy).unwrap();
        assert_eq!(d["items"]["n"]["text"]["d"][0][0], "Première idée\n");
        assert_eq!(d["items"]["s"]["sc"], true);
        assert_eq!(c.open_board(&b).unwrap()["items"].as_object().unwrap().len(), 1, "le tableau d'aujourd'hui n'a pas bougé");
        assert_eq!(c.path(&sub).unwrap().last().unwrap()["title"], "Repérages");
        assert_eq!(c.info(&copy).unwrap()["title"], "Film (avant)");
        // Le fichier d'une version gardée n'est pas ramassé, celui d'une version effacée l'est.
        c.apply(&json!([{"b": copy, "ops": [{"o":"del","id":"i"}]}])).unwrap();
        c.forget_versions(&copy, None).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 86400);
        let file = std::fs::File::options().write(true).open(c.store.file_path(&hash).unwrap()).unwrap();
        file.set_modified(old).unwrap();
        c.store.collect_garbage().unwrap();
        assert!(c.store.has_file(&hash));
        c.forget_versions(&b, None).unwrap();
        c.store.collect_garbage().unwrap();
        assert!(!c.store.has_file(&hash));
    }

    #[test]
    fn versions_thin_out_with_time() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let b = c.new_board("Film", None).unwrap();
        c.apply(&json!([{"b": b, "ops": [{"o":"new","id":"n","v":{"type":"note","text":"a"}}]}])).unwrap();
        let noon = (now() / DAY) * DAY - 5 * DAY + 12 * HOUR;
        for (at, name) in [(noon, ""), (noon + HOUR, ""), (noon + 2 * HOUR, "Validée"), (now() - 40 * DAY, ""), (now() - 40 * DAY, "Première")] {
            c.store.db.execute("INSERT INTO versions(board,at,name,cards,data) VALUES(?,?,?,1,x'')", params![b, at, name]).unwrap();
        }
        c.prune_versions(None).unwrap();
        let l = c.versions(&b).unwrap();
        let l: Vec<(i64, &str)> = l.as_array().unwrap().iter().skip(1).map(|v| (v["at"].as_i64().unwrap(), v["name"].as_str().unwrap())).collect();
        assert_eq!(l.len(), 3);
        assert_eq!((l[0], l[1], l[2].1), ((noon + 2 * HOUR, "Validée"), (noon + HOUR, ""), "Première"));
    }
}
