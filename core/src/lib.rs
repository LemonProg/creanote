//! Cœur de CreaNote : tout ce qui touche aux données. L'interface passe par [`App::rpc`].
#![recursion_limit = "512"]
#[cfg(not(target_arch = "wasm32"))]
pub mod archive;
pub mod board;
#[cfg(not(target_arch = "wasm32"))]
pub mod capture;
#[cfg(not(target_arch = "wasm32"))]
pub mod claude;
pub mod compte;
pub mod core;
pub mod crypto;
pub mod dessin;
pub mod langue;
#[cfg(not(target_arch = "wasm32"))]
pub mod export;
#[cfg(not(target_arch = "wasm32"))]
pub mod markdown;
#[cfg(not(target_arch = "wasm32"))]
pub mod mcp;
#[cfg(not(target_arch = "wasm32"))]
pub mod media;
pub mod net;
pub mod page;
#[cfg(not(target_arch = "wasm32"))]
pub mod sauvegarde;
pub mod store;
pub mod sync;
pub mod table;
pub mod transfer;
pub mod versions;
#[cfg(not(target_arch = "wasm32"))]
pub mod web;

use crate::core::{Core, Sink, new_id, now};
use anyhow::{Result, anyhow, bail};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex, OnceLock, atomic::AtomicI64},
    time::Duration,
};
#[cfg(not(target_arch = "wasm32"))]
mod bureau;
#[cfg(not(target_arch = "wasm32"))]
pub use bureau::read_range;
#[cfg(target_arch = "wasm32")]
mod navigateur;
use tokio::sync::mpsc;

/// Serveur de partage de cette version ; l'adresse n'a rien de secret, la clé de création reste dans le Trousseau.
pub const RELAY: &str = "https://creanote-relais.lemonprog.workers.dev";

pub struct App {
    pub core: Mutex<Core>,
    sink: Sink,
    /// Par projet : ses ordres, et le dernier message reçu du relais (-1 hors ligne).
    links: Mutex<HashMap<String, (mpsc::UnboundedSender<sync::Cmd>, Arc<AtomicI64>)>>,
    pub transfers: transfer::Transfers,
    #[cfg(not(target_arch = "wasm32"))]
    mac: bureau::Mac,
    /// Tableau que Claude veut montrer, gardé jusqu'à ce que l'interface soit prête.
    pub show: Mutex<Option<String>>,
    /// Une page montrée sur le web est peut-être à refaire.
    copy: Arc<tokio::sync::Notify>,
}

/// Le serveur commun. Les essais en choisissent un autre, pour ne jamais toucher au vrai.
fn common() -> String {
    #[cfg(feature = "dev-server")]
    if let Ok(r) = std::env::var("CREANOTE_RELAIS") {
        return r;
    }
    RELAY.into()
}

fn s<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or_else(|| anyhow!("paramètre manquant : {k}"))
}

impl App {
    /// Ouvre les données et rejoint les projets partagés. `make` termine l'application selon l'endroit où elle tourne.
    fn open(dir: &Path, sink: Sink, make: impl FnOnce(Core, Sink) -> App) -> Result<Arc<Self>> {
        let slot: Arc<OnceLock<std::sync::Weak<App>>> = Default::default();
        let wake = {
            let slot = slot.clone();
            Arc::new(move |p: &str| {
                if let Some(app) = slot.get().and_then(|w| w.upgrade()) {
                    if p == page::TICK {
                        return app.copy.notify_one();
                    }
                    let _ = app.kick(p, sync::Cmd::Dirty);
                }
            })
        };
        let app = Arc::new(make(Core::open(dir, sink.clone(), wake)?, sink));
        let _ = slot.set(Arc::downgrade(&app));
        let projects = app.core.lock().unwrap().projects()?;
        for p in projects.into_iter().filter(|p| !p.gone) {
            app.connect(&p.id);
        }
        let weak = Arc::downgrade(&app);
        app.spawn(async move {
            loop {
                match weak.upgrade() {
                    Some(app) => drop(app.core.lock().unwrap().check_reminders()),
                    None => return,
                }
                net::sleep(Duration::from_secs(15)).await;
            }
        });
        // Tient à jour les pages montrées sur le web, sans suivre chaque frappe.
        let weak = Arc::downgrade(&app);
        let copy = app.copy.clone();
        app.spawn(async move {
            loop {
                net::sleep(Duration::from_millis(1500)).await;
                loop {
                    let Some(app) = weak.upgrade() else { return };
                    // Le verrou se libère entre deux tableaux : l'écran ne doit rien sentir.
                    let more = app.core.lock().unwrap().copy_step();
                    match more {
                        Ok(true) => {}
                        Ok(false) => break,
                        Err(e) => break eprintln!("pages non mises à jour : {e}"),
                    }
                }
                copy.notified().await;
            }
        });
        let _ = app.core.lock().unwrap().store.collect_garbage();
        Ok(app)
    }

