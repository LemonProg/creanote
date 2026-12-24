//! Sauvegarde automatique : toute la base et tous les fichiers, chiffrés, dans un dossier choisi par
//! la personne (en général un disque externe).
//!
//! Le dossier contient `sauvegarde.json` (de quoi reconnaître le bon code), `tableaux/<date>.base` (la
//! base), `tableaux/<date>.liste` (les fichiers dont elle a besoin, écrite en dernier : une sauvegarde
//! sans liste est inachevée) et `fichiers/`, où chaque fichier n'est écrit qu'une fois.
//! Sans le code de secours, rien n'y est lisible. On y voit seulement des dates et des tailles.
use crate::{App, core::{Core, now}, crypto::random, s, store::Store};
use anyhow::{Context, Result, anyhow, bail};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce, aead::{Aead, Payload}};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashSet},
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
    time::Duration,
};

const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;
const FOLDER: &str = "Sauvegarde CreaNote";
const NOTE: &str = "Ce dossier est rempli par CreaNote. Il contient une copie chiffrée de tes tableaux.

Pour la relire : ouvre CreaNote, puis Réglages, Sauvegarde automatique, Restaurer.
Choisis ce dossier et entre ton code de secours. Sans ce code, personne ne peut lire la copie, pas même toi.

Ne renomme et n'efface rien ici : CreaNote retire lui-même les copies trop anciennes.

---

CreaNote fills this folder. It holds an encrypted copy of your boards.

To read it: open CreaNote, then Settings, Automatic backup, Restore.
Choose this folder and enter your recovery code. Without that code nobody can read the copy, not even you.

Do not rename or delete anything here: CreaNote removes copies that are too old by itself.
";

// --- Code et chiffrement ------------------------------------------------------

/// Sans I, L, O ni U, qui se confondent à la relecture.
const ABC: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// Code de secours : 125 bits au hasard, en cinq groupes de cinq.
pub fn new_code() -> String {
    let c: Vec<u8> = random::<25>().iter().map(|b| ABC[*b as usize % 32]).collect();
    c.chunks(5).map(|g| std::str::from_utf8(g).unwrap()).collect::<Vec<_>>().join("-")
}

#[derive(Clone)]
pub struct Key([u8; 32]);

impl Key {
    /// Accepte minuscules, espaces, et les lettres qu'on confond avec des chiffres.
    pub fn from_code(code: &str) -> Result<Self> {
        let c: String = code
            .to_uppercase()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .map(|c| match c { 'O' => '0', 'I' | 'L' => '1', c => c })
            .collect();
        if c.len() != 25 || !c.bytes().all(|b| ABC.contains(&b)) {
            bail!("Le code de secours a 25 lettres et chiffres. Vérifie qu'il est complet.");
        }
        Ok(Self(blake3::derive_key("creanote 2026-12 backup", c.as_bytes())))
    }
    fn check(&self) -> String {
        blake3::Hash::from(blake3::derive_key("creanote 2026-12 backup check", &self.0)).to_hex().to_string()
    }
    /// Nom d'un fichier dans la sauvegarde : ne révèle pas l'empreinte réelle du contenu.
    fn file_id(&self, hash: &str) -> String {
        blake3::keyed_hash(&blake3::derive_key("creanote 2026-12 backup name", &self.0), hash.as_bytes()).to_hex().to_string()
    }
    fn cipher(&self, salt: &[u8; 32]) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new(&blake3::derive_key("creanote 2026-12 backup file", &[&self.0[..], salt].concat()).into())
    }
}

const MAGIC: &[u8; 4] = b"CNS1";
const CHUNK: usize = 1 << 20;
const TAG: u64 = 16;

