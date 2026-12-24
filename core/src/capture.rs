//! Capture depuis le navigateur, sans port réseau ni serveur.
//!
//! L'extension CreaNote parle au navigateur, qui lance `creanote chrome-extension://…` et lui passe un
//! message sur son entrée (« native messaging »). Ce relais le remet à l'application par la même prise Unix
//! que Claude. Le navigateur ne le lance que pour notre extension : un site web n'a aucun moyen de l'appeler.
//! L'extension peut lister les titres des tableaux et déposer dans « À trier » ; elle ne lit aucune carte.
use crate::{App, core::{Core, UNSORTED, new_id, now}, markdown::safe_url, mcp, web};
use crate::langue::t;
use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
};

const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Tiré de la clé publique inscrite dans `extension/manifest.json` : le même sur tous les Mac.
pub const ORIGIN: &str = "chrome-extension://nmphpioikkflbeaihohkoljnhdhfcnop/";
const HOST: &str = "app.creanote.navigateur";
/// Un message plus gros ne passerait pas la prise.
const MAX: usize = 30 << 20;

// --- Installation ----------------------------------------------------------------

pub struct Browser {
    pub name: &'static str,
    pub id: &'static str,
    /// Dossier de ses données, sous `~/Library/Application Support`.
    data: &'static str,
}
const BROWSERS: [Browser; 7] = [
    Browser { name: "Dia", id: "company.thebrowser.dia", data: "Dia/User Data" },
    Browser { name: "Google Chrome", id: "com.google.Chrome", data: "Google/Chrome" },
    Browser { name: "Arc", id: "company.thebrowser.Browser", data: "Arc/User Data" },
    Browser { name: "Brave Browser", id: "com.brave.Browser", data: "BraveSoftware/Brave-Browser" },
    Browser { name: "Microsoft Edge", id: "com.microsoft.edgemac", data: "Microsoft Edge" },
    Browser { name: "Vivaldi", id: "com.vivaldi.Vivaldi", data: "Vivaldi" },
    Browser { name: "Chromium", id: "org.chromium.Chromium", data: "Chromium" },
];

/// Navigateurs installés et déjà ouverts une fois.
pub fn browsers(home: &Path) -> Vec<&'static Browser> {
    let here = |b: &&Browser| {
        let app = format!("{}.app", b.name);
        (Path::new("/Applications").join(&app).exists() || home.join("Applications").join(&app).exists()) && data(home, b).is_dir()
    };
    BROWSERS.iter().filter(here).collect()
}
pub fn data(home: &Path, b: &Browser) -> PathBuf {
    home.join("Library/Application Support").join(b.data)
}

const FILES: [(&str, &[u8]); 13] = [
    ("manifest.json", include_bytes!("../../extension/manifest.json")),
    ("fond.js", include_bytes!("../../extension/fond.js")),
    ("langue.js", include_bytes!("../../extension/langue.js")),
    ("_locales/en/messages.json", include_bytes!("../../extension/_locales/en/messages.json")),
    ("_locales/fr/messages.json", include_bytes!("../../extension/_locales/fr/messages.json")),
    ("page.js", include_bytes!("../../extension/page.js")),
    ("fenetre.html", include_bytes!("../../extension/fenetre.html")),
    ("fenetre.css", include_bytes!("../../extension/fenetre.css")),
    ("fenetre.js", include_bytes!("../../extension/fenetre.js")),
    ("icone-16.png", include_bytes!("../../extension/icone-16.png")),
    ("icone-32.png", include_bytes!("../../extension/icone-32.png")),
    ("icone-48.png", include_bytes!("../../extension/icone-48.png")),
    ("icone-128.png", include_bytes!("../../extension/icone-128.png")),
];

