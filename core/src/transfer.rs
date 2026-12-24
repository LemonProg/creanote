//! Fichiers d'un projet partagé : envoi et réception par morceaux chiffrés.
//!
//! Chaque fichier avance seul : un envoi bloqué ou très long n'en retarde aucun autre. Un envoi
//! coupé reprend aux morceaux manquants. Le relais prévient dès qu'un fichier est complet.
use crate::{App, core::Project, net::{Instant, http, sleep, spawn}, sync::token};
use anyhow::{Result, bail};
use futures_util::{StreamExt, TryStreamExt, stream};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{Semaphore, mpsc::UnboundedSender};

/// Taille d'un morceau. Commune à toutes les versions : elle fixe la place de chaque morceau.
const PART: u64 = 900_000;
/// Morceaux en route en même temps, tous fichiers confondus. Le tour de chacun vient dans l'ordre.
const LANES: usize = 4;
/// Essais d'un morceau avant de laisser sa place.
const TRIES: u64 = 3;

struct Try {
    busy: bool,
    /// Prochain essai, et l'attente qui l'a précédé : un fichier peut être annoncé avant d'être arrivé.
    next: Instant,
    wait: u64,
}

pub struct Transfers {
    lanes: Semaphore,
    /// Par projet et empreinte : ce qui est en cours ou à réessayer.
    tries: Mutex<HashMap<(String, String), Try>>,
    http: reqwest::Client,
    /// Fichiers demandés par l'écran d'un téléphone, qui ne garde pas tout le projet. Un Mac prend tout.
    pub wanted: Mutex<HashSet<String>>,
}

impl Default for Transfers {
    fn default() -> Self {
        Self { lanes: Semaphore::new(LANES), tries: Default::default(), http: http(), wanted: Default::default() }
    }
}

impl Transfers {
    /// Heure du prochain essai prévu pour ce projet.
    pub fn next(&self, project: &str) -> Option<Instant> {
        let t = self.tries.lock().unwrap();
        t.iter().filter(|((p, _), t)| p == project && !t.busy).map(|(_, t)| t.next).min()
    }
    /// Oublie les attentes, par exemple au retour de la connexion.
    pub fn retry_now(&self, project: &str, hash: Option<&str>) {
        self.tries.lock().unwrap().retain(|(p, h), t| t.busy || p != project || hash.is_some_and(|x| x != h));
    }
    /// Réserve un fichier, sauf s'il est déjà en cours ou s'il doit encore attendre.
    fn claim(&self, project: &str, hash: &str) -> bool {
        let now = Instant::now();
        let mut t = self.tries.lock().unwrap();
        let t = t.entry((project.into(), hash.into())).or_insert(Try { busy: false, next: now, wait: 1 });
        let free = !t.busy && t.next <= now;
        t.busy |= free;
        free
    }
    fn release(&self, project: &str, hash: &str, ok: bool) {
        let (mut t, key) = (self.tries.lock().unwrap(), (project.into(), hash.into()));
        if ok {
            t.remove(&key);
        } else if let Some(t) = t.get_mut(&key) {
            *t = Try { busy: false, next: Instant::now() + Duration::from_secs(t.wait), wait: (t.wait * 2).min(900) };
        }
    }
}

fn url(p: &Project, hash: &str) -> String {
    format!("{}/r/{}/f/{}", p.relay, p.id, p.keys.file_id(hash))
}
fn aad(hash: &str, i: u64, n: u64) -> String {
    format!("file {hash} {i}/{n}")
}

