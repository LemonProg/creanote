//! Ce que seule l'application Mac sait faire : fichiers dans Téléchargements, aperçus, pages web, Claude.
use crate::{App, core::Sink, export, mcp, media, s, sauvegarde, store, web};
use anyhow::{Result, anyhow, bail};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

pub struct Mac {
    rt: tokio::runtime::Runtime,
    downloads: PathBuf,
    thumbs: PathBuf,
    socket: PathBuf,
    pub(crate) backup: sauvegarde::Watch,
}
impl Mac {
    pub fn stop(&self) {
        let _ = std::fs::remove_file(&self.socket);
    }
}

impl App {
    pub fn start(dir: &Path, downloads: PathBuf, sink: Sink) -> Result<Arc<Self>> {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build()?;
        let mac = Mac { rt, downloads, thumbs: dir.join("thumbs"), socket: mcp::socket(dir), backup: Default::default() };
        sauvegarde::finish_restore(dir)?;
        let app = Self::open(dir, sink, |core, sink| App {
            core: core.into(),
            sink,
            links: Default::default(),
            transfers: Default::default(),
            mac,
            show: Default::default(),
            copy: Default::default(),
        })?;
        app.watch_backup();
        #[cfg(unix)]
        if let Err(e) = mcp::listen(&app, &app.mac.socket) {
            eprintln!("Claude ne pourra pas joindre CreaNote : {e}");
        }
        Ok(app)
    }
    pub(crate) fn spawn(&self, f: impl Future<Output = ()> + Send + 'static) {
        self.mac.rt.spawn(f);
    }

    pub(crate) fn wait<T>(&self, f: impl Future<Output = T>) -> T {
        self.mac.rt.block_on(f)
    }

    /// Point d'entrée unique de l'interface.
    pub fn rpc(self: &Arc<Self>, cmd: &str, a: Value) -> Result<Value> {
        let lock = || self.core.lock().unwrap();
        let ok = Ok(Value::Null);
        match cmd {
            "share" | "people" | "revoke" | "join" | "sync_start" | "device_drop" | "page_on" | "page_off" | "unshare" => self.mac.rt.block_on(self.online(cmd, a)),
            // Réglés par la personne seulement : aucun outil de Claude ne passe par ici.
            "claude" => lock().claude_state(a["b"].as_str()),
            "claude_set" => lock().claude_set(&a).and(ok),
            "claude_undo" => lock().claude_undo(Some(a["id"].as_i64().ok_or_else(|| anyhow!("action inconnue"))?)),
            "browser" => Ok(self.browser_state()),
            "palette" => {
                let path = self.file(s(&a, "hash")?, None).ok_or_else(|| anyhow!("Cette image n'est pas encore arrivée sur ce Mac."))?;
                Ok(json!(media::palette(&path, a["rot"].as_i64().unwrap_or(0), &a["crop"], 6)?))
            }
            "cover" => {
                let path = self.file(s(&a, "hash")?, None).ok_or_else(|| anyhow!("Ce fichier n'est pas encore arrivé sur ce Mac."))?;
                match media::cover(&std::fs::read(path)?, s(&a, "name")?) {
                    Some(d) => Ok(self.add_file(&d, "apercu.png")?["file"].clone()),
                    None => bail!("Pas d'aperçu possible pour ce fichier."),
                }
            }
            "backup" | "backup_start" | "backup_now" | "backup_stop" | "restore_list" | "restore" => self.backup_rpc(cmd, &a),
            "archive" => {
                let c = lock().gather_archive(s(&a, "b")?)?;
                let path = self.free_path(&format!("{}.creanote", a["name"].as_str().unwrap_or(&c.title)))?;
                let done = std::fs::File::create(&path).map_err(Into::into).and_then(|f| c.write(f));
                if let Err(e) = done {
                    let _ = std::fs::remove_file(&path);
                    return Err(e);
                }
                Ok(json!({"path": path, "name": path.file_name().map(|f| f.to_string_lossy()), "missing": c.missing}))
            }
            "preview" => {
                let (mut v, img) = self.mac.rt.block_on(web::preview(s(&a, "url")?))?;
                if let Some(d) = img {
                    v["prev"] = self.add_file(&d, "")?;
                }
                Ok(v)
            }
            "fetch_image" => {
                let d = self.mac.rt.block_on(web::image(s(&a, "url")?))?;
                self.add_file(&d, "image")
            }
            "geocode" => self.mac.rt.block_on(web::geocode(s(&a, "q")?)),
            "export" => {
                let (name, data) = export::export(&mut lock(), s(&a, "b")?, a["item"].as_str(), s(&a, "format")?)?;
                self.save(&name, &data)
            }
            "save_copy" => {
                let path = lock().store.file_path(s(&a, "hash")?).ok_or_else(|| anyhow!("fichier inconnu"))?;
                self.save(s(&a, "name")?, &std::fs::read(path)?)
            }
            _ => self.local(cmd, a),
        }
    }