    /// Serveur des nouveaux partages : le commun, sauf si un autre est choisi dans les réglages.
    fn relay(core: &Core) -> String {
        core.store.kv("relay").and_then(|r| r["url"].as_str().map(String::from)).unwrap_or_else(common)
    }
    /// De quoi ouvrir et fermer des salles sur ce serveur.
    pub(crate) fn access(&self, relay: &str) -> Result<sync::Access> {
        let core = self.core.lock().unwrap();
        let own = core.store.kv("relay").filter(|r| r["url"] == *relay);
        Ok(sync::Access { key: own.and_then(|r| r["key"].as_str().map(String::from)).unwrap_or_default(), dev: core.device()? })
    }

    pub fn emit(&self, v: Value) {
        (self.sink)(v)
    }
    pub fn stop(&self) {
        #[cfg(not(target_arch = "wasm32"))]
        self.mac.stop();
        self.links.lock().unwrap().clear();
        self.core.lock().unwrap().shutdown();
    }

    fn connect(self: &Arc<Self>, project: &str) {
        let (tx, rx) = mpsc::unbounded_channel();
        let seen = Arc::new(AtomicI64::new(-1));
        self.links.lock().unwrap().insert(project.into(), (tx, seen.clone()));
        self.spawn(sync::run(self.clone(), project.into(), rx, seen));
    }
    pub fn seen(&self, project: &str) -> Option<Arc<AtomicI64>> {
        self.links.lock().unwrap().get(project).map(|l| l.1.clone())
    }
    /// Suit le projet sous sa nouvelle clé. Sans effet si c'est déjà fait.
    pub fn rekeyed(self: &Arc<Self>, old: &str, keys: &crypto::Keys) -> Result<()> {
        let mut core = self.core.lock().unwrap();
        let Some(p) = core.project(old)? else { return Ok(()) };
        if !core.switch_project(old, keys, &p.relay)? {
            return Ok(());
        }
        core.update_book()?;
        drop(core);
        self.links.lock().unwrap().remove(old);
        self.emit(json!({"t": "moved", "from": old, "to": keys.room()}));
        self.connect(&keys.room());
        Ok(())
    }
    /// Un autre de mes appareils a changé un nom, une clé ou la place d'un tableau.
    fn read_book(self: &Arc<Self>) {
        let moves = match self.core.lock().unwrap().read_book() {
            Ok(m) => m,
            Err(e) => return eprintln!("carnet illisible : {e}"),
        };
        for p in &moves.leave {
            self.links.lock().unwrap().remove(p);
        }
        if !moves.join.is_empty() || !moves.leave.is_empty() {
            for p in &moves.join {
                self.connect(p);
            }
            self.emit(json!({"t": "projects"}));
        }
    }
    pub fn kick(&self, project: &str, cmd: sync::Cmd) -> Result<()> {
        match self.links.lock().unwrap().get(project) {
            Some((tx, _)) => tx.send(cmd).map_err(|_| anyhow!("projet déconnecté")),
            None => Ok(()),
        }
    }