/// Envoie les fichiers que le relais n'a pas, demande ceux qui manquent ici. `done` est prévenu à
/// la fin de chacun, réussie ou non.
pub fn start(app: &Arc<App>, p: &Project, done: &UnboundedSender<()>) {
    let list: Vec<(String, bool)> = {
        let core = app.core.lock().unwrap();
        if !matches!(core.project(&p.id), Ok(Some(_))) {
            return;
        }
        let sent = |hash: &str| {
            core.store
                .db
                .prepare_cached("SELECT 1 FROM uploads WHERE project=? AND hash=?")
                .and_then(|mut q| q.exists([&p.id, hash]))
                .unwrap_or(true)
        };
        let files = core.project_files(&p.id).unwrap_or_default().into_iter();
        let wanted = app.transfers.wanted.lock().unwrap();
        files
            .filter_map(|h| {
                let have = core.store.has_file(&h);
                let get = !have && (!cfg!(target_arch = "wasm32") || wanted.contains(&h));
                (get || (have && p.keys.signer.is_some() && !sent(&h))).then_some((h, have))
            })
            .collect()
    };
    // Un fichier retiré du projet n'a plus rien à attendre.
    app.transfers.tries.lock().unwrap().retain(|(q, h), t| t.busy || *q != p.id || list.iter().any(|(x, ..)| x == h));
    for (hash, have) in list {
        if !app.transfers.claim(&p.id, &hash) {
            continue;
        }
        let (app, p, done) = (app.clone(), p.clone(), done.clone());
        spawn(async move {
            let res = if have { upload(&app, &p, &hash).await } else { download(&app, &p, &hash).await };
            if res.is_ok() {
                let _ = app.core.lock().unwrap().store.db.execute("INSERT OR IGNORE INTO uploads VALUES(?,?)", [&p.id, &hash]);
            }
            let full = |e: &anyhow::Error| e.downcast_ref::<reqwest::Error>().and_then(|e| e.status()).is_some_and(|s| s == 413);
            if res.as_ref().is_err_and(full) {
                app.emit(json!({"t":"full","project":p.id}));
            }
            app.transfers.release(&p.id, &hash, res.is_ok());
            if res.is_ok() && !have {
                // Reçu d'un projet : une page qui le montre peut maintenant l'envoyer.
                let pages = app.core.lock().unwrap().projects().unwrap_or_default();
                for q in pages.into_iter().filter(|q| q.role == crate::page::PAGE) {
                    app.transfers.retry_now(&q.id, Some(&hash));
                    let _ = app.kick(&q.id, crate::sync::Cmd::Fetch);
                }
            }
            done.send(()).ok();
        });
    }
}

/// Le relais annonce `[morceaux reçus u16][total u16][nom du fichier]`. `true` : un fichier attendu ici est complet.
pub fn announced(app: &App, p: &Project, msg: &[u8]) -> bool {
    let Some((h, id)) = msg.split_first_chunk::<4>() else { return false };
    let (have, n) = (u16::from_be_bytes([h[0], h[1]]), u16::from_be_bytes([h[2], h[3]]));
    let hash = {
        let core = app.core.lock().unwrap();
        let list = core.project_files(&p.id).unwrap_or_default();
        list.into_iter().find(|h| p.keys.file_id(h).as_bytes() == id && !core.store.has_file(h))
    };
    let Some(hash) = hash else { return false };
    if have < n {
        app.emit(json!({"t":"progress","hash":hash,"pct":have as u32 * 100 / n as u32}));
        return false;
    }
    app.transfers.retry_now(&p.id, Some(&hash));
    true
}

/// Récupère tout ce que le relais a et qui manque ici. Échoue si le réseau ne permet pas de le savoir.
pub async fn fetch_all(app: &Arc<App>, p: &Project) -> Result<()> {
    let list = app.core.lock().unwrap().project_files(&p.id)?;
    for hash in list {
        if app.core.lock().unwrap().store.has_file(&hash) {
            continue;
        }
        if let Err(e) = download(app, p, &hash).await {
            match e.downcast_ref::<reqwest::Error>() {
                Some(r) if r.status().is_none_or(|s| s != 404) => return Err(e),
                // Jamais envoyé, ou illisible : attendre n'y changerait rien.
                _ => {}
            }
        }
    }
    Ok(())
}

