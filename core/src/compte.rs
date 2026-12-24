//! Les appareils d'une même personne : son Mac et ses téléphones voient les mêmes tableaux.
//!
//! L'accueil et les tableaux privés forment un projet à part, « le compte », chiffré comme les
//! autres et dont la clé ne va qu'aux appareils de la personne. Un tableau caché, le carnet, y
//! range ce qui n'est pas un tableau : nom, étiquettes, appareils et clés des projets partagés.
use crate::{
    core::{Core, Project, s},
    crypto::{Keys, b64},
};
use anyhow::{Result, anyhow, bail};
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::HashSet;

/// Rôle local du projet « compte ».
pub const MINE: &str = "mine";
/// Identifiant du carnet. Aucun tableau ordinaire ne peut porter ce nom.
pub const BOOK: &str = "~compte";
const LINK: &str = "creanote://telephone/";

/// Ce que l'application doit faire après la lecture du carnet.
#[derive(Default)]
pub struct Moves {
    /// Projets à rejoindre, ou à relire depuis le début.
    pub join: HashSet<String>,
    pub leave: HashSet<String>,
}

impl Core {
    pub fn account(&self) -> Option<String> {
        self.store.kv("account").and_then(|v| v.as_str().map(String::from))
    }
    fn is_account(&self, project: Option<&str>) -> bool {
        project.is_some() && self.account().as_deref() == project
    }
    /// Projet partagé avec d'autres. Le compte n'en est pas un.
    pub fn shared_of(&self, board: &str) -> Result<Option<String>> {
        Ok(self.project_of(board)?.filter(|p| !self.is_account(Some(p))))
    }
    pub(crate) fn trusts(&self, project: Option<&str>) -> bool {
        self.is_account(project)
    }
    /// Tableau que la personne garde sur ce Mac.
    pub fn kept_here(&self, board: &str) -> bool {
        self.store.kv(&format!("prive:{board}")).is_some()
    }

    pub fn trashed(&self, board: &str) -> Result<bool> {
        Ok(self.store.db.query_row("SELECT trashed FROM boards WHERE id=?", [board], |r| r.get(0))?)
    }

    fn write_book(&mut self, set: &[(String, Value)]) -> Result<()> {
        if self.account().is_none() {
            return Ok(());
        }
        let b = self.board(BOOK)?;
        let meta = b.meta();
        let new: Vec<_> = set.iter().filter(|(k, v)| &meta[k] != v).collect();
        if new.is_empty() {
            return Ok(());
        }
        b.doc.set_next_commit_origin("sys");
        for (k, v) in new {
            b.set_meta(k, v)?;
        }
        self.settle(BOOK)
    }

    /// Recopie dans le carnet ce qui a pu changer ici : nom, étiquettes, projets partagés.
    pub fn update_book(&mut self) -> Result<()> {
        let Some(account) = self.account() else { return Ok(()) };
        let old = self.board(BOOK)?.meta();
        // Sur un appareil tout juste relié, le carnet des autres n'est pas encore là : ne rien écrire par-dessus.
        if old["me"].is_null() {
            return Ok(());
        }
        let known = self.store.kv("book:projects").unwrap_or(json!({}));
        let mut want = Map::new();
        let me = self.store.kv("me").unwrap_or_default();
        want.insert("me".into(), json!({"name": me["name"], "color": me["color"]}));
        for l in self.store.labels()?.as_array().into_iter().flatten() {
            want.insert(format!("l:{}", s(l, "id")), json!({"n": l["name"], "c": l["color"]}));
        }
        let kept: Vec<String> = {
            let mut st = self.store.db.prepare("SELECT substr(k,7) FROM kv WHERE k LIKE 'prive:%'")?;
            st.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?
        };
        want.extend(kept.into_iter().map(|b| (format!("x:{b}"), json!(1))));
        let mut seen = known.as_object().cloned().unwrap_or_default();
        for p in self.projects()?.into_iter().filter(|p| p.id != account && !p.gone && p.role != crate::page::PAGE) {
            let v = json!({"link": p.keys.invite(&p.relay, &p.root, p.keys.signer.is_some())?, "owner": p.role == "owner"});
            // Seulement si la clé a changé ici : hors ligne, je peux ignorer qu'elle a changé ailleurs.
            if known[&p.root] != v {
                want.insert(format!("p:{}", p.root), v.clone());
            }
            seen.insert(p.root, v);
        }
        let mut set: Vec<(String, Value)> = vec![];
        for k in old.as_object().into_iter().flatten().map(|(k, _)| k) {
            // Un projet perdu ici ne l'est pas forcément sur mes autres appareils : seul un départ voulu l'efface.
            if k.starts_with("l:") && !want.contains_key(k) {
                set.push((k.clone(), Value::Null));
            }
        }
        set.extend(want);
        self.store.set_kv("book:projects", &Value::Object(seen))?;
        self.write_book(&set)
    }