/// Un nonce par morceau, marqué sur le dernier : ni coupure ni échange de morceaux ne passe inaperçu.
fn nonce(n: u64, last: bool) -> XNonce {
    let mut b = [0u8; 24];
    b[..8].copy_from_slice(&n.to_be_bytes());
    b[23] = last as u8;
    b.into()
}
fn sealed_size(plain: u64) -> u64 {
    36 + plain + plain.div_ceil(CHUNK as u64).max(1) * TAG
}
fn fill(r: &mut impl Read, buf: &mut Vec<u8>, size: usize) -> std::io::Result<()> {
    buf.clear();
    r.take(size as u64).read_to_end(buf).map(drop)
}
/// `name` lie le contenu à son nom : un fichier ne peut pas être présenté à la place d'un autre.
fn seal(key: &Key, name: &str, mut from: impl Read, mut to: impl Write) -> Result<()> {
    let salt: [u8; 32] = random();
    let c = key.cipher(&salt);
    to.write_all(MAGIC)?;
    to.write_all(&salt)?;
    let (mut cur, mut next) = (vec![], vec![]);
    fill(&mut from, &mut cur, CHUNK)?;
    for n in 0.. {
        fill(&mut from, &mut next, CHUNK)?;
        let last = next.is_empty();
        to.write_all(&c.encrypt(&nonce(n, last), Payload { msg: &cur, aad: name.as_bytes() }).map_err(|_| anyhow!("chiffrement impossible"))?)?;
        if last {
            break;
        }
        std::mem::swap(&mut cur, &mut next);
    }
    Ok(())
}
fn open(key: &Key, name: &str, mut from: impl Read, mut to: impl Write) -> Result<()> {
    let odd = || anyhow!("sauvegarde abîmée");
    let mut head = [0u8; 36];
    from.read_exact(&mut head)?;
    if &head[..4] != MAGIC {
        return Err(odd());
    }
    let c = key.cipher(head[4..].try_into()?);
    let (mut cur, mut next) = (vec![], vec![]);
    fill(&mut from, &mut cur, CHUNK + TAG as usize)?;
    for n in 0.. {
        fill(&mut from, &mut next, CHUNK + TAG as usize)?;
        let last = next.is_empty();
        to.write_all(&c.decrypt(&nonce(n, last), Payload { msg: &cur, aad: name.as_bytes() }).map_err(|_| odd())?)?;
        if last {
            break;
        }
        std::mem::swap(&mut cur, &mut next);
    }
    Ok(())
}

/// Écrit à côté puis met en place : une coupure ou un disque arraché ne laisse jamais un fichier à moitié.
fn write_safe(path: &Path, fill: impl FnOnce(&mut File) -> Result<()>) -> Result<()> {
    let tmp = path.with_extension(format!("{:x}.tmp", u64::from_ne_bytes(random())));
    let done = (|| {
        let mut f = File::create(&tmp)?;
        fill(&mut f)?;
        f.sync_all()?;
        Ok(fs::rename(&tmp, path)?)
    })();
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}
fn kind(e: &anyhow::Error) -> Option<ErrorKind> {
    e.chain().find_map(|e| e.downcast_ref::<std::io::Error>()).map(|e| e.kind())
}
/// Ce que la personne peut faire, plutôt que l'erreur du système.
fn explain(e: anyhow::Error) -> anyhow::Error {
    match kind(&e) {
        Some(ErrorKind::StorageFull | ErrorKind::QuotaExceeded) => anyhow!("Il n'y a plus de place pour la sauvegarde. Libère de l'espace ou choisis un autre disque."),
        Some(ErrorKind::PermissionDenied) => anyhow!("macOS refuse à CreaNote l'accès à ce dossier. Autorise-le dans Réglages Système, Confidentialité et sécurité, Fichiers et dossiers."),
        Some(ErrorKind::ReadOnlyFilesystem) => anyhow!("Ce disque est en lecture seule : CreaNote ne peut rien y écrire. Choisis-en un autre."),
        _ => e,
    }
}

// --- Dossier ------------------------------------------------------------------

fn owned_by(root: &Path, key: &Key) -> bool {
    let read = || -> Option<Value> { serde_json::from_slice(&fs::read(root.join("sauvegarde.json")).ok()?).ok() };
    read().is_some_and(|v| v["format"] == 1 && v["check"] == key.check())
}
/// Sauvegardes de ce code : le dossier désigné, ou ceux qu'il contient.
fn find(dir: &Path, key: &Key) -> Vec<PathBuf> {
    if owned_by(dir, key) {
        return vec![dir.into()];
    }
    let inside = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
    let mut l: Vec<_> = inside.filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(FOLDER)) && owned_by(p, key)).collect();
    l.sort();
    l
}
/// Reprend la sauvegarde déjà présente avec ce code, sinon en commence une sans toucher à celle d'un autre.
fn prepare(dir: &Path, key: &Key) -> Result<PathBuf> {
    if let Some(p) = find(dir, key).into_iter().next() {
        return Ok(p);
    }
    let root = (1..).map(|n| dir.join(if n == 1 { FOLDER.into() } else { format!("{FOLDER} {n}") })).find(|p| !p.exists()).unwrap();
    fs::create_dir(&root)?;
    fs::write(root.join("À lire.txt"), NOTE)?;
    write_safe(&root.join("sauvegarde.json"), |f| Ok(f.write_all(json!({"format": 1, "check": key.check()}).to_string().as_bytes())?))?;
    Ok(root)
}
fn base_path(root: &Path, at: i64) -> PathBuf {
    root.join("tableaux").join(format!("{at}.base"))
}
fn list_path(root: &Path, at: i64) -> PathBuf {
    root.join("tableaux").join(format!("{at}.liste"))
}
fn file_path(root: &Path, id: &str) -> PathBuf {
    root.join("fichiers").join(&id[..2]).join(id)
}
fn stamps(root: &Path, ext: &str) -> Vec<i64> {
    let all = fs::read_dir(root.join("tableaux")).into_iter().flatten().flatten().map(|e| e.path());
    let mut l: Vec<i64> = all.filter(|p| p.extension().is_some_and(|e| e == ext)).filter_map(|p| p.file_stem()?.to_str()?.parse().ok()).collect();
    l.sort();
    l
}
/// Sauvegardes achevées, de la plus ancienne à la plus récente.
fn complete(root: &Path) -> Vec<i64> {
    stamps(root, "liste").into_iter().filter(|t| base_path(root, *t).exists()).collect()
}

