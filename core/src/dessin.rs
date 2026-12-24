//! Dessins SVG proposés par Claude : seules des formes inertes passent, tout le reste est refusé.
use anyhow::{Result, anyhow, bail};
use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};

const TAGS: &str = " svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask pattern use symbol title desc filter feGaussianBlur feOffset feMerge feMergeNode ";
const MAX: usize = 400_000;

pub struct Drawing {
    pub svg: Vec<u8>,
    pub w: f64,
    pub h: f64,
}

/// Recopie le SVG élément par élément. Ni script, ni image, ni adresse extérieure.
pub fn clean(src: &str) -> Result<Drawing> {
    if src.len() > MAX {
        bail!("Dessin trop lourd : {MAX} caractères au plus.");
    }
    let mut reader = Reader::from_str(src.trim());
    let (mut out, mut open, mut size) = (String::with_capacity(src.len() + 80), 0usize, None);
    loop {
        match reader.read_event().map_err(|e| anyhow!("SVG mal formé : {e}"))? {
            Event::Start(e) => {
                tag(&e, open, false, &mut size, &mut out)?;
                open += 1;
            }
            Event::Empty(e) => tag(&e, open, true, &mut size, &mut out)?,
            Event::End(e) => {
                open = open.checked_sub(1).ok_or_else(|| anyhow!("SVG mal formé"))?;
                out += &format!("</{}>", e.name().as_ref());
            }
            Event::Text(t) => out += &t,
            Event::GeneralRef(r) => {
                let name = &*r;
                if !name.starts_with('#') && !["amp", "lt", "gt", "quot", "apos"].contains(&name) {
                    bail!("Entité refusée dans le SVG : &{name};");
                }
                out += &format!("&{name};");
            }
            Event::Comment(_) | Event::Decl(_) => {}
            Event::Eof => break,
            _ => bail!("Le SVG ne doit contenir que des formes : ni DOCTYPE, ni CDATA, ni instruction."),
        }
    }
    let (w, h) = size.ok_or_else(|| anyhow!("Le dessin doit commencer par <svg viewBox=\"0 0 largeur hauteur\">."))?;
    if open != 0 {
        bail!("SVG mal formé : une balise n'est pas fermée.");
    }
    Ok(Drawing { svg: out.into_bytes(), w, h })
}

fn tag(e: &BytesStart, depth: usize, empty: bool, size: &mut Option<(f64, f64)>, out: &mut String) -> Result<()> {
    let name = e.name().0.to_string();
    if !TAGS.contains(&format!(" {name} ")) {
        bail!("Élément SVG refusé : <{name}>. Utilise seulement des formes, du texte, des dégradés et des groupes.");
    }
    if (depth == 0) != (name == "svg") || (name == "svg" && size.is_some()) || depth > 60 {
        bail!("Le dessin doit tenir dans une seule balise <svg>.");
    }
    let mut attrs = vec![];
    for a in e.attributes() {
        let a = a.map_err(|e| anyhow!("Attribut SVG mal formé : {e}"))?;
        let k = a.key.0.to_string();
        let v = quick_xml::escape::unescape(&a.value)?.into_owned();
        if k == "xmlns" || k.starts_with("xmlns:") {
            continue;
        }
        let low = v.to_ascii_lowercase();
        let k = if k == "xlink:href" { "href".to_string() } else { k };
        let outside = low.split("url(").skip(1).any(|r| !r.trim_start_matches([' ', '"', '\'']).starts_with('#'));
        if k.to_ascii_lowercase().starts_with("on") || (k.contains(':') && k != "xml:space") || (k == "href" && !v.starts_with('#')) || outside || (k == "style" && v.contains(['\\', '@'])) {
            bail!("Attribut SVG refusé : {k}. Rien ne doit pointer hors du dessin.");
        }
        attrs.push((k, v));
    }
    if depth == 0 {
        let get = |n: &str| attrs.iter().find(|a| a.0 == n).map(|a| a.1.clone());
        let px = |n: &str| get(n).and_then(|v| v.trim_end_matches("px").trim().parse::<f64>().ok());
        let view: Option<Vec<f64>> = get("viewBox").and_then(|v| v.split([' ', ',']).filter(|x| !x.is_empty()).map(|x| x.parse().ok()).collect());
        let (w, h) = match view.as_deref() {
            Some([_, _, w, h]) => (*w, *h),
            _ => px("width").zip(px("height")).ok_or_else(|| anyhow!("Il manque viewBox=\"0 0 largeur hauteur\" sur <svg>."))?,
        };
        if !(w.is_finite() && h.is_finite() && w >= 1.0 && h >= 1.0 && w <= 20000.0 && h <= 20000.0 && w / h < 50.0 && h / w < 50.0) {
            bail!("Dimensions du dessin hors limites.");
        }
        if view.is_none() {
            attrs.push(("viewBox".into(), format!("0 0 {w} {h}")));
        }
        // Une taille explicite est nécessaire à l'export en image. Au moins 1200 de large, pour rester net.
        let k = (1200.0 / w).max(1.0);
        attrs.retain(|a| a.0 != "width" && a.0 != "height");
        attrs.extend([("xmlns".into(), "http://www.w3.org/2000/svg".into()), ("width".into(), (w * k).round().to_string()), ("height".into(), (h * k).round().to_string())]);
        *size = Some((w, h));
    }
    *out += &format!("<{name}");
    for (k, v) in attrs {
        *out += &format!(" {k}=\"{}\"", quick_xml::escape::escape(&v));
    }
    *out += if empty { "/>" } else { ">" };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_shapes_pass() {
        let d = clean("<?xml version=\"1.0\"?><svg viewBox=\"0 0 160 90\" xmlns=\"x\"><!-- c --><defs><linearGradient id='a'><stop offset='0'/></linearGradient></defs><rect width='160' height='90' fill='url(#a)'/><text x='1'>L&apos;été &#233; <tspan>a &amp; b</tspan></text></svg>").unwrap();
        assert_eq!((d.w, d.h), (160.0, 90.0));
        let s = String::from_utf8(d.svg).unwrap();
        assert!(s.contains("xmlns=\"http://www.w3.org/2000/svg\"") && s.contains("width=\"1200\" height=\"675\"") && s.contains("L&apos;été &#233;") && !s.contains("<!--"), "{s}");
        clean("<svg width='100' height='50'/>").unwrap();
        for bad in [
            "<svg viewBox='0 0 9 9'><script>1</script></svg>",
            "<svg viewBox='0 0 9 9' onload='x()'/>",
            "<svg viewBox='0 0 9 9'><image href='https://a.fr/x.png'/></svg>",
            "<svg viewBox='0 0 9 9'><use href='https://a.fr/x.svg#a'/></svg>",
            "<svg viewBox='0 0 9 9'><use xlink:href='data:x'/></svg>",
            "<svg viewBox='0 0 9 9'><rect fill='url(https://a.fr)'/></svg>",
            "<svg viewBox='0 0 9 9'><rect style='fill:ur&#108;(//a.fr)'/></svg>",
            "<svg viewBox='0 0 9 9'><foreignObject/></svg>",
            "<!DOCTYPE svg [<!ENTITY a 'b'>]><svg viewBox='0 0 9 9'>&a;</svg>",
            "<svg viewBox='0 0 9 9'><g></svg>",
            "<svg viewBox='0 0 9 9'><g>",
            "<svg viewBox='0 0 9 9'/><svg viewBox='0 0 9 9'/>",
            "<svg/>",
            "",
            "bonjour",
        ] {
            assert!(clean(bad).is_err(), "{bad}");
        }
    }
}