/// Range l'extension dans `folder`, à la version de l'application.
pub fn write_extension(folder: &Path) -> Result<()> {
    for l in ["en", "fr"] {
        std::fs::create_dir_all(folder.join("_locales").join(l))?;
    }
    for (name, body) in FILES {
        if name == "manifest.json" {
            let mut m: Value = serde_json::from_slice(body)?;
            m["version"] = json!(VERSION);
            std::fs::write(folder.join(name), serde_json::to_vec_pretty(&m)?)?;
        } else {
            std::fs::write(folder.join(name), body)?;
        }
    }
    Ok(())
}
/// Dit à un navigateur quelle application lancer, et pour quelle extension seulement.
pub fn allow(data: &Path, exe: &Path) -> Result<()> {
    let dir = data.join("NativeMessagingHosts");
    std::fs::create_dir_all(&dir)?;
    let m = json!({"name": HOST, "description": "Capture vers CreaNote", "path": exe, "type": "stdio", "allowed_origins": [ORIGIN]});
    Ok(std::fs::write(dir.join(format!("{HOST}.json")), serde_json::to_vec_pretty(&m)?)?)
}
pub fn forbid(data: &Path) {
    let _ = std::fs::remove_file(data.join("NativeMessagingHosts").join(format!("{HOST}.json")));
}

// --- Côté navigateur ---------------------------------------------------------------

/// Lancé par le navigateur : un message, une réponse, puis fini.
pub fn bridge(dir: &Path, origin: &str, launch: impl Fn() -> Result<()>) -> Result<()> {
    if origin != ORIGIN {
        bail!("extension inconnue");
    }
    let mut len = [0; 4];
    let mut input = std::io::stdin().lock();
    input.read_exact(&mut len)?;
    let len = u32::from_ne_bytes(len) as usize;
    let r = if len > MAX {
        json!({"err": t("C'est trop lourd pour CreaNote.")})
    } else {
        let mut body = vec![0; len];
        input.read_exact(&mut body)?;
        let q: Value = serde_json::from_slice(&body)?;
        let q = json!({"web": q});
        // Un simple bonjour n'ouvre pas l'application.
        let r = if q["web"]["do"] == "hello" { mcp::ask(dir, &q).map(|r| r.unwrap_or(json!({"off": true}))) } else { mcp::reach(dir, &q, &launch) };
        r.unwrap_or_else(|e| json!({"err": t(&e.to_string())}))
    };
    let out = r.to_string();
    let mut o = std::io::stdout().lock();
    o.write_all(&(out.len() as u32).to_ne_bytes())?;
    o.write_all(out.as_bytes())?;
    Ok(o.flush()?)
}

// --- Côté application ----------------------------------------------------------------

impl App {
    /// Seules demandes que l'extension puisse faire.
    pub(crate) fn from_browser(&self, q: &Value) -> Value {
        let run = || -> Result<Value> {
            let first = {
                let c = self.core.lock().unwrap();
                let was = c.store.kv("navigateur").unwrap_or_default();
                if was["on"] != true {
                    bail!("Active d'abord la capture dans CreaNote : Réglages, puis Navigateur.");
                }
                c.store.set_kv("navigateur", &json!({"on": true, "seen": now()}))?;
                was["seen"].is_null()
            };
            if first || q["do"] == "hello" {
                self.emit(json!({"t": "browser"}));
            }
            match q["do"].as_str() {
                Some("hello") => Ok(json!({"version": VERSION})),
                Some("boards") => self.core.lock().unwrap().capture_boards(q["q"].as_str().unwrap_or("")),
                Some("add") => self.capture(q),
                _ => bail!("demande inconnue"),
            }
        };
        run().unwrap_or_else(|e| json!({"err": t(&e.to_string())}))
    }

