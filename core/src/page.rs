//! Une page montrée sur le web : un tableau que n'importe qui ouvre avec un lien, sans rien installer.
//!
//! Le lien n'ouvre pas le tableau lui-même mais une copie, tenue à jour ici et rangée dans une salle
//! à part. Elle ne contient que ce qui se voit : ni commentaires, ni corbeille, ni « À trier », ni
//! historique, ni noms des personnes. Le lien ne donne donc accès à rien d'autre, même à qui sait
//! lire ce que reçoit son navigateur.
use crate::{
    board::{Board, TEXT_KEYS},
    core::{Core, Project, UNSORTED, s},
    crypto::Keys,
};
use anyhow::{Result, anyhow, bail};
use rusqlite::{OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// Rôle local du projet qui porte la copie.
pub const PAGE: &str = "page";
/// Réveille la mise à jour des copies, par le même chemin que la synchronisation d'un projet.
pub const TICK: &str = "~pages";

/// Ce qui reste à recopier, par tableau montré.
#[derive(Default)]
pub struct Pages(BTreeMap<String, State>);

#[derive(Default)]
struct State {
    /// Tableaux montrés, chacun avec les sous-tableaux que ses cartes ouvrent.
    tree: HashMap<String, Vec<String>>,
    todo: BTreeSet<String>,
    /// Le tableau est à la corbeille : la copie est vide en attendant son retour.
    hidden: bool,
    /// Copies devenues inutiles à chercher, une fois tout recopié.
    sweep: bool,
}

impl State {
    fn new(board: &str) -> Self {
        Self { todo: [board.to_string()].into(), sweep: true, ..Self::default() }
    }
}

/// Le lien d'un tableau.
pub struct Page {
    pub project: Project,
    pub subs: bool,
}

type Items = HashMap<String, Value>;

/// Ce qu'un visiteur voit d'une carte. `None` : rien.
fn clean(id: &str, all: &Items, child: &dyn Fn(&str) -> Option<String>) -> Option<Value> {
    let v = &all[id];
    let shown = |id: &str| {
        let mut cur = id;
        // Borné : deux déplacements simultanés peuvent former une boucle.
        for _ in 0..20 {
            let Some(v) = all.get(cur) else { return false };
            if v["del"].is_number() || v["on"].is_string() || matches!(s(v, "type"), "comment" | "msg") {
                return false;
            }
            match v["in"].as_str() {
                None => return true,
                Some(UNSORTED) => return false,
                Some(p) => cur = p,
            }
        }
        false
    };
    if !shown(id) || [&v["a"], &v["b"]].iter().filter_map(|e| e["id"].as_str()).any(|e| !shown(e)) {
        return None;
    }
    let mut o = v.as_object()?.clone();
    if s(v, "type") == "board" {
        if v["sc"] == true {
            return None;
        }
        o.insert("ref".into(), json!(child(s(v, "ref"))?));
    }
    o.retain(|k, _| !matches!(k.as_str(), "sync" | "who" | "by" | "delBy" | "remind") && !k.starts_with("e:"));
    for k in TEXT_KEYS {
        // Repères des commentaires et des personnes citées.
        for run in o.get_mut(k).and_then(|t| t["d"].as_array_mut()).into_iter().flatten() {
            if let Some(a) = run[1].as_object_mut() {
                a.retain(|k, _| k != "cm" && k != "m");
            }
        }
    }
    Some(Value::Object(o))
}

impl Core {
    /// Au lancement : tout revérifier, au cas où l'application aurait été coupée entre une modification et sa copie.
    pub(crate) fn open_pages(&mut self) -> Result<()> {
        let all: Vec<String> = {
            let mut st = self.store.db.prepare("SELECT substr(k,6) FROM kv WHERE k LIKE 'page:%'")?;
            st.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?
        };
        self.pages.0 = all.into_iter().map(|b| { let st = State::new(&b); (b, st) }).collect();
        Ok(())
    }

    pub fn page(&self, board: &str) -> Result<Option<Page>> {
        let Some(v) = self.store.kv(&format!("page:{board}")) else { return Ok(None) };
        Ok(self.project(s(&v, "project"))?.filter(|p| !p.gone).map(|project| Page { project, subs: v["subs"] == true }))
    }
    /// Tableau d'ici que montre ce projet.
    pub fn page_source(&self, project: &str) -> Option<String> {
        self.pages.0.keys().find(|b| self.store.kv(&format!("page:{b}")).is_some_and(|v| v["project"] == *project)).cloned()
    }

    /// Crée la copie. La salle existe déjà sur le relais.
    pub fn start_page(&mut self, board: &str, keys: &Keys, relay: &str, subs: bool) -> Result<String> {
        self.stop_page(board)?;
        let (id, root) = (keys.room(), keys.page_board(board));
        let tx = self.store.db.unchecked_transaction()?;
        tx.execute("INSERT INTO boards(id,trashed,project) VALUES(?,1,?)", [&root, &id])?;
        tx.execute(
            "INSERT INTO projects(id,root,relay,secret,signer,verifier,role) VALUES(?,?,?,?,?,?,?)",
            params![id, root, relay, keys.secret, keys.signer, keys.verifier, PAGE],
        )?;
        tx.commit()?;
        self.store.set_kv(&format!("page:{board}"), &json!({"project": id, "subs": subs}))?;
        self.pages.0.insert(board.into(), State::new(board));
        (self.wake)(TICK);
        Ok(id)
    }
    pub fn page_subs(&mut self, board: &str, subs: bool) -> Result<()> {
        let slot = format!("page:{board}");
        let mut v = self.store.kv(&slot).ok_or_else(|| anyhow!("Ce tableau n'a pas de lien."))?;
        v["subs"] = json!(subs);
        self.store.set_kv(&slot, &v)?;
        self.pages.0.insert(board.into(), State::new(board));
        (self.wake)(TICK);
        Ok(())
    }
    /// Oublie la copie. Le tableau, lui, ne change pas.
    pub fn stop_page(&mut self, board: &str) -> Result<()> {
        self.pages.0.remove(board);
        let slot = format!("page:{board}");
        let Some(v) = self.store.kv(&slot) else { return Ok(()) };
        let project = s(&v, "project");
        for b in self.boards_of(project)? {
            self.forget(&b)?;
            self.store.db.execute("DELETE FROM kv WHERE k=?", [format!("attente:{b}")])?;
        }
        self.store.db.execute("DELETE FROM projects WHERE id=?", [project])?;
        self.store.db.execute("DELETE FROM uploads WHERE project=?", [project])?;
        self.store.db.execute("DELETE FROM kv WHERE k=?", [slot])?;
        Ok(())
    }
    fn boards_of(&self, project: &str) -> Result<Vec<String>> {
        let mut st = self.store.db.prepare_cached("SELECT id FROM boards WHERE project=?")?;
        Ok(st.query_map([project], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }

    /// Ce qui n'est pas encore en ligne : recopies à faire, tableaux et fichiers à envoyer.
    pub fn page_left(&self, board: &str, project: &str) -> Result<i64> {
        let todo = self.pages.0.get(board).map_or(0, |p| p.todo.len() + p.sweep as usize) as i64;
        let boards: i64 = self.store.db.query_row(
            "SELECT count(*) FROM boards b WHERE b.project=? AND EXISTS(SELECT 1 FROM kv WHERE k='attente:'||b.id)",
            [project],
            |r| r.get(0),
        )?;
        let files: i64 = self.store.db.query_row(
            "SELECT count(DISTINCT f.hash) FROM files f JOIN boards b ON b.id=f.board WHERE b.project=?1
               AND NOT EXISTS(SELECT 1 FROM uploads u WHERE u.project=?1 AND u.hash=f.hash)",
            [project],
            |r| r.get(0),
        )?;
        Ok(todo + boards + files)
    }

    /// Un tableau vient de changer : s'il est montré, sa copie est à refaire.
    pub(crate) fn touch_pages(&mut self, id: &str) {
        if self.pages.0.is_empty() {
            return;
        }
        for p in self.pages.0.values_mut().filter(|p| p.tree.contains_key(id)) {
            p.todo.insert(id.into());
        }
        // Même sans rapport direct : ce changement a pu mettre un tableau montré à la corbeille, ou l'en sortir.
        (self.wake)(TICK);
    }

    /// Avance d'un tableau. `false` : toutes les copies sont à jour.
    pub fn copy_step(&mut self) -> Result<bool> {
        for board in self.pages.0.keys().cloned().collect::<Vec<_>>() {
            let Some(page) = self.page(&board)? else {
                self.pages.0.remove(&board);
                continue;
            };
            let alive = self.alive(&board);
            let st = self.pages.0.get_mut(&board).unwrap();
            if alive == st.hidden {
                *st = State::new(&board);
                st.hidden = !alive;
            }
            if st.hidden {
                st.todo.clear();
            }
            if let Some(b) = st.todo.pop_first() {
                if let Err(e) = self.copy_board(&board, &page, &b) {
                    // Un tableau illisible n'empêche pas de montrer les autres.
                    eprintln!("copie impossible : {e}");
                }
                return Ok(true);
            }
            if std::mem::take(&mut st.sweep) {
                let (mut stack, mut seen) = (vec![], HashSet::new());
                if !st.hidden {
                    stack.push(&board);
                }
                while let Some(b) = stack.pop() {
                    if seen.insert(b) {
                        stack.extend(st.tree.get(b).into_iter().flatten());
                    }
                }
                let keep: HashSet<String> = seen.iter().map(|b| page.project.keys.page_board(b)).collect();
                let stale: Vec<String> = st.tree.keys().filter(|b| !seen.contains(b)).cloned().collect();
                stale.iter().for_each(|b| drop(st.tree.remove(b)));
                for b in self.boards_of(&page.project.id)?.into_iter().filter(|b| !keep.contains(b)) {
                    self.write_copy(&page.project, &b, &Items::new(), &json!({"page": 1, "off": 1}))?;
                }
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn copy_board(&mut self, page_of: &str, page: &Page, id: &str) -> Result<()> {
        let read = |b: &Board| -> (Items, Value) { (b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect(), b.meta()) };
        let (all, mut meta) = match self.opened(id) {
            Some(b) => read(b),
            // Lu à part : l'ouvrir ferait sortir un tableau de la mémoire, avec de quoi l'annuler.
            None => match self.store.load_board(id)? {
                Some((snap, ups)) => read(&Board::load(id, snap, ups)?),
                None => (Items::new(), json!({})),
            },
        };
        let mut refs: Vec<String> = vec![];
        for v in all.values().filter(|v| page.subs && s(v, "type") == "board" && v["sc"] != true) {
            let r = s(v, "ref");
            if self.may_show(r)? {
                refs.push(r.into());
            }
        }
        let child = |r: &str| refs.iter().any(|c| c == r).then(|| page.project.keys.page_board(r));
        let items: Items = all.keys().filter_map(|i| clean(i, &all, &child).map(|v| (i.clone(), v))).collect();
        refs.retain(|r| {
            let copy = page.project.keys.page_board(r);
            items.values().any(|v| s(v, "ref") == copy)
        });
        if let Some(m) = meta.as_object_mut() {
            m.retain(|k, _| !k.starts_with("m:") && k != "tpl");
            m.insert("page".into(), json!(1));
        }
        self.write_copy(&page.project, &page.project.keys.page_board(id), &items, &meta)?;
        let Some(st) = self.pages.0.get_mut(page_of) else { return Ok(()) };
        st.todo.extend(refs.iter().filter(|r| !st.tree.contains_key(*r) && *r != id).cloned());
        st.sweep |= st.tree.insert(id.into(), refs.clone()).is_none_or(|old| old.iter().any(|b| !refs.contains(b)));
        Ok(())
    }
    /// Un sous-tableau gardé sur ce Mac, pas encore reçu, ou confié en lecture seule n'est pas montré.
    fn may_show(&self, id: &str) -> Result<bool> {
        let here: bool = self.store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM snapshots WHERE board=?1) OR EXISTS(SELECT 1 FROM updates WHERE board=?1)",
            [id],
            |r| r.get(0),
        )?;
        Ok(here && !self.kept_here(id) && self.role_of(id)?.as_deref() != Some("reader"))
    }

    /// Amène une copie au contenu voulu, en ne touchant que ce qui change.
    fn write_copy(&mut self, p: &Project, id: &str, items: &Items, meta: &Value) -> Result<()> {
        self.store.db.execute(
            "INSERT INTO boards(id,trashed,project) VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET project=excluded.project",
            [id, &p.id],
        )?;
        let b = self.board(id)?;
        b.doc.set_next_commit_origin("sys");
        let empty = Map::new();
        let (old, new) = (b.meta(), meta.as_object().unwrap_or(&empty));
        for k in old.as_object().into_iter().flat_map(|o| o.keys()).filter(|k| !new.contains_key(*k)) {
            b.set_meta(k, &Value::Null)?;
        }
        for (k, v) in new.iter().filter(|(k, v)| old[*k] != **v) {
            b.set_meta(k, v)?;
        }
        for i in b.ids().iter().filter(|i| !items.contains_key(*i)) {
            b.remove(i)?;
        }
        for (i, v) in items {
            let Some(old) = b.item(i) else {
                b.create(i, v)?;
                continue;
            };
            let (old, new) = (old.as_object().unwrap(), v.as_object().unwrap());
            for k in old.keys().filter(|k| !new.contains_key(*k)) {
                b.set(i, k, &Value::Null)?;
            }
            for (k, v) in new {
                if TEXT_KEYS.contains(&k.as_str()) {
                    if old.get(k).is_none_or(|o| o["d"] != v["d"]) {
                        b.set_text(i, k, &v["d"])?;
                    }
                } else if old.get(k) != Some(v) {
                    b.set(i, k, v)?;
                }
            }
        }
        self.settle(id)?;
        // Hors de la recherche, des tâches et de ce que Claude peut voir.
        self.store.db.execute("UPDATE boards SET trashed=1 WHERE project=?", [&p.id])?;
        Ok(())
    }

    pub(crate) fn role_of(&self, board: &str) -> Result<Option<String>> {
        Ok(self
            .store
            .db
            .prepare_cached("SELECT p.role FROM boards b JOIN projects p ON p.id=b.project WHERE b.id=?")?
            .query_row([board], |r| r.get(0))
            .optional()?)
    }
    /// Projet reçu par un lien de page : on le regarde, sans s'y présenter.
    pub fn is_page(&self, p: &Project) -> bool {
        p.role == PAGE || self.info(&p.root).is_ok_and(|i| i["page"] == 1)
    }

    /// Dans la page web : les données ne contiennent que cette page, et disparaissent avec l'onglet.
    pub fn enter_page(&mut self, code: &str, relay: &str) -> Result<String> {
        let (mut keys, _, root) = Keys::from_invite(code)?;
        // Un lien d'invitation complet n'a rien à faire ici : la page ne doit jamais pouvoir écrire.
        keys.signer = None;
        if root == self.home() {
            bail!("ce lien n'est pas valide");
        }
        let empty = self.home();
        self.forget(&empty)?;
        self.store.set_kv("home", &json!(root))?;
        self.add_project(&keys, relay, &root, "reader")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn core(dir: &std::path::Path) -> Core {
        Core::open(dir, Arc::new(|_| ()), Arc::new(|_| ())).unwrap()
    }
    fn put(c: &mut Core, b: &str, id: &str, v: Value) {
        c.apply(&json!([{"b": b, "ops": [{"o":"new","id":id,"v":v}]}])).unwrap();
    }
    fn set(c: &mut Core, b: &str, id: &str, k: &str, v: Value) {
        c.apply(&json!([{"b": b, "ops": [{"o":"set","id":id,"k":k,"v":v}]}])).unwrap();
    }
    fn settle(c: &mut Core) -> usize {
        (0..200).take_while(|_| c.copy_step().unwrap()).count()
    }
    fn ids(c: &mut Core, b: &str) -> Vec<String> {
        let mut l = c.board(b).unwrap().ids();
        l.sort();
        l
    }

    #[test]
    fn only_what_is_seen_is_copied() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = core(dir.path());
        let home = c.home();
        let (b, sub, other) = (c.new_board("Devis", None).unwrap(), c.new_board("Détail", None).unwrap(), c.new_board("Autre client", None).unwrap());
        put(&mut c, &home, "k", json!({"type":"board","ref":b,"x":0}));
        put(&mut c, &home, "k2", json!({"type":"board","ref":other,"x":0}));
        put(&mut c, &b, "n", json!({"type":"note","x":1,"y":2.5,"w":300.0,"who":"moi","e:🔥:moi":1,"sync":"g","text":{"d":[["Bonjour ",{"b":true}],["Sam",{"m":"u1","cm":"c1"}],["\n",{}]]}}));
        put(&mut c, &b, "com", json!({"type":"comment","on":"n"}));
        put(&mut c, &b, "msg", json!({"type":"msg","in":"com","text":"entre nous"}));
        put(&mut c, &b, "tri", json!({"type":"note","in":UNSORTED,"text":"brouillon"}));
        put(&mut c, &b, "jet", json!({"type":"note","x":0,"text":"jeté","del":1}));
        put(&mut c, &b, "col", json!({"type":"column","x":0,"del":1}));
        put(&mut c, &b, "dedans", json!({"type":"note","in":"col","text":"jeté aussi"}));
        put(&mut c, &b, "l1", json!({"type":"line","a":{"id":"n"},"b":{"x":1,"y":1}}));
        put(&mut c, &b, "l2", json!({"type":"line","a":{"id":"n"},"b":{"id":"jet"}}));
        put(&mut c, &b, "s", json!({"type":"board","ref":sub,"x":9}));
        put(&mut c, &b, "sc", json!({"type":"board","ref":other,"sc":true,"x":9}));
        put(&mut c, &sub, "d", json!({"type":"note","x":1,"text":"prix"}));
        put(&mut c, &other, "secret", json!({"type":"note","x":1,"text":"secret"}));
        c.apply(&json!([{"b": b, "ops": [{"o":"meta","k":"m:u1","v":{"name":"Sam"}},{"o":"meta","k":"color","v":"menthe"}]}])).unwrap();

        let keys = Keys::generate();
        let p = c.start_page(&b, &keys, "r", true).unwrap();
        settle(&mut c);
        let (cb, cs) = (keys.page_board(&b), keys.page_board(&sub));
        assert_eq!(ids(&mut c, &cb), ["l1", "n", "s"]);
        assert_eq!(ids(&mut c, &cs), ["d"]);
        let n = c.board(&cb).unwrap().item("n").unwrap();
        assert_eq!(n["text"]["d"], json!([["Bonjour ",{"b":true}],["Sam\n",{}]]));
        assert_eq!(n.as_object().unwrap().keys().collect::<Vec<_>>(), ["text", "type", "w", "x", "y"]);
        assert_eq!(c.board(&cb).unwrap().item("s").unwrap()["ref"], cs);
        assert_eq!(c.board(&cb).unwrap().meta(), json!({"title":"Devis","color":"menthe","page":1}));
        // Ce qui part au relais ne contient rien d'autre, même dans l'historique.
        let out = c.outgoing(&p).unwrap();
        assert_eq!(out.len(), 2);
        for (_, data, _) in &out {
            for w in ["secret", "entre nous", "brouillon", "jeté", "u1"] {
                assert!(!data.windows(w.len()).any(|x| x == w.as_bytes()), "{w}");
            }
        }
        for (id, _, vv) in &out {
            c.confirm(id, vv).unwrap();
        }
        // Sans modification, rien à renvoyer.
        c.open_pages().unwrap();
        settle(&mut c);
        assert!(c.outgoing(&p).unwrap().is_empty());
        // La copie ne se trouve nulle part dans l'application, et ne s'annule pas.
        assert_eq!(c.search(&json!({"q": "prix"})).unwrap()["items"].as_array().unwrap().len(), 1);
        assert!(c.apply(&json!([{"b": cb, "ops": []}])).is_err());

        set(&mut c, &b, "n", "x", json!(7));
        set(&mut c, &sub, "d", "del", json!(1));
        settle(&mut c);
        assert_eq!(c.board(&cb).unwrap().item("n").unwrap()["x"], 7);
        assert!(ids(&mut c, &cs).is_empty());
        c.step(true).unwrap();
        settle(&mut c);
        assert_eq!(ids(&mut c, &cs), ["d"]);

        // Sans les sous-tableaux, leur contenu s'efface aussi de la copie.
        c.page_subs(&b, false).unwrap();
        settle(&mut c);
        assert_eq!((ids(&mut c, &cb), ids(&mut c, &cs)), (vec!["l1".to_string(), "n".into()], vec![]));
        // À la corbeille, plus rien n'est montré ; restauré, tout revient.
        set(&mut c, &home, "k", "del", json!(1));
        settle(&mut c);
        assert!(ids(&mut c, &cb).is_empty());
        set(&mut c, &home, "k", "del", Value::Null);
        settle(&mut c);
        assert_eq!(ids(&mut c, &cb).len(), 2);

        c.stop_page(&b).unwrap();
        assert!(c.project(&p).unwrap().is_none() && c.boards_of(&p).unwrap().is_empty());
        assert_eq!(c.board(&b).unwrap().ids().len(), 11);
        assert_eq!(settle(&mut c), 0);
    }

    #[test]
    fn a_visitor_only_gets_the_page() {
        let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (mut a, mut b) = (core(da.path()), core(db.path()));
        let home = a.home();
        let t = a.new_board("Devis", None).unwrap();
        put(&mut a, &home, "k", json!({"type":"board","ref":t}));
        put(&mut a, &t, "n", json!({"type":"note","x":1,"text":"bonjour"}));
        let keys = Keys::generate();
        let p = a.start_page(&t, &keys, "https://r.dev", true).unwrap();
        settle(&mut a);
        let link = keys.page_link("https://r.dev", &keys.page_board(&t));
        assert_eq!(b.enter_page(&link, "http://ici").unwrap(), p);
        for (board, data, _) in a.outgoing(&p).unwrap() {
            b.incoming(&p, &board, &data).unwrap();
        }
        let home = b.home();
        assert_eq!(ids(&mut b, &home), ["n"]);
        assert!(b.apply(&json!([{"b": home, "ops": []}])).is_err());
        let seen = b.project(&p).unwrap().unwrap();
        assert!(seen.keys.signer.is_none() && seen.relay == "http://ici" && b.is_page(&seen));
        assert_eq!(b.board(&home).unwrap().meta()["title"], "Devis");
    }
}