    /// Ouvre le compte sur ce Mac. La salle existe déjà sur le relais.
    pub fn start_account(&mut self, keys: &Keys, relay: &str, name: &str) -> Result<String> {
        if self.account().is_some() {
            bail!("La synchronisation est déjà active.");
        }
        let (home, id) = (self.home(), keys.room());
        self.enter_account(keys, relay, &home, &id)?;
        self.make_board(BOOK, "", None)?;
        self.store.db.execute("INSERT OR REPLACE INTO boards(id,trashed,project) VALUES(?,1,?)", [BOOK, &id])?;
        self.gather()?;
        self.sign_device(name, true)?;
        self.write_book(&[("me".into(), json!({}))])?;
        self.update_book()?;
        Ok(id)
    }
    fn enter_account(&mut self, keys: &Keys, relay: &str, home: &str, id: &str) -> Result<()> {
        self.store.db.execute(
            "INSERT INTO projects(id,root,relay,secret,signer,verifier,role) VALUES(?,?,?,?,?,?,?)",
            params![id, home, relay, keys.secret, keys.signer, keys.verifier, MINE],
        )?;
        self.store.set_kv("account", &json!(id))
    }
    /// Met dans le compte tout ce qui n'est ni partagé, ni gardé ici.
    pub fn gather(&mut self) -> Result<()> {
        let Some(account) = self.account() else { return Ok(()) };
        let ids: Vec<String> = {
            let mut st = self.store.db.prepare("SELECT id FROM boards WHERE project IS NULL")?;
            st.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?
        };
        for b in ids {
            // Rangé dans un tableau gardé ici : il y reste aussi.
            if !self.path(&b)?.iter().any(|p| self.kept_here(s(p, "id"))) {
                self.store.db.execute("UPDATE boards SET project=?,pushed=NULL WHERE id=?", [&account, &b])?;
            }
        }
        (self.wake)(&account);
        Ok(())
    }

    fn sign_device(&mut self, name: &str, mac: bool) -> Result<()> {
        let key = b64(&self.device()?.public());
        self.write_book(&[(format!("d:{key}"), json!({"name": name, "mac": mac, "at": crate::core::now()}))])
    }