    fn capture(&self, q: &Value) -> Result<Value> {
        let b = q["b"].as_str().unwrap_or_default().to_string();
        let b = if b.is_empty() { self.core.lock().unwrap().home() } else { b };
        // Avant de charger quoi que ce soit : inutile de garder un fichier qui n'ira nulle part.
        self.core.lock().unwrap().capture_target(&b)?;
        let text = |k: &str, max: usize| q[k].as_str().map(str::trim).filter(|t| !t.is_empty()).map(|t| t.chars().take(max).collect::<String>());
        let url = q["url"].as_str().filter(|u| safe_url(u) && !u.starts_with("mailto:") && u.len() < 8000);
        let v = match q["kind"].as_str() {
            Some("image") => {
                let f = self.capture_image(q)?.ok_or_else(|| anyhow!("Image introuvable."))?;
                json!({"type": "image", "file": f["file"], "name": f["name"], "mime": f["mime"], "size": f["size"], "nw": f["w"], "nh": f["h"],
                    "w": f["w"].as_i64().unwrap_or(320).clamp(80, 320)})
            }
            Some("page") => {
                let url = url.ok_or_else(|| anyhow!("Cette page n'a pas d'adresse à garder."))?;
                // Une page sans image reste un bon lien.
                let img = self.capture_image(q).ok().flatten();
                json!({"type": "link", "url": url, "title": text("title", 400), "desc": text("desc", 400), "prev": img.map(|f| f["file"].clone()), "seen": true})
            }
            Some("text") => {
                let t = text("text", 20_000).ok_or_else(|| anyhow!("Aucun texte sélectionné."))?;
                let mut d = vec![json!([format!("{t}\n"), {}])];
                if let Some(u) = url {
                    d.push(json!([text("title", 120).unwrap_or_else(|| u.into()).replace('\n', " "), {"a": u}]));
                    d.push(json!(["\n", {"k": "small"}]));
                }
                json!({"type": "note", "text": {"d": d}})
            }
            _ => bail!("capture inconnue"),
        };
        let mut c = self.core.lock().unwrap();
        c.capture_target(&b)?;
        let id = new_id();
        let mut v = v;
        v["in"] = json!(UNSORTED);
        v["o"] = json!(now());
        c.apply_from(&json!([{"b": b, "ops": [{"o": "new", "id": id, "v": v}]}]), true)?;
        let title = c.info(&b)?["title"].clone();
        drop(c);
        self.emit(json!({"t": "captured", "b": b, "item": id, "title": title}));
        Ok(json!({"title": title}))
    }

    /// Image envoyée par l'extension, ou à défaut son adresse, que l'application va chercher elle-même.
    fn capture_image(&self, q: &Value) -> Result<Option<Value>> {
        let data = match (q["data"].as_str(), q["src"].as_str()) {
            (Some(d), _) => base64::engine::general_purpose::STANDARD.decode(d).context("Image illisible.")?,
            (_, Some(u)) => self.wait(web::image(u))?,
            _ => return Ok(None),
        };
        // Vérifiée avant d'être gardée : rien d'autre qu'une image n'entre par ici.
        let kind = image::guess_format(&data).map_err(|_| anyhow!("Ce format d'image n'est pas pris en charge."))?;
        image::ImageReader::with_format(std::io::Cursor::new(&data), kind).into_dimensions().map_err(|_| anyhow!("Image illisible."))?;
        let ext = kind.extensions_str().first().copied().unwrap_or("png");
        let name: String = q["name"].as_str().unwrap_or("").chars().filter(|c| !c.is_control() && !"/\\:".contains(*c)).take(80).collect();
        let stem = name.rsplit_once('.').map_or(name.as_str(), |n| n.0).trim();
        let f = self.add_file(&data, &format!("{}.{ext}", if stem.is_empty() { "image" } else { stem }))?;
        Ok(Some(f))
    }

    // --- Réglage ---
    pub fn browser_on(&self, on: bool) -> Result<()> {
        let c = self.core.lock().unwrap();
        c.store.set_kv("navigateur", &if on { json!({"on": true, "seen": c.store.kv("navigateur").unwrap_or_default()["seen"]}) } else { json!({"on": false}) })
    }
    pub fn browser_state(&self) -> Value {
        self.core.lock().unwrap().store.kv("navigateur").unwrap_or(json!({"on": false}))
    }
}

