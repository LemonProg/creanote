//! Ce qu'on tire d'un fichier : couleurs d'une image, aperçu d'un PDF ou d'un document.
use anyhow::{Context, Result};
use serde_json::Value;
use std::{
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

/// Couleurs dominantes, bien distinctes, de la plus présente à la moins présente.
pub fn palette(path: &Path, rot: i64, crop: &Value, max: usize) -> Result<Vec<String>> {
    let r = image::ImageReader::open(path)?.with_guessed_format()?;
    let mut dec = r.into_decoder().context("Impossible de lire les couleurs de ce format d'image.")?;
    use image::ImageDecoder;
    let orient = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(dec)?.thumbnail(400, 400);
    img.apply_orientation(orient);
    img = match rot.rem_euclid(360) {
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    };
    if let (Some(x), Some(y), Some(w), Some(h)) = (crop["x"].as_f64(), crop["y"].as_f64(), crop["w"].as_f64(), crop["h"].as_f64()) {
        let (iw, ih) = (img.width() as f64, img.height() as f64);
        img = img.crop_imm((x * iw) as u32, (y * ih) as u32, ((w * iw) as u32).max(1), ((h * ih) as u32).max(1));
    }
    // Teintes voisines réunies par paquets, puis moyenne de chaque paquet.
    let mut bins = std::collections::HashMap::<[u8; 3], [f64; 4]>::new();
    for p in img.to_rgba8().pixels().filter(|p| p[3] > 128) {
        let b = bins.entry([p[0] >> 5, p[1] >> 5, p[2] >> 5]).or_default();
        for i in 0..3 {
            b[i] += p[i] as f64;
        }
        b[3] += 1.0;
    }
    // Le flou entre deux aplats n'est pas une couleur de l'image.
    let floor = bins.values().map(|b| b[3]).sum::<f64>() * 0.006;
    let mut all: Vec<([f64; 3], f64)> = bins
        .values()
        .filter(|b| b[3] >= floor)
        .map(|b| {
            let c = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
            let sat = c.iter().cloned().fold(0.0, f64::max) - c.iter().cloned().fold(255.0, f64::min);
            // Une petite touche vive compte plus qu'un gris de même surface.
            (c, b[3] * (1.0 + sat / 85.0))
        })
        .collect();
    all.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0[0].total_cmp(&b.0[0])));
    let far = |a: &[f64; 3], b: &[f64; 3]| (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f64>().sqrt();
    let mut out: Vec<[f64; 3]> = vec![];
    for (c, _) in all {
        if out.len() < max && out.iter().all(|o| far(o, &c) > 48.0) {
            out.push(c);
        }
    }
    Ok(out.iter().map(|c| format!("#{:02x}{:02x}{:02x}", c[0].round() as u8, c[1].round() as u8, c[2].round() as u8)).collect())
}

/// Formats dont macOS sait montrer la première page sans ouvrir d'application.
const PAGES: &str = " pdf doc docx xls xlsx ppt pptx pages numbers key rtf csv odt psd ai heic heif tif tiff eps epub ";
pub fn has_cover(name: &str) -> bool {
    let ext = name.rsplit_once('.').map(|e| e.1.to_ascii_lowercase()).unwrap_or_default();
    !ext.is_empty() && PAGES.split(' ').any(|p| p == ext)
}

/// Première page, dessinée par l'outil de macOS, sur ce Mac et sans réseau.
pub fn cover(data: &[u8], name: &str) -> Option<Vec<u8>> {
    if !cfg!(target_os = "macos") || !has_cover(name) {
        return None;
    }
    cover_with(Path::new("/usr/bin/qlmanage"), data, name, Duration::from_secs(12))
}
fn cover_with(tool: &Path, data: &[u8], name: &str, max: Duration) -> Option<Vec<u8>> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    let dir = std::env::temp_dir().join(format!("creanote-apercu-{}", crate::core::new_id()));
    std::fs::create_dir_all(&dir).ok()?;
    let run = || -> Option<Vec<u8>> {
        // Nom neutre : celui du fichier peut venir de quelqu'un d'autre.
        let src = dir.join(format!("page.{ext}"));
        std::fs::write(&src, data).ok()?;
        let mut kid = Command::new(tool)
            .args(["-t", "-s", "1000", "-o"])
            .arg(&dir)
            .arg(&src)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let end = Instant::now() + max;
        while kid.try_wait().ok()?.is_none() {
            if Instant::now() > end {
                let _ = kid.kill();
                let _ = kid.wait();
                return None;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let png = std::fs::read(dir.join(format!("page.{ext}.png"))).ok()?;
        image::load_from_memory(&png).ok().map(|_| png)
    };
    let out = run();
    let _ = std::fs::remove_dir_all(&dir);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn palette_finds_the_main_colors() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("i.png");
        let mut img = image::RgbImage::from_pixel(300, 200, image::Rgb([20, 40, 90]));
        for (x, _, px) in img.enumerate_pixels_mut() {
            if x > 200 {
                *px = image::Rgb([230, 170, 60]);
            }
        }
        img.save(&p).unwrap();
        assert_eq!(palette(&p, 0, &Value::Null, 6).unwrap(), ["#14285a", "#e6aa3c"]);
        let right = serde_json::json!({"x": 0.8, "y": 0, "w": 0.2, "h": 1});
        assert_eq!(palette(&p, 0, &right, 6).unwrap(), ["#e6aa3c"]);
        assert_eq!(palette(&p, 180, &right, 6).unwrap(), ["#14285a"]);
        std::fs::write(&p, "texte").unwrap();
        assert!(palette(&p, 0, &Value::Null, 6).is_err());
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_draws_the_first_page() {
        let pdf = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>endobj\ntrailer<</Root 1 0 R>>";
        assert!(cover(pdf, "essai.pdf").is_some());
    }
    #[cfg(unix)]
    #[test]
    fn a_cover_never_blocks() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let tool = |body: &str| {
            let p = dir.path().join("outil");
            std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p
        };
        let img = dir.path().join("i.png");
        image::RgbImage::new(4, 4).save(&img).unwrap();
        let ok = tool(&format!("cp {} \"$6.png\"", img.display()));
        assert!(cover_with(&ok, b"x", "Devis n°1.PDF", Duration::from_secs(5)).is_some());
        let t = Instant::now();
        assert!(cover_with(&tool("exec sleep 20"), b"x", "a.pdf", Duration::from_millis(200)).is_none());
        assert!(t.elapsed() < Duration::from_secs(5));
        assert!(cover_with(&tool("exit 1"), b"x", "a.pdf", Duration::from_secs(5)).is_none());
        assert!(has_cover("a.DOCX") && !has_cover("pdf") && !has_cover("a.exe"));
    }
}
