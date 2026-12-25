//! Accès au web, uniquement à la demande explicite de la personne.
use anyhow::{Result, bail};
use serde_json::{Value, json};

const MAX_HTML: usize = 1_500_000;
const MAX_IMAGE: usize = 15_000_000;

async fn get(url: &str, max: usize) -> Result<(String, String, Vec<u8>)> {
    get_with(&crate::net::http(), url, max).await
}
async fn get_with(http: &reqwest::Client, url: &str, max: usize) -> Result<(String, String, Vec<u8>)> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        bail!("adresse non prise en charge");
    }
    let mut res = http.get(url).send().await?.error_for_status()?;
    let mime = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let end = res.url().to_string();
    let mut out = vec![];
    while let Some(c) = res.chunk().await? {
        out.extend_from_slice(&c);
        if out.len() > max {
            if mime.starts_with("text/html") {
                break;
            }
            bail!("fichier trop volumineux");
        }
    }
    Ok((end, mime, out))
}

pub async fn image(url: &str) -> Result<Vec<u8>> {
    let (_, mime, data) = get(url, MAX_IMAGE).await?;
    if !mime.starts_with("image/") {
        bail!("ce n'est pas une image");
    }
    Ok(data)
}

/// Titre, description et image d'une page.
pub async fn preview(url: &str) -> Result<(Value, Option<Vec<u8>>)> {
    let (end, mime, data) = get(url, MAX_HTML).await?;
    if mime.starts_with("image/") {
        return Ok((json!({"image": true}), Some(data)));
    }
    let (v, img) = about(&String::from_utf8_lossy(&data), &end);
    let img = match img {
        Some(u) => image(u.as_str()).await.ok(),
        None => None,
    };
    Ok((v, img))
}
/// Ce qu'une page dit d'elle-même, et l'adresse de son image.
fn about(html: &str, end: &str) -> (Value, Option<reqwest::Url>) {
    let pick = |names: &[&str]| names.iter().find_map(|n| meta(html, n));
    let title = pick(&["og:title", "twitter:title"]).or_else(|| between(html, "<title", "</title>"));
    let desc = pick(&["og:description", "description", "twitter:description"]);
    let site = pick(&["og:site_name"]);
    let img = pick(&["og:image", "twitter:image"]).and_then(|i| reqwest::Url::parse(end).ok()?.join(&i).ok());
    (json!({"title": title, "desc": desc, "site": site}), img)
}

// --- Adresses données par Claude ------------------------------------------------
// Elles peuvent venir d'un texte écrit par quelqu'un d'autre : seul le web public est joignable,
// jamais un appareil de la maison ou du bureau, même après une redirection.

const MAX_FILE: usize = 60_000_000;

fn public(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(a) => {
            let o = a.octets();
            !(a.is_private() || a.is_loopback() || a.is_link_local() || a.is_unspecified() || a.is_broadcast() || a.is_multicast() || o[0] == 0 || (o[0] == 100 && o[1] & 0xc0 == 64))
        }
        std::net::IpAddr::V6(a) => match a.to_ipv4_mapped() {
            Some(a) => public(a.into()),
            None => !(a.is_loopback() || a.is_unspecified() || a.is_multicast() || a.segments()[0] & 0xfe00 == 0xfc00 || a.segments()[0] & 0xffc0 == 0xfe80),
        },
    }
}
/// Les essais servent leurs pages depuis cette machine.
fn trial() -> bool {
    cfg!(any(test, feature = "dev-server")) && std::env::var_os("CREANOTE_WEB_LOCAL").is_some()
}
/// Toutes les adresses de ce nom sont publiques. Vérifié au moment de s'y connecter.
struct Public;
impl reqwest::dns::Resolve for Public {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let found: Vec<std::net::SocketAddr> = tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            if !trial() && found.iter().any(|a| !public(a.ip())) {
                return Err("réseau privé".into());
            }
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}
/// Une adresse écrite en chiffres ne passe pas par la recherche de nom.
fn allowed(u: &reqwest::Url) -> bool {
    let ip = u.host_str().and_then(|h| h.trim_matches(['[', ']']).parse::<std::net::IpAddr>().ok());
    matches!(u.scheme(), "http" | "https") && (trial() || ip.is_none_or(public))
}
fn outside() -> Result<reqwest::Client> {
    let follow = reqwest::redirect::Policy::custom(|a| if a.previous().len() < 8 && allowed(a.url()) { a.follow() } else { a.error("adresse refusée") });
    let b = reqwest::Client::builder().user_agent("Mozilla/5.0 (Macintosh) CreaNote").timeout(std::time::Duration::from_secs(60));
    Ok(b.redirect(follow).dns_resolver(std::sync::Arc::new(Public)).build()?)
}
async fn get_outside(url: &str, max: usize) -> Result<(reqwest::Url, String, Vec<u8>)> {
    if !reqwest::Url::parse(url).is_ok_and(|u| allowed(&u)) {
        bail!("Adresse refusée : {url}");
    }
    let (end, mime, data) = get_with(&outside()?, url, max).await?;
    Ok((reqwest::Url::parse(&end)?, mime, data))
}
/// Le fichier de cette adresse et son nom. Si c'est une page, son image principale.
pub async fn outside_file(url: &str) -> Result<(Vec<u8>, String)> {
    let (mut end, mut mime, mut data) = get_outside(url, MAX_FILE).await?;
    if mime.starts_with("text/html") {
        let img = about(&String::from_utf8_lossy(&data), end.as_str()).1.ok_or_else(|| anyhow::anyhow!("Cette page n'annonce pas d'image. Donne l'adresse de l'image elle-même."))?;
        (end, mime, data) = get_outside(img.as_str(), MAX_FILE).await?;
        if mime.starts_with("text/html") {
            bail!("ce n'est pas une image");
        }
    }
    let last = end.path_segments().and_then(|mut l| l.next_back()).unwrap_or_default();
    let mut name = crate::claude::decode(last);
    if !name.contains('.') {
        let kind = mime.split(';').next().unwrap_or_default().trim();
        let ext = if kind == "image/svg+xml" { Some("svg") } else { mime_guess::get_mime_extensions_str(kind).and_then(|l| l.first().copied()) };
        name = format!("{}.{}", if name.is_empty() { "image" } else { &name }, ext.unwrap_or("bin"));
    }
    Ok((data, name))
}
pub async fn outside_preview(url: &str) -> Result<(Value, Option<Vec<u8>>)> {
    let (end, mime, data) = get_outside(url, MAX_HTML).await?;
    if !mime.starts_with("text/html") {
        return Ok((json!({}), mime.starts_with("image/").then_some(data)));
    }
    let (v, img) = about(&String::from_utf8_lossy(&data), end.as_str());
    let img = match img {
        Some(u) => get_outside(u.as_str(), MAX_IMAGE).await.ok().map(|r| r.2),
        None => None,
    };
    Ok((v, img))
}