/// Les trois dernières, une par jour pendant deux semaines, une par mois pendant un an.
fn kept(all: &[i64], now: i64) -> HashSet<i64> {
    let mut keep: HashSet<i64> = all.iter().rev().take(3).copied().collect();
    for (step, span) in [(DAY, 14 * DAY), (30 * DAY, 365 * DAY)] {
        let mut seen = HashSet::new();
        keep.extend(all.iter().rev().filter(|t| now - **t < span && seen.insert(**t / step)));
    }
    keep
}
fn old_enough(p: &Path) -> bool {
    p.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d > Duration::from_secs(86400))
}
fn prune(root: &Path, now: i64) -> Result<()> {
    let keep = kept(&complete(root), now);
    for t in stamps(root, "liste").into_iter().filter(|t| !keep.contains(t)) {
        fs::remove_file(list_path(root, t))?;
    }
    for t in stamps(root, "base").into_iter().filter(|t| !keep.contains(t) && (list_path(root, *t).exists() || now - t > DAY)) {
        fs::remove_file(base_path(root, t))?;
    }
    let mut used = HashSet::new();
    for t in stamps(root, "liste") {
        // Une liste illisible arrête tout : mieux vaut garder trop de fichiers que d'en perdre un.
        used.extend(fs::read_to_string(list_path(root, t))?.lines().map(String::from));
    }
    for dir in fs::read_dir(root.join("fichiers"))?.flatten().filter(|d| d.path().is_dir()) {
        for f in fs::read_dir(dir.path())?.flatten() {
            let name = f.file_name().to_string_lossy().into_owned();
            let ours = name.ends_with(".tmp") || name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit());
            // Récent : peut-être en cours d'écriture.
            if ours && !used.contains(&name) && old_enough(&f.path()) {
                fs::remove_file(f.path())?;
            }
        }
    }
    Ok(())
}

// --- Écriture -----------------------------------------------------------------

/// Retire une copie en clair, même si la suite échoue.
struct Scrap(PathBuf);
impl Drop for Scrap {
    fn drop(&mut self) {
        let _ = if self.0.is_dir() { fs::remove_dir_all(&self.0) } else { fs::remove_file(&self.0) };
    }
}

fn hashes(db: &Connection) -> Result<BTreeSet<String>> {
    let mut st = db.prepare("SELECT hash FROM files UNION SELECT hash FROM version_files")?;
    let l = st.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<BTreeSet<_>, _>>()?;
    Ok(l.into_iter().filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())).collect())
}
fn source(data: &Path, hash: &str) -> PathBuf {
    data.join("files").join(&hash[..2]).join(&hash[2..])
}

