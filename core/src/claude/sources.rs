//! Ce que Claude fait entrer sur un tableau sans le recopier : une image du Mac ou du web, déjà posée
//! ailleurs, l'aperçu d'un lien, un lieu. Tout est chargé avant d'écrire, et le tableau reste libre pendant ce temps.
use super::*;
use crate::{media, web};
use futures_util::{StreamExt, stream};
use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
    time::Duration,
};

const MAX_FILE: u64 = 200 << 20;
/// Pour une source : un site lent ne doit pas bloquer toute la demande.
const WAIT: Duration = Duration::from_secs(25);

/// Tout ce qu'une demande va chercher, prêt à poser.
#[derive(Default)]
pub(super) struct Sources {
    files: HashMap<String, Result<Value, String>>,
    links: HashMap<String, Value>,
    places: HashMap<String, Result<Value, String>>,
    /// Étiquettes par nom en minuscules : `{id, name, color}`.
    pub labels: HashMap<String, Value>,
    label_names: Vec<String>,
    pub groups: HashMap<String, String>,
    /// Personnes du projet : identifiant et `{name, color}`.
    pub people: Vec<(String, Value)>,
    pub me: String,
}

impl Sources {
    /// Une carte image ou fichier, sans position. `image` : rien d'autre qu'une image ne convient.
    pub fn file(&self, source: &str, image: bool) -> Result<Value> {
        let v = match self.files.get(source.trim()) {
            Some(Ok(v)) => v,
            Some(Err(e)) => bail!("{e}"),
            None => bail!("Source inconnue : {source}"),
        };
        if !image || v["type"] == "image" {
            let mut v = v.clone();
            v.as_object_mut().unwrap().remove("cover");
            return Ok(v);
        }
        if v["cover"].is_object() {
            return Ok(v["cover"].clone());
        }
        bail!("Ce n'est pas une image que CreaNote sait afficher.")
    }
    pub fn link(&self, url: &str) -> Option<&Value> {
        self.links.get(url.trim())
    }
    pub fn place(&self, q: &str) -> Result<&Value> {
        match self.places.get(q.trim()) {
            Some(Ok(v)) => Ok(v),
            Some(Err(e)) => bail!("{e}"),
            None => bail!("Lieu introuvable. Essaie une adresse plus précise."),
        }
    }
}

/// Ce qu'une demande cite, à tous ses niveaux.
#[derive(Default)]
struct Wanted {
    files: HashSet<String>,
    links: HashSet<String>,
    places: HashSet<String>,
    labels: Vec<String>,
    groups: HashSet<String>,
}
fn look(v: &Value, w: &mut Wanted) {
    match v {
        Value::Array(l) => l.iter().for_each(|x| look(x, w)),
        Value::Object(o) => {
            let put = |set: &mut HashSet<String>, k: &str| {
                if let Some(t) = v[k].as_str().map(str::trim).filter(|t| !t.is_empty()) {
                    set.insert(t.into());
                }
            };
            for k in ["source", "image", "vignette"] {
                put(&mut w.files, k);
            }
            put(&mut w.places, "lieu");
            put(&mut w.groups, "groupe");
            if v["apercu"] != false {
                put(&mut w.links, "url");
            }
            w.labels.extend(list(&v["etiquettes"]).iter().filter_map(Value::as_str).map(title).filter(|t| !t.is_empty()));
            for (k, x) in o {
                // Un texte ou un dessin ne cite rien : inutile d'y entrer.
                if x.is_array() || x.is_object() {
                    let _ = k;
                    look(x, w);
                }
            }
        }
        _ => {}
    }
}