/// Une requête pour un morceau. Une coupure passagère ne fait pas recommencer tout le fichier.
async fn send(app: &App, p: &Project, req: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder) -> Result<(u64, Vec<u8>)> {
    let mut n = 1;
    loop {
        let res = async {
            let _lane = app.transfers.lanes.acquire().await;
            // Plusieurs morceaux se partagent la connexion : large, pour les plus lentes.
            let res = req(&app.transfers.http).bearer_auth(token(p)).timeout(Duration::from_secs(180)).send().await?.error_for_status()?;
            let parts = res.headers().get("x-parts").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(1);
            Ok::<_, reqwest::Error>((parts, res.bytes().await?.into()))
        }
        .await;
        match res {
            Err(e) if n < TRIES && e.status().is_none_or(|s| s.is_server_error()) => sleep(Duration::from_secs(n)).await,
            res => return Ok(res?),
        }
        n += 1;
    }
}

async fn upload(app: &App, p: &Project, hash: &str) -> Result<()> {
    let len = disk::size(app, hash).await?;
    let (url, n) = (url(p, hash), len.div_ceil(PART).max(1));
    if n > u16::MAX as u64 {
        bail!("fichier trop volumineux");
    }
    let has = async |i: u64| match send(app, p, |c| c.head(format!("{url}/{i}"))).await {
        Ok(_) => Ok(true),
        Err(e) if e.downcast_ref::<reqwest::Error>().and_then(|e| e.status()).is_some_and(|s| s == 404) => Ok(false),
        Err(e) => Err(e),
    };
    // Le dernier morceau part toujours seul, après les autres : s'il est là, tout y est. Après un
    // changement de clé, chacun a les fichiers et un seul envoi suffit.
    if has(n - 1).await? {
        return Ok(());
    }
    let resume = n > 1 && has(0).await?;
    let part = async |i: u64| -> Result<()> {
        if resume && i < n - 1 && has(i).await? {
            return Ok(());
        }
        let clear = disk::part(app, hash, i).await?;
        let body = p.keys.seal(&clear, &aad(hash, i, n))?;
        drop(clear);
        send(app, p, |c| c.put(format!("{url}/{i}?n={n}")).body(body.clone())).await?;
        Ok(())
    };
    let part = &part;
    stream::iter((0..n - 1).map(|i| part(i))).buffer_unordered(LANES).try_collect::<()>().await?;
    part(n - 1).await
}

async fn download(app: &App, p: &Project, hash: &str) -> Result<()> {
    let url = url(p, hash);
    let get = async |i: u64| -> Result<(u64, u64, Vec<u8>)> {
        let (n, body) = send(app, p, |c| c.get(format!("{url}/{i}"))).await?;
        Ok((i, n, p.keys.open(&body, &aad(hash, i, n))?))
    };
    let (_, n, first) = get(0).await?;
    let mut f = disk::Writer::create(app, hash).await?;
    let res = async {
        f.put(0, first).await?;
        if n > 1 {
            // Le dernier d'abord : s'il manque, l'envoi n'est pas fini et le reste attendra.
            let last = get(n - 1).await?;
            let get = &get;
            let mut rest = stream::iter([Ok(last)]).chain(stream::iter((1..n - 1).map(|i| get(i))).buffer_unordered(LANES));
            while let Some(part) = rest.next().await {
                let (i, m, data) = part?;
                if m != n {
                    bail!("morceau invalide");
                }
                f.put(i, data).await?;
            }
        }
        f.finish(app, hash).await
    }
    .await;
    match res {
        Ok(()) => app.emit(json!({"t":"file","hash":hash})),
        Err(_) => f.abandon().await,
    }
    res
}

/// Lecture et écriture des fichiers, au fur et à mesure : une longue vidéo ne passe jamais en entier par la mémoire.
#[cfg(not(target_arch = "wasm32"))]
mod disk {
    use super::*;
    use anyhow::anyhow;
    use std::path::PathBuf;
    use tokio::{
        fs::{self, File},
        io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    };