impl Core {
    fn capture_target(&self, b: &str) -> Result<()> {
        if b == crate::compte::BOOK || !self.alive(b) || self.info(b)?["away"] == true {
            bail!("Ce tableau n'existe plus. Choisis-en un autre.");
        }
        self.check_writable(b)
    }
    /// Titres seulement, du plus récemment ouvert au plus ancien.
    fn capture_boards(&self, q: &str) -> Result<Value> {
        let found = self.search(&json!({"q": q}))?;
        let mut out = vec![];
        for b in found["boards"].as_array().into_iter().flatten() {
            let id = b["id"].as_str().unwrap_or_default();
            if self.capture_target(id).is_err() {
                continue;
            }
            let path = self.path(id)?;
            let parent = path.len().checked_sub(2).and_then(|i| path.get(i)).map(|p| p["title"].clone());
            out.push(json!({"id": id, "title": b["title"], "in": parent, "shared": self.info(id)?["shared"], "home": id == self.home()}));
        }
        Ok(json!({"boards": out}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_browser_only_drops_in_unsorted() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::start(dir.path(), dir.path().into(), std::sync::Arc::new(|_| {})).unwrap();
        let ask = |q: Value| app.from_browser(&q);
        assert!(ask(json!({"do": "boards"}))["err"].as_str().unwrap().contains("Active d'abord"));
        app.browser_on(true).unwrap();
        let home = app.core.lock().unwrap().home();
        assert_eq!(ask(json!({"do": "boards"}))["boards"][0]["id"], json!(home));
        for q in [json!({"do": "open", "id": home}), json!({"do": "add", "kind": "image", "data": "PHN2Zz4="}), json!({"do": "add", "kind": "text", "text": "a", "b": crate::compte::BOOK}), json!({"do": "add", "kind": "page", "url": "javascript:alert(1)"}), json!({"do": "add", "kind": "text", "text": "a", "b": "inconnu"})] {
            assert!(ask(q.clone())["err"].is_string(), "{q}");
        }
        assert_eq!(ask(json!({"do": "add", "kind": "text", "text": "Bonjour", "url": "https://a.fr/x", "title": "Un site"}))["title"], "Accueil");
        assert_eq!(ask(json!({"do": "add", "kind": "page", "url": "https://a.fr/x", "title": "T", "data": "zz"}))["title"], "Accueil");
        let items = app.rpc("open", json!({"id": home})).unwrap()["items"].clone();
        let l: Vec<&Value> = items.as_object().unwrap().values().collect();
        assert!(l.len() == 2 && l.iter().all(|v| v["in"] == UNSORTED), "{items}");
        app.browser_on(false).unwrap();
        assert!(ask(json!({"do": "add", "kind": "text", "text": "a"}))["err"].is_string());
        app.stop();
    }
    #[test]
    fn only_our_extension_is_allowed() {
        let dir = tempfile::tempdir().unwrap();
        allow(dir.path(), Path::new("/Applications/CreaNote.app/Contents/MacOS/creanote")).unwrap();
        let f = dir.path().join("NativeMessagingHosts/app.creanote.navigateur.json");
        let m: Value = serde_json::from_slice(&std::fs::read(&f).unwrap()).unwrap();
        assert_eq!(m["allowed_origins"], json!([ORIGIN]));
        forbid(dir.path());
        assert!(!f.exists() && bridge(dir.path(), "chrome-extension://autre/", || Ok(())).is_err());
        write_extension(&dir.path().join("ext")).unwrap();
        let m: Value = serde_json::from_slice(&std::fs::read(dir.path().join("ext/manifest.json")).unwrap()).unwrap();
        assert_eq!(m["version"], VERSION);
        // Aucun accès permanent aux sites, et personne d'autre ne peut parler à l'extension.
        assert!(m["host_permissions"].is_null() && m["content_scripts"].is_null() && m["web_accessible_resources"].is_null());
        assert_eq!(m["externally_connectable"], json!({"ids": []}));
    }
}