/// `~/Images/a.png`, `/Users/moi/a.png` ou `file:///Users/moi/a%20b.png`.
fn local(source: &str) -> Option<PathBuf> {
    if let Some(p) = source.strip_prefix("file://") {
        return Some(PathBuf::from(decode(p.strip_prefix("localhost").unwrap_or(p))));
    }
    if let Some(p) = source.strip_prefix("~/") {
        return Some(PathBuf::from(std::env::var_os("HOME")?).join(p));
    }
    source.starts_with('/').then(|| PathBuf::from(source))
}
pub(crate) fn decode(t: &str) -> String {
    let b = t.as_bytes();
    let (mut out, mut i) = (vec![], 0);
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok());
        out.push(hex.unwrap_or(b[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}
/// Un dossier que la personne voit dans le Finder. Les réglages, clés et données d'applications n'en sont pas.
fn visible(p: &Path) -> bool {
    let home = std::env::var_os("HOME").map(PathBuf::from).and_then(|h| h.canonicalize().ok()).filter(|h| h.parent().is_some());
    let inside = home.as_ref().and_then(|h| p.strip_prefix(h).ok());
    let shared = ["/Volumes", "/Users/Shared", "/tmp", "/private/tmp"].iter().any(|d| p.starts_with(d));
    let Some(rest) = inside.or(shared.then_some(p)) else { return false };
    let mut parts = rest.components().filter_map(|c| if let Component::Normal(n) = c { n.to_str() } else { None });
    let cloud = ["Library/Mobile Documents", "Library/CloudStorage"].iter().any(|d| rest.starts_with(d));
    (cloud || inside.is_none() || !rest.starts_with("Library")) && parts.all(|n| !n.starts_with('.'))
}
fn read(p: &Path) -> Result<(Vec<u8>, String)> {
    let explain = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::PermissionDenied => {
            anyhow!("macOS refuse à CreaNote l'accès à ce dossier. Autorise-le dans Réglages Système, Confidentialité et sécurité, Fichiers et dossiers.")
        }
        _ => anyhow!("Fichier introuvable sur ce Mac."),
    };
    let p = p.canonicalize().map_err(explain)?;
    let meta = std::fs::metadata(&p).map_err(explain)?;
    if !meta.is_file() {
        bail!("Ce n'est pas un fichier.");
    }
    if meta.len() > MAX_FILE {
        bail!("fichier trop volumineux");
    }
    let hidden = !visible(&p);
    let data = std::fs::read(&p).map_err(explain)?;
    // Une image collée dans Claude Code est rangée dans un dossier caché. Rien d'autre n'a à en sortir.
    if hidden && image::guess_format(&data).is_err() {
        bail!("Ce fichier est dans un dossier réservé au système ou aux applications : CreaNote n'en prend que les images.");
    }
    Ok((data, p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()))
}

impl App {
    /// Va chercher tout ce que la demande cite. Un échec est gardé : la carte concernée manquera, pas les autres.
    pub(super) fn gather(&self, a: &Value) -> Result<Sources> {
        let mut w = Wanted::default();
        look(a, &mut w);
        if w.files.len() + w.links.len() + w.places.len() > 200 {
            bail!("Au plus 200 images, liens et lieux par appel.");
        }
        let mut out = Sources { label_names: w.labels, ..Default::default() };
        out.groups = w.groups.into_iter().map(|g| (g, new_id())).collect();
        for n in &out.label_names {
            if n.chars().count() > 60 {
                bail!("Une étiquette a au plus 60 caractères.");
            }
        }
        let late = || "Le site ne répond pas.".to_string();
        self.wait(async {
            let files = stream::iter(w.files).map(|k| async move {
                let r = tokio::time::timeout(WAIT, self.bring(&k)).await;
                (k, r.map_or_else(|_| Err(late()), |r| r.map_err(|e| reason(&e))))
            });
            out.files = files.buffer_unordered(6).collect().await;
            let links = stream::iter(w.links).map(|k| async move {
                let v = tokio::time::timeout(WAIT, web::outside_preview(&k)).await.ok()?.ok()?;
                let (mut v, img) = v;
                if let Some(f) = img.and_then(|d| picture(self, &d, "").ok()) {
                    v["prev"] = f["file"].clone();
                }
                Some((k, v))
            });
            out.links = links.buffer_unordered(6).filter_map(|x| async { x }).collect().await;
            // Le service public de cartes demande une question à la fois.
            for k in w.places {
                let r = tokio::time::timeout(WAIT, web::geocode(&k)).await;
                out.places.insert(k, r.map_or_else(|_| Err(late()), |r| r.map_err(|e| reason(&e))));
            }
        });
        Ok(out)
    }

    async fn bring(&self, source: &str) -> Result<Value> {
        if let Some(r) = source.strip_prefix("carte:") {
            let (b, i) = r.split_once('/').ok_or_else(|| anyhow!("Une carte se cite ainsi : carte:<tableau>/<carte>."))?;
            let c = self.core.lock().unwrap();
            c.claude_may(b, READ)?;
            let v = c.glance(b)?.1.remove(i).ok_or_else(|| anyhow!("Carte introuvable."))?;
            let keep: Map<String, Value> = v.as_object().into_iter().flatten().filter(|(k, _)| ["type", "file", "name", "mime", "size", "nw", "nh", "prev", "rot", "crop"].contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
            if !matches!(s(&v, "type"), "image" | "file") {
                bail!("Cette carte n'a pas d'image.");
            }
            return Ok(Value::Object(keep));
        }
        if let Some(p) = local(source) {
            // Lire une clé USB endormie peut prendre du temps : pas sur le fil des connexions.
            let (data, name) = tokio::task::spawn_blocking(move || read(&p)).await??;
            return file(self, &data, &name);
        }
        if !source.starts_with("http://") && !source.starts_with("https://") {
            bail!("Donne une adresse https://, un chemin complet sur ce Mac, ou carte:<tableau>/<carte>.");
        }
        let (data, name) = web::outside_file(source).await?;
        file(self, &data, &name)
    }
}

/// La dernière raison donnée suffit : les autres citent l'adresse entière.
fn reason(e: &anyhow::Error) -> String {
    match e.downcast_ref::<reqwest::Error>() {
        Some(r) => match r.status() {
            Some(c) => format!("Le site a refusé ({}).", c.as_u16()),
            None if r.is_redirect() => "Adresse refusée : elle mène à un réseau privé.".into(),
            None => "Le site ne répond pas.".into(),
        },
        None => e.to_string(),
    }
}

fn picture(app: &App, data: &[u8], name: &str) -> Result<Value> {
    let kind = image::guess_format(data)?;
    // Le vrai format d'abord : une image .jpg téléchargée est souvent en WebP.
    let stem = name.rsplit_once('.').map_or(name, |n| n.0).trim();
    let ext = kind.extensions_str().first().copied().unwrap_or("png");
    let f = app.add_file(data, &format!("{}.{ext}", if stem.is_empty() { "image" } else { stem }))?;
    let w = f["w"].as_i64().ok_or_else(|| anyhow!("Image illisible."))?;
    Ok(json!({"type": "image", "file": f["file"], "name": f["name"], "mime": f["mime"], "size": f["size"], "nw": w, "nh": f["h"], "w": w.clamp(80, 320)}))
}

fn file(app: &App, data: &[u8], name: &str) -> Result<Value> {
    let name = crate::export::safe_name(name);
    if let Ok(v) = picture(app, data, &name) {
        return Ok(v);
    }
    if name.to_lowercase().ends_with(".svg")
        && let Ok(d) = std::str::from_utf8(data).map_err(Into::into).and_then(dessin::clean)
    {
        let f = app.add_file(&d.svg, &name)?;
        return Ok(json!({"type": "image", "file": f["file"], "name": name, "mime": "image/svg+xml", "size": f["size"], "nw": d.w, "nh": d.h, "w": 320}));
    }
    let f = app.add_file(data, &name)?;
    let mut v = json!({"type": "file", "file": f["file"], "name": name, "mime": f["mime"], "size": f["size"]});
    // Photo d'iPhone, PDF, document : macOS en dessine la première page.
    if let Some(c) = media::cover(data, &name).and_then(|d| picture(app, &d, &name).ok()) {
        v["prev"] = c["file"].clone();
        v["cover"] = c;
    }
    Ok(v)
}

impl Core {
    /// Retrouve ou crée les étiquettes citées, et les personnes du projet.
    pub(super) fn claude_ready(&mut self, src: &mut Sources, board: Option<&str>) -> Result<()> {
        src.me = self.me.clone();
        src.people = match board {
            Some(b) => self.claude_people(b)?,
            None => vec![(self.me.clone(), self.store.kv("me").unwrap_or_default())],
        };
        let known = |c: &Core| -> Result<HashMap<String, Value>> { Ok(list(&c.store.labels()?).iter().map(|l| (s(l, "name").to_lowercase(), l.clone())).collect()) };
        let mut have = known(self)?;
        let names = std::mem::take(&mut src.label_names);
        for n in names {
            if have.contains_key(&n.to_lowercase()) {
                continue;
            }
            self.save_label(&new_id(), Some(&n), COLORS[(have.len() * 3) % 10])?;
            self.update_book()?;
            have = known(self)?;
            (self.sink)(json!({"t": "labels", "labels": self.store.labels()?}));
        }
        src.labels = have;
        Ok(())
    }

    /// Personnes du projet, sans ouvrir de tableau.
    pub(super) fn claude_people(&self, board: &str) -> Result<Vec<(String, Value)>> {
        let mut out = vec![(self.me.clone(), self.store.kv("me").unwrap_or_default())];
        if let Some(p) = self.shared_of(board)?.map(|p| self.project(&p)).transpose()?.flatten()
            && let Ok((meta, _)) = self.glance(&p.root)
        {
            for (k, v) in meta.as_object().into_iter().flatten() {
                if let Some(id) = k.strip_prefix("m:")
                    && id != self.me && v["out"] != true
                {
                    out.push((id.into(), v.clone()));
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_images_leave_hidden_folders() {
        let app_dir = tempfile::tempdir().unwrap();
        let app = App::start(app_dir.path(), app_dir.path().into(), Arc::new(|_| {})).unwrap();
        let dir = tempfile::Builder::new().prefix("visible").tempdir().unwrap();
        let hidden = dir.path().join(".cache");
        std::fs::create_dir(&hidden).unwrap();
        let mut png = std::io::Cursor::new(vec![]);
        image::RgbImage::new(40, 30).write_to(&mut png, image::ImageFormat::Png).unwrap();
        for d in [dir.path(), &hidden] {
            // Le nom ment sur le format : c'est le contenu qui décide.
            std::fs::write(d.join("a b.jpg"), png.get_ref()).unwrap();
            std::fs::write(d.join("cle.txt"), "secret").unwrap();
        }
        let get = |p: PathBuf| app.wait(app.bring(p.to_str().unwrap()));
        let v = get(dir.path().join("a b.jpg")).unwrap();
        assert_eq!((&v["type"], &v["mime"], &v["name"], &v["nw"]), (&json!("image"), &json!("image/png"), &json!("a b.png"), &json!(40)));
        assert_eq!(get(dir.path().join("cle.txt")).unwrap()["type"], "file");
        assert_eq!(get(hidden.join("a b.jpg")).unwrap()["type"], "image");
        assert!(get(hidden.join("cle.txt")).is_err() && get("/etc/passwd".into()).is_err() && get(dir.path().into()).is_err());
        // Un raccourci visible ne donne pas accès à ce qu'il cache.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(hidden.join("cle.txt"), dir.path().join("lien.txt")).unwrap();
            assert!(get(dir.path().join("lien.txt")).is_err());
        }
        let url = format!("file://{}", dir.path().join("a%20b.jpg").display());
        assert_eq!(app.wait(app.bring(&url)).unwrap()["type"], "image");
        for bad in ["a.png", "ftp://a.fr/x.png", "carte:x", "carte:x/y", "data:image/png;base64,AA"] {
            assert!(app.wait(app.bring(bad)).is_err(), "{bad}");
        }
        app.stop();
    }
}
