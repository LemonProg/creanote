//! Accès au web, uniquement à la demande explicite de la personne.
use anyhow::{Result, bail};
use serde_json::{Value, json};

const MAX_HTML: usize = 1_500_000;
const MAX_IMAGE: usize = 15_000_000;

async fn get(url: &str, max: usize) -> Result<(String, String, Vec<u8>)> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        bail!("adresse non prise en charge");
    }
    let mut res = crate::net::http().get(url).send().await?.error_for_status()?;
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
    let html = String::from_utf8_lossy(&data);
    let pick = |names: &[&str]| names.iter().find_map(|n| meta(&html, n));
    let title = pick(&["og:title", "twitter:title"]).or_else(|| between(&html, "<title", "</title>"));
    let desc = pick(&["og:description", "description", "twitter:description"]);
    let site = pick(&["og:site_name"]);
    let img = match pick(&["og:image", "twitter:image"]).and_then(|i| reqwest::Url::parse(&end).ok()?.join(&i).ok()) {
        Some(u) => image(u.as_str()).await.ok(),
        None => None,
    };
    Ok((json!({"title": title, "desc": desc, "site": site}), img))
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
    fn reads_meta() {
        let h = "<html><TITLE lang=fr>É &amp; co</TITLE><meta content='Une image' property=\"og:description\"><meta name=x content=y>";
        assert_eq!(between(h, "<title", "</title>").unwrap(), "É & co");
        assert_eq!(meta(h, "og:description").unwrap(), "Une image");
        assert_eq!(meta(h, "x").unwrap(), "y");
        assert!(meta(h, "og:title").is_none());
    }
}