/// Une sauvegarde complète. `last` : l'état rendu par la précédente. Lit la base par une autre
/// connexion : l'application ne s'arrête pas pendant ce temps.
fn backup(data: &Path, root: &Path, key: &Key, at: i64, last: &Value, step: &dyn Fn(usize, usize)) -> Result<Value> {
    let copy = Scrap(data.join("sauvegarde-en-cours.db"));
    let _ = fs::remove_file(&copy.0);
    let db = Connection::open_with_flags(data.join("creanote.db"), OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_secs(20))?;
    db.execute("VACUUM INTO ?", [copy.0.to_str().ok_or_else(|| anyhow!("dossier de données illisible"))?])?;
    drop(db);
    let files = {
        let db = Connection::open_with_flags(&copy.0, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        hashes(&db)?
    };
    let hash = { let mut h = blake3::Hasher::new(); h.update_reader(File::open(&copy.0)?)?; h.finalize().to_hex().to_string() };
    fs::create_dir_all(root.join("tableaux"))?;
    fs::create_dir_all(root.join("fichiers"))?;
    let (mut list, mut missing) = (String::new(), 0);
    for (n, h) in files.iter().enumerate() {
        step(n, files.len());
        let id = key.file_id(h);
        list += &format!("{id}\n");
        let to = file_path(root, &id);
        let here = fs::metadata(&to).map(|m| m.len()).ok();
        let Ok(size) = fs::metadata(source(data, h)).map(|m| m.len()) else {
            // Pas encore arrivé sur ce Mac.
            missing += here.is_none() as i64;
            continue;
        };
        if here == Some(sealed_size(size)) {
            continue;
        }
        fs::create_dir_all(to.parent().unwrap())?;
        match write_safe(&to, |f| seal(key, &id, File::open(source(data, h))?, f)) {
            // Un disque au format FAT refuse les fichiers de plus de 4 Go : les autres passent quand même.
            Err(e) if kind(&e) == Some(ErrorKind::FileTooLarge) => missing += 1,
            r => r?,
        }
    }
    let known = last["root"] == json!(root) && last["hash"] == *hash && last["stamp"].as_i64().is_some_and(|t| complete(root).contains(&t));
    let stamp = if known { last["stamp"].as_i64().unwrap() } else { at };
    if !known {
        write_safe(&base_path(root, at), |f| seal(key, "base", File::open(&copy.0)?, f))?;
        write_safe(&list_path(root, at), |f| Ok(f.write_all(list.as_bytes())?))?;
    }
    // Le ménage peut échouer sans que la sauvegarde soit mauvaise.
    if let Err(e) = prune(root, at) {
        eprintln!("ménage des sauvegardes : {e}");
    }
    Ok(json!({"at": at, "stamp": stamp, "hash": hash, "root": root, "files": files.len(), "missing": missing}))
}

// --- Restauration -------------------------------------------------------------

/// Remet un fichier dans CreaNote après avoir vérifié son contenu.
fn bring_back(root: &Path, key: &Key, data: &Path, hash: &str) -> Result<()> {
    let to = source(data, hash);
    if to.exists() {
        return Ok(());
    }
    fs::create_dir_all(to.parent().unwrap())?;
    let id = key.file_id(hash);
    write_safe(&to, |f| {
        let mut out = Hashing(f, blake3::Hasher::new());
        open(key, &id, File::open(file_path(root, &id))?, &mut out)?;
        if out.1.finalize().to_hex().as_str() != hash {
            bail!("fichier abîmé");
        }
        Ok(())
    })
}
struct Hashing<'a>(&'a mut File, blake3::Hasher);
impl Write for Hashing<'_> {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        let n = self.0.write(b)?;
        self.1.update(&b[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}
/// Rapporte les fichiers de la base `db`. Un fichier absent ou abîmé n'arrête pas le reste ; rend leur nombre.
fn bring_files(root: &Path, key: &Key, data: &Path, all: &BTreeSet<String>, step: &dyn Fn(usize, usize)) -> Result<i64> {
    let mut missing = 0;
    for (n, h) in all.iter().enumerate() {
        step(n, all.len());
        if let Err(e) = bring_back(root, key, data, h) {
            if matches!(kind(&e), Some(ErrorKind::StorageFull | ErrorKind::QuotaExceeded)) {
                bail!("Il n'y a plus assez de place sur ce Mac pour tout restaurer.");
            }
            missing += 1;
        }
    }
    Ok(missing)
}
/// Déchiffre la base d'une sauvegarde dans le dossier `to`.
fn bring_base(root: &Path, key: &Key, at: i64, to: &Path) -> Result<()> {
    let _ = fs::remove_dir_all(to);
    fs::create_dir_all(to)?;
    let from = File::open(base_path(root, at)).context("Cette sauvegarde n'est plus dans le dossier.")?;
    write_safe(&to.join("creanote.db"), |f| open(key, "base", from, f)).map_err(|_| anyhow!("Cette sauvegarde est abîmée. Choisis-en une autre dans la liste."))
}

/// Remplace la base au démarrage, avant de l'ouvrir. Une coupure en route se reprend au lancement suivant.
pub(crate) fn finish_restore(data: &Path) -> Result<()> {
    let ready = data.join("restauration");
    if ready.join("creanote.db").exists() {
        let aside = data.join(format!("avant-restauration-{}", now()));
        fs::create_dir_all(&aside)?;
        for f in ["creanote.db-wal", "creanote.db-shm", "creanote.db"] {
            if data.join(f).exists() {
                fs::rename(data.join(f), aside.join(f))?;
            }
        }
        fs::rename(ready.join("creanote.db"), data.join("creanote.db"))?;
    }
    if ready.exists() {
        fs::remove_dir_all(ready)?;
    }
    Ok(())
}

// --- Application --------------------------------------------------------------

/// Ce que l'application retient entre deux sauvegardes.
#[derive(Default)]
pub struct Watch {
    /// Une seule sauvegarde ou restauration à la fois.
    busy: Mutex<()>,
    live: Mutex<Live>,
}
#[derive(Default)]
struct Live {
    running: bool,
    error: Option<String>,
    /// Compteur d'écritures de la base à la dernière sauvegarde de cette session.
    changes: Option<u64>,
    tried: i64,
}
const CONFIG: &str = "sauvegarde";
const STATE: &str = "sauvegarde.json";

fn same_disk(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        matches!((a.metadata(), b.metadata()), (Ok(a), Ok(b)) if a.dev() == b.dev())
    }
    #[cfg(not(unix))]
    {
        let _ = (a, b);
        false
    }
}
/// Au plus une par heure. Après un échec, un nouvel essai toutes les dix minutes.
fn due(now: i64, done: i64, tried: i64, changed: bool) -> bool {
    changed && now - done >= HOUR && now - tried >= HOUR / 6
}