    /// Ce que contient le QR code : à ne montrer qu'à son propre téléphone.
    pub fn phone_link(&self) -> Result<String> {
        let p = self.account().map(|a| self.project(&a)).transpose()?.flatten().ok_or_else(|| anyhow!("La synchronisation n'est pas active."))?;
        let code = p.keys.invite(&p.relay, &p.root, true)?;
        Ok(format!("{LINK}{}.{}", code.rsplit('/').next().unwrap_or_default(), self.me))
    }
    /// Prépare les données d'un appareil neuf, avant sa première ouverture.
    pub fn pair(&mut self, link: &str, name: &str) -> Result<()> {
        let odd = || anyhow!("Ce code n'est pas celui de CreaNote. Affiche-le sur ton Mac : Réglages, Mes appareils.");
        let (code, me) = link.trim().strip_prefix(LINK).and_then(|l| l.rsplit_once('.')).ok_or_else(odd)?;
        let (keys, relay, home) = Keys::from_invite(code).map_err(|_| odd())?;
        if keys.signer.is_none() || me.is_empty() || self.account().is_some() {
            return Err(odd());
        }
        // L'accueil vide créé à l'ouverture laisse sa place à celui du Mac.
        let empty = self.home();
        let i = self.info(&empty)?;
        if i["cards"].as_i64().unwrap_or(0) + i["boards"].as_i64().unwrap_or(0) + i["unsorted"].as_i64().unwrap_or(0) > 0 {
            bail!("Cet appareil a déjà ses propres tableaux.");
        }
        self.forget(&empty)?;
        self.store.set_kv("me", &json!({"id": me, "name": "", "color": "#0F6B5C"}))?;
        self.me = me.into();
        self.store.set_kv("home", &json!(home))?;
        let id = keys.room();
        self.store.db.execute("INSERT OR IGNORE INTO boards(id,title,project) VALUES(?,'Accueil',?)", [&home, &id])?;
        self.store.db.execute("INSERT OR IGNORE INTO boards(id,trashed,project) VALUES(?,1,?)", [BOOK, &id])?;
        self.store.set_kv("appareil", &json!(name))?;
        self.enter_account(&keys, &relay, &home, &id)
    }

    pub fn devices(&mut self) -> Result<Vec<Value>> {
        if self.account().is_none() {
            return Ok(vec![]);
        }
        let mine = b64(&self.device()?.public());
        let meta = self.board(BOOK)?.meta();
        let mut out = vec![];
        for (k, v) in meta.as_object().into_iter().flatten() {
            if let Some(key) = k.strip_prefix("d:") {
                out.push(json!({"key": key, "name": v["name"], "mac": v["mac"], "at": v["at"], "here": key == mine}));
            }
        }
        out.sort_by_key(|v| v["at"].as_i64());
        Ok(out)
    }
    pub fn drop_device(&mut self, key: &str) -> Result<()> {
        self.write_book(&[(format!("d:{key}"), Value::Null)])
    }

    /// Garde un tableau et ses sous-tableaux sur ce Mac, ou les rend à tous mes appareils.
    pub fn keep_here(&mut self, board: &str, keep: bool) -> Result<()> {
        if board == self.home() || self.shared_of(board)?.is_some() {
            bail!("Ce tableau ne peut pas être gardé sur ce Mac seulement.");
        }
        let slot = format!("prive:{board}");
        if !keep {
            self.store.db.execute("DELETE FROM kv WHERE k=?", [slot])?;
            self.write_book(&[(format!("x:{board}"), Value::Null)])?;
            return self.gather();
        }
        self.store.set_kv(&slot, &json!(1))?;
        self.write_book(&[(format!("x:{board}"), json!(1))])?;
        if self.account().is_some() {
            self.adopt(board, None)?;
        }
        Ok(())
    }

    /// Les sous-tableaux d'un tableau privé que je viens de partager partent avec lui.
    pub(crate) fn note_share(&mut self, project: &str, root: &str) -> Result<()> {
        let ids: Vec<String> = {
            let mut st = self.store.db.prepare("SELECT id FROM boards WHERE project=? AND id<>?")?;
            st.query_map([project, root], |r| r.get(0))?.collect::<Result<_, _>>()?
        };
        self.write_book(&ids.iter().map(|b| (format!("b:{b}"), json!(root))).collect::<Vec<_>>())
    }