    /// Commandes de l'interface qui ne demandent que les données d'ici.
    fn local(self: &Arc<Self>, cmd: &str, a: Value) -> Result<Value> {
        let lock = || self.core.lock().unwrap();
        let ok = Ok(Value::Null);
        // Le carnet contient des clés : aucune commande ne le touche directement.
        if ["id", "b", "src", "dst", "from"].iter().any(|k| a[k] == compte::BOOK) {
            bail!("Ce tableau n'existe plus.");
        }
        match cmd {
            "init" => {
                let c = lock();
                if let Some(l) = a["lang"].as_str() {
                    langue::set(l);
                    c.name_home()?;
                }
                Ok(json!({"me": c.store.kv("me"), "home": c.home(), "settings": c.store.kv("settings").unwrap_or(json!({})),
                          "labels": c.store.labels()?, "relay": {"url": Self::relay(&c), "own": c.store.kv("relay").is_some_and(|r| r["url"] != *common())},
                          "account": c.account(), "phone": cfg!(target_arch = "wasm32"),
                          "gone": c.account().and_then(|a| c.project(&a).ok().flatten()).is_some_and(|p| p.gone),
                          "show": self.show.lock().unwrap().take()}))
            }
            "open" => lock().open_board(s(&a, "id")?),
            "info" => lock().info(s(&a, "id")?),
            "apply" => lock().apply(&a["groups"]).and(ok),
            "items" => {
                let mut c = lock();
                let b = c.board(s(&a, "b")?)?;
                let ids = a["ids"].as_array().into_iter().flatten().filter_map(|i| i.as_str());
                Ok(ids.map(|i| (i.to_string(), b.item(i).unwrap_or(Value::Null))).collect())
            }
            "text" => lock().text(s(&a, "b")?, s(&a, "id")?, s(&a, "k")?, a["r"].as_u64().unwrap_or(0), &a["d"]),
            "undo" => lock().step(true),
            "redo" => lock().step(false),
            "new_board" => {
                let mut c = lock();
                match a["from"].as_str() {
                    Some(t) => Ok(json!(c.duplicate(t, 0)?)),
                    None => Ok(json!(c.new_board(s(&a, "title")?, a.get("meta"))?)),
                }
            }
            "transfer" => {
                let ids: Vec<String> = serde_json::from_value(a["ids"].clone())?;
                lock().transfer(s(&a, "src")?, &ids, s(&a, "dst")?, a["copy"] == true, &a["set"], a["sync"] == true)
            }
            "copies" => {
                let c = lock();
                let mut out = vec![];
                for (b, i) in c.copies(s(&a, "b")?, s(&a, "id")?)? {
                    out.push(json!({"b": b, "item": i, "title": c.info(&b)?["title"]}));
                }
                Ok(json!(out))
            }
            "empty_trash" => lock().purge(s(&a, "b")?, now()).and(ok),
            "search" => lock().search(&a),
            "templates" => lock().templates(),
            "tasks" => lock().tasks(),
            "cards_of" => lock().cards_of(&serde_json::from_value::<Vec<String>>(a["ids"].clone())?),
            "versions" => lock().versions(s(&a, "b")?),
            "version_save" => lock().save_version(s(&a, "b")?, s(&a, "name")?).and(ok),
            "version_open" => {
                let id = a["id"].as_i64().ok_or_else(|| anyhow!("version inconnue"))?;
                lock().open_version(id, s(&a, "title")?)
            }
            "version_forget" => lock().forget_versions(s(&a, "b")?, a["id"].as_i64()).and(ok),
            "label" => {
                let mut c = lock();
                let id = a["id"].as_str().map(String::from).unwrap_or_else(new_id);
                c.save_label(&id, a["name"].as_str(), a["color"].as_str().unwrap_or(""))?;
                c.update_book()?;
                Ok(json!({"id": id, "labels": c.store.labels()?}))
            }
            "me" => {
                let mut c = lock();
                let me = json!({"id": c.me, "name": s(&a, "name")?, "color": s(&a, "color")?});
                c.store.set_kv("me", &me)?;
                c.update_book()?;
                // La liste d'abord : dans l'en-tête de la boucle, le verrou resterait pris et tout se figerait.
                let projects = c.projects()?;
                drop(c);
                for p in projects {
                    let _ = lock().sign_in(&p);
                    let _ = self.kick(&p.id, sync::Cmd::Card);
                }
                Ok(me)
            }
            "settings" => lock().store.set_kv("settings", &a).and(ok),
            "notices" => {
                let c = lock();
                if a["seen"] == true {
                    c.store.db.execute("UPDATE notices SET seen=1", [])?;
                }
                let mut st = c.store.db.prepare_cached(
                    "SELECT at,kind,board,item,body,seen FROM notices ORDER BY id DESC LIMIT 60",
                )?;
                let rows = st
                    .query_map([], |r| {
                        Ok(json!({"at": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?, "b": r.get::<_, Option<String>>(2)?,
                            "item": r.get::<_, Option<String>>(3)?, "body": r.get::<_, String>(4)?, "seen": r.get::<_, bool>(5)?}))
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(json!(rows))
            }
            // Un dessin SVG, pour en effacer des éléments. Filtré dans les deux sens : il peut venir d'un collaborateur.
            "drawing" => {
                let svg = lock().store.read_file(s(&a, "hash")?).ok_or_else(|| anyhow!("fichier inconnu"))?;
                Ok(json!(String::from_utf8(dessin::clean(&String::from_utf8(svg)?)?.svg)?))
            }
            "drawing_save" => {
                let d = dessin::clean(s(&a, "svg")?)?;
                Ok(json!({"file": lock().store.put_file(&d.svg)?, "size": d.svg.len()}))
            }
            "relay" => {
                let url = s(&a, "url")?.trim().trim_end_matches('/').to_string();
                if url.is_empty() || url == common() && a["key"].as_str().unwrap_or("").is_empty() {
                    // Retour au serveur commun. Une clé déjà connue pour lui reste utile : elle ferme les anciens partages.
                    let c = lock();
                    if c.store.kv("relay").is_some_and(|r| r["url"] != *common()) {
                        c.store.db.execute("DELETE FROM kv WHERE k='relay'", [])?;
                    }
                    return ok;
                }
                if !(url.starts_with("https://") || url.starts_with("http://localhost") || url.starts_with("http://127.0.0.1")) {
                    bail!("L'adresse du serveur doit commencer par https://");
                }
                lock().store.set_kv("relay", &json!({"url": url, "key": a["key"].as_str().unwrap_or("").trim()})).and(ok)
            }
            "share_info" => {
                let mut c = lock();
                let board = s(&a, "b")?;
                let Some(p) = c.shared_of(board)?.map(|p| c.project(&p)).transpose()?.flatten() else {
                    return Ok(json!({"shared": false}));
                };
                Ok(json!({
                    "shared": true, "gone": p.gone, "page": c.is_page(&p), "url": p.relay, "project": p.id, "role": p.role, "root": p.root, "title": c.info(&p.root)?["title"],
                    "members": c.members(board)?,
                    "editor": p.keys.invite(&p.relay, &p.root, true).ok(),
                    "reader": p.keys.invite(&p.relay, &p.root, false).ok(),
                }))
            }
            "leave" => {
                let id = s(&a, "project")?;
                self.links.lock().unwrap().remove(id);
                let mut c = lock();
                let p = c.project(id)?.ok_or_else(|| anyhow!("projet inconnu"))?;
                c.leave_project(id)?;
                c.forget_project(&p.root).and(ok)
            }
            // Lien d'une page web de ce tableau.
            "page_info" => {
                let c = lock();
                let b = s(&a, "b")?;
                let Some(p) = c.page(b)? else {
                    return Ok(json!({"on": false}));
                };
                let (left, id) = (c.page_left(b, &p.project.id)?, p.project.id.clone());
                drop(c);
                let online = self.seen(&id).is_some_and(|s| s.load(std::sync::atomic::Ordering::SeqCst) >= 0);
                Ok(json!({"on": true, "subs": p.subs, "left": left, "online": online, "link": p.project.keys.page_link(&p.project.relay, &p.project.root)}))
            }
            "page_subs" => lock().page_subs(s(&a, "b")?, a["subs"] == true).and(ok),
            // Avant de rejoindre : une page se regarde sans rien demander, une invitation se confirme.
            "link_info" => {
                let link = s(&a, "link")?;
                let (keys, relay, _) = crypto::Keys::from_invite(link)?;
                let c = lock();
                let known = relay == common() || relay == Self::relay(&c) || c.projects()?.iter().any(|p| p.relay == relay);
                Ok(json!({"page": crypto::Keys::is_page_link(link), "relay": relay, "known": known, "here": c.project(&keys.room())?.is_some()}))
            }
            "presence" => self.kick(s(&a, "project")?, sync::Cmd::Presence(a["p"].clone())).and(ok),
            "devices" => {
                let mut c = lock();
                let kept: Vec<Value> = {
                    let mut st = c.store.db.prepare("SELECT b.id,b.title FROM boards b WHERE EXISTS(SELECT 1 FROM kv WHERE k='prive:'||b.id) ORDER BY b.title")?;
                    st.query_map([], |r| Ok(json!({"id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?})))?.collect::<Result<_, _>>()?
                };
                // Ce qu'on peut choisir de garder ici : les tableaux de l'accueil qui ne sont pas partagés.
                let home = c.home();
                let mut boards = vec![];
                for b in c.children(&home)? {
                    let i = c.info(&b)?;
                    if i["shared"] == true || i["away"] == true || c.trashed(&b)? {
                        continue;
                    }
                    boards.push(json!({"id": b, "title": i["title"], "color": i["color"], "icon": i["icon"], "kept": c.kept_here(&b)}));
                }
                Ok(json!({"account": c.account(), "relay": c.account().and_then(|a| c.project(&a).ok()?).map_or_else(|| Self::relay(&c), |p| p.relay), "list": c.devices()?, "kept": kept, "boards": boards}))
            }
            // Seulement sur un appareil neuf : il prend l'accueil et les tableaux de celui qui montre le code.
            "pair" => {
                let id = {
                    let mut c = self.core.lock().unwrap();
                    c.pair(s(&a, "link")?, a["name"].as_str().unwrap_or(&langue::t("Téléphone")))?;
                    c.account().unwrap_or_default()
                };
                self.connect(&id);
                Ok(Value::Null)
            }
            "phone_link" => Ok(json!(lock().phone_link()?)),
            "wake" => {
                let ids: Vec<String> = self.links.lock().unwrap().keys().cloned().collect();
                for p in ids {
                    let _ = self.kick(&p, sync::Cmd::Wake);
                }
                ok
            }
            // Ce qui attend encore d'être envoyé : tableaux modifiés et fichiers.
            "pending" => lock().unsent(),
            "calc" => {
                let rows: Vec<Vec<String>> = serde_json::from_value(a["rows"].clone())?;
                table::calc(&rows).map_err(|e| anyhow!(e))
            }
            "keep_here" => lock().keep_here(s(&a, "b")?, a["on"] == true).and(ok),
            _ => bail!("commande inconnue : {cmd}"),
        }
    }

    /// Commandes qui attendent une réponse du serveur de partage.
    async fn online(self: &Arc<Self>, cmd: &str, a: Value) -> Result<Value> {
        let lock = || self.core.lock().unwrap();
        let ok = Ok(Value::Null);
        match cmd {
            "share" => {
                let board = s(&a, "b")?;
                if board == lock().home() {
                    bail!("L'accueil est privé : partage plutôt un tableau qu'il contient.");
                }
                if lock().shared_of(board)?.is_none() {
                    let url = Self::relay(&lock());
                    let keys = crypto::Keys::generate();
                    let p = core::Project {
                        id: keys.room(), root: board.into(), relay: url, keys, role: "owner".into(), since: 0, gone: false,
                    };
                    sync::create_room(&p, &self.access(&p.relay)?).await?;
                    let id = lock().add_project(&p.keys, &p.relay, board, "owner")?;
                    lock().update_book()?;
                    self.connect(&id);
                }
                self.local("share_info", a)
            }
            // Montre une copie de ce tableau à qui a le lien.
            "page_on" => {
                let b = s(&a, "b")?;
                if b == lock().home() {
                    bail!("L'accueil est privé : montre plutôt un tableau qu'il contient.");
                }
                if lock().role_of(b)?.as_deref() == Some("reader") {
                    bail!("Ce tableau est partagé avec toi en lecture seule.");
                }
                if lock().page(b)?.is_none() {
                    let url = Self::relay(&lock());
                    let keys = crypto::Keys::generate();
                    let p = core::Project {
                        id: keys.room(), root: keys.page_board(b), relay: url.clone(), keys, role: page::PAGE.into(), since: 0, gone: false,
                    };
                    sync::create_room(&p, &self.access(&p.relay)?).await?;
                    let id = lock().start_page(b, &p.keys, &url, a["subs"] != false)?;
                    self.connect(&id);
                }
                self.local("page_info", a)
            }
            // Efface la salle du serveur : chacun garde sa copie, le tableau redevient privé ici.
            "unshare" => {
                let p = lock().project(s(&a, "project")?)?.ok_or_else(|| anyhow!("projet inconnu"))?;
                if p.role != "owner" {
                    bail!("Seule la personne qui a partagé ce projet peut arrêter le partage.");
                }
                sync::close_room(&p, &self.access(&p.relay)?).await?;
                self.links.lock().unwrap().remove(&p.id);
                let mut c = lock();
                c.leave_project(&p.id)?;
                c.forget_project(&p.root).and(ok)
            }
            // Le lien ne montre plus rien, ici comme dans les applications qui l'avaient ouvert.
            "page_off" => {
                let b = s(&a, "b")?;
                let page = lock().page(b)?;
                if let Some(p) = page {
                    sync::close_room(&p.project, &self.access(&p.project.relay)?).await?;
                    self.links.lock().unwrap().remove(&p.project.id);
                }
                lock().stop_page(b).and(ok)
            }
            // Ouvre le compte : à partir de là, mes tableaux privés vont, chiffrés, sur mes autres appareils.
            "sync_start" => {
                let url = Self::relay(&lock());
                if lock().account().is_none() {
                    let keys = crypto::Keys::generate();
                    let p = core::Project {
                        id: keys.room(), root: lock().home(), relay: url.clone(), keys, role: compte::MINE.into(), since: 0, gone: false,
                    };
                    sync::create_room(&p, &self.access(&p.relay)?).await?;
                    let id = lock().start_account(&p.keys, &url, a["name"].as_str().unwrap_or("Mac"))?;
                    self.connect(&id);
                }
                self.local("devices", a)
            }
            // Appareil perdu ou donné : tout ce dont il avait la clé et que je possède change de clé.
            "device_drop" => {
                let key = s(&a, "key")?.to_string();
                let mut list = lock().projects()?;
                list.retain(|p| !p.gone && matches!(p.role.as_str(), compte::MINE | "owner"));
                // Le compte d'abord : c'est par lui que passent les nouvelles clés des projets.
                list.sort_by_key(|p| p.role != compte::MINE);
                if list.first().is_none_or(|p| p.role != compte::MINE) {
                    bail!("Retirer un appareil se fait depuis le Mac qui a activé la synchronisation.");
                }
                let mut late = vec![];
                for p in list {
                    let title = if p.role == compte::MINE { Value::Null } else { lock().info(&p.root)?["title"].clone() };
                    let keep = match sync::cards(&p).await {
                        Ok(cards) => lock().people(&p, &cards)?.iter().filter_map(|v| v["u"].as_str().map(String::from)).collect::<Vec<_>>(),
                        Err(_) => vec![],
                    };
                    match sync::rekey(self, &p, &self.access(&p.relay)?, &keep, std::slice::from_ref(&key)).await {
                        Ok(keys) => self.rekeyed(&p.id, &keys)?,
                        Err(e) if p.role == compte::MINE => return Err(e),
                        Err(_) => late.push(title),
                    }
                    if p.role == compte::MINE {
                        lock().drop_device(&key)?;
                    }
                }
                let mut r = self.local("devices", a)?;
                r["late"] = json!(late);
                Ok(r)
            }
            // Tous ceux qui ont accès, y compris en lecture seule. `ready` : recevra seul la prochaine clé.
            "people" => {
                let p = lock().project(s(&a, "project")?)?.ok_or_else(|| anyhow!("projet inconnu"))?;
                let cards = sync::cards(&p).await;
                let mut c = lock();
                let mut list = c.people(&p, cards.as_deref().unwrap_or_default())?;
                for v in &mut list {
                    v["ready"] = json!(true);
                }
                let me = c.me.clone();
                for (u, v) in c.members(&p.root)?.as_object().into_iter().flatten() {
                    if *u != me && v["out"] != true && !list.iter().any(|p| p["u"] == **u) {
                        list.push(json!({"u": u, "name": v["name"], "color": v["color"], "role": "editor", "ready": false}));
                    }
                }
                Ok(json!({"list": list, "online": cards.is_ok()}))
            }
            // Retire `out` en changeant la clé du projet ; `keep` la reçoit. Les anciennes invitations meurent.
            "revoke" => {
                let ids = |k: &str| -> Result<Vec<String>> { Ok(serde_json::from_value(a[k].clone())?) };
                let (keep, out) = (ids("keep")?, ids("out")?);
                let p = lock().project(s(&a, "project")?)?.ok_or_else(|| anyhow!("projet inconnu"))?;
                if p.role != "owner" {
                    bail!("Seule la personne qui a partagé ce projet peut retirer quelqu'un.");
                }
                let keys = sync::rekey(self, &p, &self.access(&p.relay)?, &keep, &out).await?;
                self.rekeyed(&p.id, &keys).and(ok)
            }
            "join" => {
                let (mut keys, relay, root) = crypto::Keys::from_invite(s(&a, "link")?)?;
                // Mon propre lien : autant ouvrir l'original.
                if let Some(b) = lock().page_source(&keys.room()) {
                    return Ok(json!({"root": b}));
                }
                let old = core::Project {
                    id: keys.room(), root: root.clone(), relay: relay.clone(), keys: keys.clone(), role: String::new(), since: 0, gone: false,
                };
                let dev = lock().device()?;
                match sync::fate(&old, &dev).await {
                    Ok(sync::Fate::Moved(k)) => keys = k,
                    Ok(sync::Fate::Gone) => bail!("Cette invitation n'est plus valable. Demande-en une nouvelle."),
                    // Hors ligne ou salle ouverte : la connexion tranchera.
                    _ => {}
                }
                let role = if keys.signer.is_some() { "editor" } else { "reader" };
                let mut c = lock();
                let placed: bool = c.store.db.query_row("SELECT EXISTS(SELECT 1 FROM items WHERE ref=? AND trashed=0)", [&root], |r| r.get(0))?;
                let id = c.add_project(&keys, &relay, &root, role)?;
                c.update_book()?;
                if !placed {
                    // Posé sur l'accueil, sous ce qui s'y trouve déjà.
                    let home = c.home();
                    let b = c.board(&home)?;
                    let here = b.ids().into_iter().filter_map(|i| b.item(&i)).filter(|v| v["in"].is_null() && v["del"].is_null());
                    let y = here.filter_map(|v| v["y"].as_f64()).fold(-120.0, f64::max) + 160.0;
                    c.apply(&json!([{"b": home, "ops": [{"o":"new","id":new_id(),"v":{"type":"board","ref":root,"x":40,"y":y}}]}]))?;
                }
                drop(c);
                self.connect(&id);
                Ok(json!({"root": root}))
            }
            _ => bail!("commande inconnue : {cmd}"),
        }
    }

    pub fn add_file(&self, data: &[u8], name: &str) -> Result<Value> {
        let hash = self.core.lock().unwrap().store.put_file(data)?;
        let dims = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok().and_then(|r| {
            let mut d = r.into_decoder().ok()?;
            use image::{ImageDecoder, metadata::Orientation as O};
            let (w, h) = d.dimensions();
            Some(match d.orientation().unwrap_or(O::NoTransforms) {
                O::Rotate90 | O::Rotate270 | O::Rotate90FlipH | O::Rotate270FlipH => (h, w),
                _ => (w, h),
            })
        });
        let mime = mime_guess::from_path(name).first_raw().unwrap_or(if dims.is_some() { "image/png" } else { "application/octet-stream" });
        Ok(json!({"file": hash, "name": name, "mime": mime, "size": data.len(), "w": dims.map(|d| d.0), "h": dims.map(|d| d.1)}))
    }
}