impl App {
    fn data(&self) -> PathBuf {
        self.core.lock().unwrap().store.dir.clone()
    }
    fn backup_config(&self) -> (Option<PathBuf>, Option<String>) {
        let v = self.core.lock().unwrap().store.kv(CONFIG).unwrap_or_default();
        (v["dir"].as_str().map(Into::into), v["code"].as_str().map(String::from))
    }
    fn backup_state(&self) -> Value {
        fs::read(self.data().join(STATE)).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default()
    }
    /// Avancement montré dans les réglages, sans noyer l'écran de messages.
    fn backup_step(&self) -> impl Fn(usize, usize) + '_ {
        let shown = std::cell::Cell::new(None);
        move |n, all| {
            let pct = n * 100 / all.max(1);
            if shown.replace(Some(pct)) != Some(pct) {
                self.emit(json!({"t": "backup", "pct": pct}));
            }
        }
    }

    /// Surveille les changements et le retour du disque.
    pub(crate) fn watch_backup(self: &Arc<Self>) {
        let weak: Weak<Self> = Arc::downgrade(self);
        self.spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                let Some(app) = weak.upgrade() else { return };
                let _ = tokio::task::spawn_blocking(move || {
                    let done = app.backup_state()["at"].as_i64().unwrap_or(0);
                    let changes = app.core.lock().unwrap().store.db.total_changes();
                    let go = {
                        let l = app.mac.backup.live.lock().unwrap();
                        due(now(), done, l.tried, l.changes != Some(changes))
                    };
                    if go && app.backup_config().0.is_some_and(|d| d.join("sauvegarde.json").exists()) {
                        let _ = app.backup_now();
                    }
                })
                .await;
            }
        });
    }

    fn backup_now(&self) -> Result<()> {
        let (Some(root), Some(code)) = self.backup_config() else { bail!("La sauvegarde automatique n'est pas activée.") };
        let Ok(_busy) = self.mac.backup.busy.try_lock() else { return Ok(()) };
        let changes = self.core.lock().unwrap().store.db.total_changes();
        {
            let mut l = self.mac.backup.live.lock().unwrap();
            (l.running, l.tried) = (true, now());
        }
        self.emit(json!({"t": "backup"}));
        let done = (|| {
            let key = Key::from_code(&code)?;
            if !owned_by(&root, &key) {
                bail!("Le dossier de sauvegarde est introuvable. Branche ton disque, ou choisis un autre dossier.");
            }
            let data = self.data();
            let v = backup(&data, &root, &key, now(), &self.backup_state(), &self.backup_step())?;
            write_safe(&data.join(STATE), |f| Ok(f.write_all(v.to_string().as_bytes())?))
        })()
        .map_err(explain);
        {
            let mut l = self.mac.backup.live.lock().unwrap();
            l.running = false;
            l.error = done.as_ref().err().map(|e| e.to_string());
            if done.is_ok() {
                l.changes = Some(changes);
            }
        }
        self.emit(json!({"t": "backup"}));
        done
    }

    /// Commandes des réglages. Aucun outil de Claude ne passe par ici.
    pub(crate) fn backup_rpc(self: &Arc<Self>, cmd: &str, a: &Value) -> Result<Value> {
        match cmd {
            "backup" => {}
            "backup_start" => {
                let dir = PathBuf::from(s(a, "dir")?);
                let data = self.data();
                if !dir.is_dir() {
                    bail!("Ce dossier est introuvable.");
                }
                if dir.canonicalize()?.starts_with(data.canonicalize()?) {
                    bail!("Choisis un dossier en dehors de celui de CreaNote.");
                }
                let code = self.backup_config().1.unwrap_or_else(new_code);
                let root = prepare(&dir, &Key::from_code(&code)?).map_err(explain)?;
                self.core.lock().unwrap().store.set_kv(CONFIG, &json!({"dir": root, "code": code}))?;
                self.backup_later();
            }
            "backup_now" => self.backup_now()?,
            // Le code reste : la même copie reprendra si la sauvegarde est réactivée.
            "backup_stop" => {
                let code = self.backup_config().1;
                self.core.lock().unwrap().store.set_kv(CONFIG, &json!({"dir": null, "code": code}))?;
                self.mac.backup.live.lock().unwrap().error = None;
            }
            "restore_list" => {
                let key = Key::from_code(s(a, "code")?)?;
                let mut l = vec![];
                for root in find(Path::new(s(a, "dir")?), &key) {
                    l.extend(complete(&root).into_iter().map(|t| json!({"root": root, "at": t})));
                }
                if l.is_empty() {
                    bail!("Aucune sauvegarde ne s'ouvre avec ce code dans ce dossier. Vérifie le code, et que c'est le bon disque.");
                }
                l.sort_by_key(|v| -v["at"].as_i64().unwrap_or(0));
                return Ok(json!({"list": l, "whole": self.untouched()?}));
            }
            "restore" => return self.restore(Path::new(s(a, "root")?), s(a, "code")?, a["at"].as_i64().unwrap_or(0), a["title"].as_str().unwrap_or("Sauvegarde")),
            _ => bail!("commande inconnue : {cmd}"),
        }
        let (dir, code) = self.backup_config();
        let (state, data) = (self.backup_state(), self.data());
        let l = self.mac.backup.live.lock().unwrap();
        Ok(json!({"dir": dir, "code": code, "running": l.running, "error": l.error,
            "here": dir.as_ref().is_some_and(|d| d.join("sauvegarde.json").exists()), "inside": dir.as_ref().is_some_and(|d| same_disk(d, &data)),
            // L'état d'un dossier abandonné ne dit rien du nouveau.
            "at": dir.as_ref().filter(|d| state["root"] == json!(d)).map(|_| &state["at"]), "missing": state["missing"]}))
    }
    fn backup_later(self: &Arc<Self>) {
        let app = self.clone();
        self.spawn(async move { drop(tokio::task::spawn_blocking(move || app.backup_now()).await) });
    }

    /// Rien encore sur ce Mac : ni carte, ni projet, ni compte.
    fn untouched(&self) -> Result<bool> {
        let c = self.core.lock().unwrap();
        let i = c.info(&c.home())?;
        Ok(["cards", "boards", "unsorted"].iter().all(|k| i[k].as_i64().unwrap_or(0) == 0) && c.projects()?.is_empty())
    }

    /// Sur un Mac neuf, remet tout en place au prochain lancement. Sinon, pose une copie sur
    /// l'accueil : rien de ce qui est ici n'est remplacé.
    fn restore(&self, root: &Path, code: &str, at: i64, title: &str) -> Result<Value> {
        let key = Key::from_code(code)?;
        if !owned_by(root, &key) {
            bail!("Ce dossier de sauvegarde n'est plus accessible.");
        }
        let _busy = self.mac.backup.busy.lock().unwrap();
        let data = self.data();
        let tmp = data.join("restauration-en-cours");
        let scrap = Scrap(tmp.clone());
        bring_base(root, &key, at, &tmp)?;
        if self.untouched()? {
            let all = {
                let st = Store::open(&tmp)?;
                // La sauvegarde continue au même endroit.
                st.set_kv(CONFIG, &json!({"dir": root, "code": code}))?;
                st.db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;")?;
                hashes(&st.db)?
            };
            let missing = bring_files(root, &key, &data, &all, &self.backup_step())?;
            fs::rename(&tmp, data.join("restauration"))?;
            return Ok(json!({"whole": true, "missing": missing}));
        }
        let (home, boards, files) = {
            let mut old = Core::open(&tmp, Arc::new(|_| ()), Arc::new(|_| ()))?;
            let home = old.home();
            let (boards, files) = old.collect(&home)?;
            (home, boards, files)
        };
        drop(scrap);
        let missing = bring_files(root, &key, &data, &files, &self.backup_step())?;
        let mut c = self.core.lock().unwrap();
        let mut v = c.place_copy(&home, boards, Some(title))?;
        c.update_book()?;
        v["missing"] = json!(missing);
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sink() -> crate::core::Sink {
        Arc::new(|_| ())
    }
    fn start(d: &Path) -> Arc<App> {
        App::start(d, d.join("t"), sink()).unwrap()
    }
    fn tree(d: &Path) -> Vec<PathBuf> {
        let mut out = vec![];
        for e in fs::read_dir(d).unwrap().flatten() {
            if e.path().is_dir() { out.extend(tree(&e.path())) } else { out.push(e.path()) }
        }
        out
    }

    #[test]
    fn sealed_files_resist_tampering() {
        let (k, other) = (Key::from_code(&new_code()).unwrap(), Key::from_code(&new_code()).unwrap());
        for size in [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK] {
            let plain: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();
            let mut out = vec![];
            seal(&k, "a", &plain[..], &mut out).unwrap();
            assert_eq!(out.len() as u64, sealed_size(size as u64));
            let read = |k: &Key, name: &str, d: &[u8]| { let mut v = vec![]; open(k, name, d, &mut v).map(|_| v) };
            assert_eq!(read(&k, "a", &out).unwrap(), plain);
            assert!(read(&other, "a", &out).is_err() && read(&k, "b", &out).is_err());
            assert!(read(&k, "a", &out[..out.len() - 1]).is_err());
            // Coupé juste entre deux morceaux.
            if size > CHUNK {
                assert!(read(&k, "a", &out[..36 + CHUNK + TAG as usize]).is_err());
            }
            let mut bad = out.clone();
            *bad.last_mut().unwrap() ^= 1;
            assert!(read(&k, "a", &bad).is_err());
        }
    }
    #[test]
    fn codes_forgive_how_they_are_typed() {
        let code = new_code();
        assert_eq!(code.len(), 29);
        let sloppy = format!(" {} ", code.to_lowercase().replace('-', " ").replace('0', "o").replace('1', "l"));
        assert_eq!(Key::from_code(&code).unwrap().0, Key::from_code(&sloppy).unwrap().0);
        assert!(Key::from_code("ABC").is_err() && Key::from_code(&code[1..]).is_err());
    }
    #[test]
    fn old_backups_thin_out() {
        let now = 400 * DAY;
        let all: Vec<i64> = (0..400 * 24).map(|h| h * HOUR).collect();
        let k = kept(&all, now);
        assert!(k.contains(all.last().unwrap()));
        assert!((25..32).contains(&k.len()), "{}", k.len());
        assert!(k.iter().all(|t| now - t <= 365 * DAY));
        // Un ancien disque rebranché garde ses dernières copies.
        assert_eq!(kept(&[1, 2, 3, 4], now), HashSet::from([2, 3, 4]));
        assert!(due(now, now - HOUR, 0, true) && !due(now, now - HOUR + 1, 0, true) && !due(now, 0, 0, false) && !due(now, 0, now - 1, true));
    }
    #[test]
    fn everything_comes_back_on_a_new_mac_or_as_a_copy() {
        let t = tempfile::tempdir().unwrap();
        let (a, b, disk) = (t.path().join("a"), t.path().join("b"), t.path().join("disque"));
        fs::create_dir(&disk).unwrap();
        let app = start(&a);
        let rpc = |app: &Arc<App>, c: &str, v: Value| app.rpc(c, v);
        let home = rpc(&app, "init", json!({})).unwrap()["home"].as_str().unwrap().to_string();
        let film = rpc(&app, "new_board", json!({"title": "Film"})).unwrap();
        let img = app.add_file(b"une image confidentielle", "a.png").unwrap()["file"].clone();
        rpc(&app, "apply", json!({"groups": [{"b": home, "ops": [{"o":"new","id":"c","v":{"type":"board","ref":film,"x":0,"y":0}}]},
            {"b": film, "ops": [{"o":"new","id":"i","v":{"type":"file","file":img,"name":"a.png"}}]}]})).unwrap();
        assert!(rpc(&app, "backup_start", json!({"dir": a})).is_err());
        rpc(&app, "backup_start", json!({"dir": disk})).unwrap();
        while rpc(&app, "backup", json!({})).unwrap()["at"].is_null() {
            std::thread::sleep(Duration::from_millis(20));
        }
        let st = rpc(&app, "backup_now", json!({})).unwrap();
        assert_eq!((&st["error"], &st["here"], &st["missing"]), (&Value::Null, &json!(true), &json!(0)));
        let (root, code) = (PathBuf::from(st["dir"].as_str().unwrap()), st["code"].clone());
        // Rien n'a changé entre les deux : une seule copie, et rien de lisible sur le disque.
        assert_eq!(complete(&root).len(), 1);
        for f in tree(&disk) {
            let d = fs::read(&f).unwrap();
            assert!(!d.windows(13).any(|w| w == b"confidentiell") && !d.windows(4).any(|w| w == b"Film") && !d.windows(15).any(|w| w == b"SQLite format 3"), "{f:?}");
            assert!(!String::from_utf8_lossy(&d).contains(code.as_str().unwrap()));
        }
        assert!(!a.join("sauvegarde-en-cours.db").exists());

        // Un tableau effacé revient en copie, sans rien remplacer.
        rpc(&app, "apply", json!({"groups": [{"b": film, "ops": [{"o":"del","id":"i"}]}]})).unwrap();
        fs::remove_file(source(&a, img.as_str().unwrap())).unwrap();
        assert!(rpc(&app, "restore_list", json!({"dir": disk, "code": new_code()})).is_err());
        let l = rpc(&app, "restore_list", json!({"dir": disk, "code": code})).unwrap();
        assert_eq!(l["whole"], false);
        let pick = |l: &Value| json!({"root": l["list"][0]["root"], "at": l["list"][0]["at"], "code": code, "title": "Sauvegarde du jour"});
        let r = rpc(&app, "restore", pick(&l)).unwrap();
        assert_eq!((&r["title"], &r["missing"]), (&json!("Sauvegarde du jour"), &json!(0)));
        let copy = rpc(&app, "open", json!({"id": r["id"]})).unwrap();
        let again = copy["items"]["c"]["ref"].clone();
        assert_ne!(again, film);
        assert_eq!(rpc(&app, "open", json!({"id": again})).unwrap()["items"]["i"]["file"], img);
        assert!(source(&a, img.as_str().unwrap()).exists());
        assert!(!a.join("restauration-en-cours").exists());
        assert!(rpc(&app, "open", json!({"id": film})).unwrap()["items"].as_object().unwrap().is_empty());

        // Mac neuf : tout reprend sa place au lancement suivant, mêmes identifiants, même dossier de sauvegarde.
        let fresh = start(&b);
        let l = rpc(&fresh, "restore_list", json!({"dir": root, "code": code})).unwrap();
        assert_eq!(l["whole"], true);
        assert_eq!(rpc(&fresh, "restore", pick(&l)).unwrap(), json!({"whole": true, "missing": 0}));
        fresh.stop();
        drop(fresh);
        let fresh = start(&b);
        assert_eq!(rpc(&fresh, "init", json!({})).unwrap()["home"], json!(home));
        assert_eq!(rpc(&fresh, "open", json!({"id": film})).unwrap()["items"]["i"]["file"], img);
        assert!(source(&b, img.as_str().unwrap()).exists() && !b.join("restauration").exists());
        assert_eq!(rpc(&fresh, "backup", json!({})).unwrap()["dir"], json!(root));

        // Disque débranché : rien n'est recréé à sa place.
        fs::rename(&disk, t.path().join("ailleurs")).unwrap();
        assert!(rpc(&app, "backup_now", json!({})).is_err() && !disk.exists());
        assert_eq!(rpc(&app, "backup", json!({})).unwrap()["here"], false);
    }
    #[test]
    fn a_damaged_backup_is_refused_and_pruning_keeps_what_serves() {
        let t = tempfile::tempdir().unwrap();
        let (a, disk) = (t.path().join("a"), t.path().join("disque"));
        fs::create_dir(&disk).unwrap();
        let app = start(&a);
        let key = Key::from_code(&new_code()).unwrap();
        let root = prepare(&disk, &key).unwrap();
        assert_eq!(prepare(&disk, &key).unwrap(), root);
        assert_ne!(prepare(&disk, &Key::from_code(&new_code()).unwrap()).unwrap(), root);
        let home = app.core.lock().unwrap().home();
        let mut last = Value::Null;
        for n in 1..=5 {
            app.core.lock().unwrap().apply(&json!([{"b": home, "ops": [{"o":"new","id":format!("n{n}"),"v":{"type":"note","x":n}}]}])).unwrap();
            last = backup(&a, &root, &key, n, &last, &|_, _| ()).unwrap();
        }
        // Vieilles de cinquante ans : seules les trois dernières restent au ménage suivant.
        prune(&root, now()).unwrap();
        assert_eq!(complete(&root), [3, 4, 5]);
        let p = base_path(&root, 5);
        let mut d = fs::read(&p).unwrap();
        let mid = d.len() / 2;
        d[mid] ^= 1;
        fs::write(&p, d).unwrap();
        assert!(bring_base(&root, &key, 5, &t.path().join("x")).is_err());
        bring_base(&root, &key, 4, &t.path().join("y")).unwrap();
    }
}