    /// Note qu'un tableau est passé d'un projet à l'autre par un geste fait ici.
    pub(crate) fn note_move(&mut self, board: &str, from: Option<&str>, to: Option<&str>) -> Result<()> {
        if self.account().is_none() || board == BOOK {
            return Ok(());
        }
        let v = match to {
            Some(p) if self.is_account(from) && !self.is_account(to) => self.project(p)?.map(|p| json!(p.root)),
            _ => Some(Value::Null),
        };
        match v {
            Some(v) => self.write_book(&[(format!("b:{board}"), v)]),
            None => Ok(()),
        }
    }

    /// Quitter un projet partagé : ses tableaux redeviennent privés, ici et sur mes autres appareils.
    pub fn forget_project(&mut self, root: &str) -> Result<()> {
        if self.account().is_none() {
            return Ok(());
        }
        if let Some(mut seen) = self.store.kv("book:projects") {
            seen.as_object_mut().map(|o| o.remove(root));
            self.store.set_kv("book:projects", &seen)?;
        }
        let mut set = vec![(format!("p:{root}"), Value::Null)];
        for (k, v) in self.board(BOOK)?.meta().as_object().into_iter().flatten() {
            if k.starts_with("b:") && v == root {
                set.push((k.clone(), Value::Null));
            }
        }
        self.write_book(&set)?;
        self.gather()
    }

    /// Applique ici ce qu'un autre de mes appareils a écrit dans le carnet.
    pub fn read_book(&mut self) -> Result<Moves> {
        let mut out = Moves::default();
        let Some(account) = self.account() else { return Ok(out) };
        let meta = self.board(BOOK)?.meta();
        let Some(book) = meta.as_object() else { return Ok(out) };
        if book.is_empty() {
            return Ok(out);
        }
        // Mon nom et ma couleur.
        let me = self.store.kv("me").unwrap_or_default();
        if let Some(m) = book.get("me").filter(|m| m["name"] != me["name"] || m["color"] != me["color"]) {
            let me = json!({"id": self.me, "name": m["name"], "color": m["color"]});
            self.store.set_kv("me", &me)?;
            (self.sink)(json!({"t": "me", "me": me}));
        }
        // Mes étiquettes.
        let before = self.store.labels()?;
        let tx = self.store.db.unchecked_transaction()?;
        tx.execute("DELETE FROM labels", [])?;
        for (k, v) in book {
            if let Some(id) = k.strip_prefix("l:") {
                tx.execute("INSERT OR REPLACE INTO labels VALUES(?,?,?)", [id, s(v, "n"), s(v, "c")])?;
            }
        }
        tx.commit()?;
        let after = self.store.labels()?;
        if before != after {
            (self.sink)(json!({"t": "labels", "labels": after}));
        }
        // Projets partagés. Seul ce qui a changé depuis la dernière lecture compte : une clé changée
        // ici à l'instant ne doit pas revenir en arrière.
        let seen = self.store.kv("book:projects").unwrap_or(json!({}));
        let mut now = Map::new();
        for (k, v) in book {
            let Some(root) = k.strip_prefix("p:") else { continue };
            now.insert(root.into(), v.clone());
            if seen[root] == *v {
                continue;
            }
            let Ok((keys, relay, r)) = Keys::from_invite(s(v, "link")) else { continue };
            if r != root {
                continue;
            }
            let id = keys.room();
            let role = if v["owner"] == true { "owner" } else if keys.signer.is_some() { "editor" } else { "reader" };
            match self.projects()?.into_iter().find(|p| p.root == root) {
                Some(p) if p.id == id && !p.gone => continue,
                Some(p) => {
                    self.switch_project(&p.id, &keys, &relay)?;
                    out.leave.insert(p.id);
                }
                None => drop(self.add_project(&keys, &relay, root, role)?),
            }
            self.store.db.execute("UPDATE projects SET role=? WHERE id=?", [role, &id])?;
            out.join.insert(id);
        }
        for (root, _) in seen.as_object().into_iter().flatten().filter(|(r, _)| !now.contains_key(*r)) {
            if let Some(p) = self.projects()?.into_iter().find(|p| p.root == *root && p.id != account) {
                self.leave_project(&p.id)?;
                self.gather()?;
                out.leave.insert(p.id);
            }
        }
        self.store.set_kv("book:projects", &Value::Object(now))?;
        // Tableaux rangés ailleurs par un autre de mes appareils.
        for (k, v) in book {
            if let Some(b) = k.strip_prefix("b:") {
                let Some(p) = self.projects()?.into_iter().find(|p| v == &json!(p.root)) else { continue };
                if !self.is_account(self.project_of(b)?.as_deref()) {
                    continue;
                }
                self.store.db.execute("UPDATE boards SET project=?,pushed=NULL WHERE id=?", [&p.id, b])?;
                self.reparent(b)?;
                // Ce que le relais a déjà envoyé pour ce tableau avait été refusé : tout relire.
                self.store.db.execute("UPDATE projects SET since=0 WHERE id=?", [&p.id])?;
                self.resend(&p.id)?;
                out.leave.insert(p.id.clone());
                out.join.insert(p.id);
            } else if let Some(b) = k.strip_prefix("x:")
                && !self.kept_here(b)
                && self.shared_of(b)?.is_none()
                && self.store.kv(&format!("ailleurs:{b}")).is_none()
            {
                // Gardé sur l'autre appareil : la copie d'ici s'en va. Le carnet peut arriver avant l'accueil,
                // donc avant que ce tableau soit connu ici : il est noté quand même.
                self.drop_tree(b)?;
            }
        }
        Ok(out)
    }