    fn path(app: &App, hash: &str) -> Result<PathBuf> {
        app.core.lock().unwrap().store.file_path(hash).ok_or_else(|| anyhow!("empreinte invalide"))
    }
    pub async fn size(app: &App, hash: &str) -> Result<u64> {
        Ok(fs::metadata(path(app, hash)?).await?.len())
    }
    pub async fn part(app: &App, hash: &str, i: u64) -> Result<Vec<u8>> {
        let mut f = File::open(path(app, hash)?).await?;
        f.seek(std::io::SeekFrom::Start(i * PART)).await?;
        let mut out = vec![];
        f.take(PART).read_to_end(&mut out).await?;
        Ok(out)
    }
    pub struct Writer {
        file: File,
        tmp: PathBuf,
    }
    impl Writer {
        pub async fn create(app: &App, hash: &str) -> Result<Self> {
            let path = path(app, hash)?;
            fs::create_dir_all(path.parent().ok_or_else(|| anyhow!("chemin invalide"))?).await?;
            let tmp = path.with_extension(format!("part{:x}", u64::from_ne_bytes(crate::crypto::random())));
            Ok(Self { file: File::create(&tmp).await?, tmp })
        }
        pub async fn put(&mut self, i: u64, data: Vec<u8>) -> Result<()> {
            self.file.seek(std::io::SeekFrom::Start(i * PART)).await?;
            Ok(self.file.write_all(&data).await?)
        }
        pub async fn finish(&mut self, app: &App, hash: &str) -> Result<()> {
            self.file.flush().await?;
            let read = self.tmp.clone();
            let sum = tokio::task::spawn_blocking(move || {
                let mut h = blake3::Hasher::new();
                std::io::copy(&mut std::fs::File::open(read)?, &mut h)?;
                Ok::<_, std::io::Error>(h.finalize())
            });
            if sum.await??.to_hex().as_str() != hash {
                bail!("fichier altéré");
            }
            Ok(fs::rename(&self.tmp, path(app, hash)?).await?)
        }
        pub async fn abandon(self) {
            drop(fs::remove_file(&self.tmp).await)
        }
    }
}
/// Dans un navigateur, les fichiers vivent dans la base. Seuls ceux qu'on regarde y arrivent.
#[cfg(target_arch = "wasm32")]
mod disk {
    use super::*;
    use anyhow::anyhow;

    pub async fn size(app: &App, hash: &str) -> Result<u64> {
        app.core.lock().unwrap().store.file_size(hash).ok_or_else(|| anyhow!("fichier absent"))
    }
    pub async fn part(app: &App, hash: &str, i: u64) -> Result<Vec<u8>> {
        app.core.lock().unwrap().store.read_part(hash, i)
    }
    pub struct Writer(Vec<u8>);
    impl Writer {
        pub async fn create(_: &App, _: &str) -> Result<Self> {
            Ok(Self(vec![]))
        }
        pub async fn put(&mut self, i: u64, data: Vec<u8>) -> Result<()> {
            let at = (i * PART) as usize;
            if self.0.len() < at + data.len() {
                self.0.resize(at + data.len(), 0);
            }
            self.0[at..at + data.len()].copy_from_slice(&data);
            Ok(())
        }
        pub async fn finish(&mut self, app: &App, hash: &str) -> Result<()> {
            if blake3::hash(&self.0).to_hex().as_str() != hash {
                bail!("fichier altéré");
            }
            app.core.lock().unwrap().store.write_file(hash, &self.0)
        }
        pub async fn abandon(self) {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn each_file_waits_on_its_own() {
        let t = Transfers::default();
        assert!(t.claim("p", "a") && !t.claim("p", "a"));
        assert!(t.next("p").is_none());
        t.release("p", "a", false);
        // En attente, sans gêner un autre fichier.
        assert!(!t.claim("p", "a") && t.claim("p", "b") && t.next("p").is_some());
        t.retry_now("p", Some("b"));
        assert!(!t.claim("p", "a") && !t.claim("p", "b"));
        t.retry_now("p", Some("a"));
        assert!(t.claim("p", "a"));
        t.release("p", "a", true);
        assert!(t.next("p").is_none());
    }
}