/// Coordonnées d'une adresse, par le service public d'OpenStreetMap.
pub async fn geocode(q: &str) -> Result<Value> {
    let mut url = reqwest::Url::parse("https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=fr")?;
    url.query_pairs_mut().append_pair("q", q);
    let (_, _, data) = get(url.as_str(), 200_000).await?;
    let v: Value = serde_json::from_slice(&data)?;
    let num = |k: &str| v[0][k].as_str().and_then(|x| x.parse::<f64>().ok());
    match (num("lat"), num("lon")) {
        (Some(lat), Some(lon)) => Ok(json!({"lat": lat, "lon": lon, "place": v[0]["display_name"]})),
        _ => bail!("Lieu introuvable. Essaie une adresse plus précise."),
    }
}

fn between(html: &str, open: &str, close: &str) -> Option<String> {
    let at = find(html, open, 0)?;
    let start = html[at..].find('>')? + at + 1;
    let end = find(html, close, start)?;
    clean(&html[start..end])
}
/// Recherche insensible à la casse (ASCII) ; l'index rendu est valable dans `html`.
fn find(html: &str, needle: &str, from: usize) -> Option<usize> {
    let (h, n) = (html.as_bytes(), needle.as_bytes());
    (from..h.len().saturating_sub(n.len() - 1)).find(|&i| h[i..i + n.len()].eq_ignore_ascii_case(n))
}

fn meta(html: &str, name: &str) -> Option<String> {
    let mut at = 0;
    while let Some(i) = find(html, "<meta", at) {
        let end = html[i..].find('>')? + i;
        let tag = &html[i..end];
        at = end;
        let key = attr(tag, "property").or_else(|| attr(tag, "name"));
        if key.is_some_and(|k| k.eq_ignore_ascii_case(name)) {
            return attr(tag, "content").and_then(|c| clean(&c));
        }
    }
    None
}
fn attr(tag: &str, name: &str) -> Option<String> {
    let mut at = 0;
    while let Some(i) = find(tag, name, at) {
        at = i + name.len();
        let rest = tag[at..].trim_start();
        let before = tag[..i].chars().last().is_some_and(|c| c.is_whitespace());
        if let (true, Some(v)) = (before, rest.strip_prefix('=')) {
            let v = v.trim_start();
            let q = v.chars().next()?;
            return Some(match q {
                '"' | '\'' => v[1..].split(q).next()?.to_string(),
                _ => v.split(|c: char| c.is_whitespace() || c == '/').next()?.to_string(),
            });
        }
    }
    None
}
fn clean(t: &str) -> Option<String> {
    let mut t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    for (a, b) in [("&quot;", "\""), ("&#39;", "'"), ("&#x27;", "'"), ("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " "), ("&eacute;", "é"), ("&egrave;", "è"), ("&agrave;", "à"), ("&amp;", "&")] {
        t = t.replace(a, b);
    }
    let t: String = t.chars().take(400).collect();
    (!t.is_empty()).then_some(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn claude_stays_on_the_public_web() {
        for bad in ["http://127.0.0.1/a", "http://192.168.1.1/", "http://10.0.0.8:8080/x", "http://169.254.169.254/", "http://[::1]/", "http://[::ffff:10.0.0.1]/", "http://[fd00::1]/", "http://2130706433/", "http://0/", "file:///etc/passwd"] {
            assert!(!allowed(&reqwest::Url::parse(bad).unwrap()), "{bad}");
        }
        assert!(allowed(&reqwest::Url::parse("https://93.184.215.14/a.png").unwrap()) && allowed(&reqwest::Url::parse("https://a.fr").unwrap()));
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        // Un nom ordinaire peut mener à un réseau privé.
        assert!(rt.block_on(outside_file("http://localhost:1/a.png")).is_err());
    }
    #[test]
    fn reads_meta() {
        let h = "<html><TITLE lang=fr>É &amp; co</TITLE><meta content='Une image' property=\"og:description\"><meta name=x content=y>";
        assert_eq!(between(h, "<title", "</title>").unwrap(), "É & co");
        assert_eq!(meta(h, "og:description").unwrap(), "Une image");
        assert_eq!(meta(h, "x").unwrap(), "y");
        assert!(meta(h, "og:title").is_none());
    }
}