    /// Retrouve le tableau qui porte la carte de `board`.
    fn reparent(&self, board: &str) -> Result<()> {
        self.store.db.execute(
            "UPDATE boards SET (parent,trashed)=(SELECT board,trashed FROM items WHERE ref=?1 ORDER BY trashed,rid DESC LIMIT 1)
             WHERE id=?1 AND EXISTS(SELECT 1 FROM items WHERE ref=?1)",
            [board],
        )?;
        Ok(())
    }
    fn drop_tree(&mut self, board: &str) -> Result<()> {
        let (mut todo, mut seen) = (vec![board.to_string()], HashSet::new());
        while let Some(b) = todo.pop() {
            if seen.insert(b.clone()) && self.shared_of(&b)?.is_none() {
                todo.extend(self.children(&b)?);
                self.forget(&b)?;
                self.store.set_kv(&format!("ailleurs:{b}"), &json!(1))?;
                self.store.db.execute("INSERT OR IGNORE INTO boards(id,parent) SELECT ?1,(SELECT board FROM items WHERE ref=?1 LIMIT 1)", [&b])?;
            }
        }
        Ok(())
    }

    /// Appareils qui recevront la prochaine clé du compte.
    pub fn staying(&mut self, out: &[String]) -> Result<Vec<Value>> {
        let l = self.devices()?.into_iter().filter(|d| d["here"] != true && !out.iter().any(|o| d["key"] == **o));
        Ok(l.map(|d| json!({"u": d["key"], "key": d["key"], "role": "editor"})).collect())
    }
    /// Après le changement de clé : le projet du compte a une nouvelle salle.
    pub(crate) fn account_moved(&self, old: &str, new: &str) -> Result<()> {
        if self.is_account(Some(old)) {
            self.store.set_kv("account", &json!(new))?;
        }
        Ok(())
    }
    /// Première connexion d'un appareil tout juste relié : il se présente aux autres.
    pub fn introduce(&mut self, p: &Project) -> Result<()> {
        if !self.is_account(Some(&p.id)) {
            return Ok(());
        }
        if let Some(name) = self.store.kv("appareil") {
            self.sign_device(name.as_str().unwrap_or(&crate::langue::t("Téléphone")), false)?;
            self.store.db.execute("DELETE FROM kv WHERE k='appareil'", [])?;
        }
        Ok(())
    }
}