    /// Fichier reçu de l'interface en octets bruts.
    pub fn bytes(&self, cmd: &str, name: &str, data: &[u8]) -> Result<Value> {
        match cmd {
            "save" => self.save(name, data),
            "archive" => {
                let mut c = self.core.lock().unwrap();
                let done = c.read_archive(data)?;
                c.update_book()?;
                Ok(done)
            }
            _ => {
                let mut v = self.add_file(data, name)?;
                if v["w"].is_null() && let Some(page) = media::cover(data, name) {
                    v["prev"] = self.add_file(&page, "apercu.png")?["file"].clone();
                }
                Ok(v)
            }
        }
    }

    /// Chemin libre dans Téléchargements : un fichier existant n'est jamais écrasé.
    fn free_path(&self, name: &str) -> Result<PathBuf> {
        let name = export::safe_name(name);
        let (stem, ext) = name.rsplit_once('.').map(|(a, b)| (a, format!(".{b}"))).unwrap_or((&name, String::new()));
        std::fs::create_dir_all(&self.mac.downloads)?;
        let mut path = self.mac.downloads.join(&name);
        let mut n = 2;
        while path.exists() {
            path = self.mac.downloads.join(format!("{stem} ({n}){ext}"));
            n += 1;
        }
        Ok(path)
    }
    pub fn save(&self, name: &str, data: &[u8]) -> Result<Value> {
        let path = self.free_path(name)?;
        std::fs::write(&path, data)?;
        Ok(json!({"path": path, "name": path.file_name().map(|f| f.to_string_lossy())}))
    }

    /// Chemin local d'un fichier ; `width` demande une miniature.
    pub fn file(&self, hash: &str, width: Option<u32>) -> Option<PathBuf> {
        let path = self.core.lock().unwrap().store.file_path(hash)?;
        if !path.exists() {
            return None;
        }
        match width {
            Some(w) => store::thumbnail(&path, &self.mac.thumbs, w.clamp(64, 2400)).ok().or(Some(path)),
            None => Some(path),
        }
    }
}

/// Lecture partielle d'un fichier, nécessaire à la vidéo et au son (`Range: bytes=a-b`).
pub fn read_range(path: &Path, range: Option<&str>) -> std::io::Result<(Vec<u8>, Option<(u64, u64, u64)>)> {
    use std::io::{Read, Seek, SeekFrom};
    let Some((a, b)) = range.and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split_once('-')) else {
        return Ok((std::fs::read(path)?, None));
    };
    let mut f = std::fs::File::open(path)?;
    let len = f.metadata()?.len();
    let (start, end) = match (a.parse::<u64>(), b.parse::<u64>()) {
        (Ok(a), Ok(b)) => (a, b),
        (Ok(a), _) => (a, len.saturating_sub(1)),
        (_, Ok(n)) => (len.saturating_sub(n), len.saturating_sub(1)),
        _ => (0, len.saturating_sub(1)),
    };
    if start >= len || end < start {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "hors du fichier"));
    }
    // Par tranches de 4 Mo : une longue vidéo n'est jamais chargée en entier en mémoire.
    let end = end.min(len - 1).min(start + 4 * 1024 * 1024 - 1);
    f.seek(SeekFrom::Start(start))?;
    let mut buf = vec![0; (end - start + 1) as usize];
    f.read_exact(&mut buf)?;
    Ok((buf, Some((start, end, len))))
}
