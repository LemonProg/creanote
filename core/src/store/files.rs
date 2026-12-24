//! Fichiers sur le Mac : un par empreinte, dans le dossier de données.
use super::Store;
use anyhow::Result;
use std::{
    fs,
    path::{Path, PathBuf},
};

impl Store {
    pub fn file_path(&self, hash: &str) -> Option<PathBuf> {
        let ok = hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit());
        ok.then(|| self.dir.join("files").join(&hash[..2]).join(&hash[2..]))
    }
    pub fn has_file(&self, hash: &str) -> bool {
        self.file_path(hash).is_some_and(|p| p.exists())
    }
    pub fn read_file(&self, hash: &str) -> Option<Vec<u8>> {
        fs::read(self.file_path(hash)?).ok()
    }
    pub(super) fn write_file(&self, hash: &str, data: &[u8]) -> Result<()> {
        let path = self.file_path(hash).unwrap();
        fs::create_dir_all(path.parent().unwrap())?;
        let tmp = path.with_extension(format!("tmp{:x}", u64::from_ne_bytes(crate::crypto::random())));
        // Écrit jusqu'au disque avant d'être mis en place : une coupure ne laisse jamais un fichier vide.
        let mut f = fs::File::create(&tmp)?;
        std::io::Write::write_all(&mut f, data)?;
        f.sync_all()?;
        fs::rename(tmp, &path)?;
        Ok(())
    }

    /// Supprime les fichiers qui ne sont plus utilisés nulle part (corbeille comprise).
    pub fn collect_garbage(&self) -> Result<u32> {
        let mut removed = 0;
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(7 * 86400);
        for dir in fs::read_dir(self.dir.join("files"))?.flatten() {
            for f in fs::read_dir(dir.path()).into_iter().flatten().flatten() {
                let hash = format!("{}{}", dir.file_name().to_string_lossy(), f.file_name().to_string_lossy());
                let stale = f.metadata()?.modified()? < old;
                let used: bool =
                    self.db.query_row("SELECT EXISTS(SELECT 1 FROM files WHERE hash=?1) OR EXISTS(SELECT 1 FROM version_files WHERE hash=?1)", [&hash], |r| r.get(0))?;
                if stale && !used {
                    fs::remove_file(f.path())?;
                    removed += 1;
                }
            }
        }
        Ok(removed)
    }
}

/// Miniature mise en cache ; les images affichées en petit ne chargent jamais l'original.
pub fn thumbnail(src: &Path, cache: &Path, width: u32) -> Result<PathBuf> {
    let name = format!(
        "{}{}-{width}",
        src.parent().and_then(|p| p.file_name()).unwrap_or_default().to_string_lossy(),
        src.file_name().unwrap_or_default().to_string_lossy()
    );
    let out = cache.join(name);
    if out.exists() {
        return Ok(out);
    }
    let reader = image::ImageReader::open(src)?.with_guessed_format()?;
    let animated = matches!(reader.format(), Some(image::ImageFormat::Gif));
    let mut dec = reader.into_decoder()?;
    use image::ImageDecoder;
    let (w, _) = dec.dimensions();
    if animated || w <= width {
        return Ok(src.into());
    }
    let orient = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(dec)?;
    img.apply_orientation(orient);
    let img = img.thumbnail(width, u32::MAX);
    fs::create_dir_all(cache)?;
    let tmp = out.with_extension(format!("tmp{:x}", u64::from_ne_bytes(crate::crypto::random())));
    if img.color().has_alpha() {
        img.save_with_format(&tmp, image::ImageFormat::Png)?;
    } else {
        let f = std::io::BufWriter::new(fs::File::create(&tmp)?);
        image::codecs::jpeg::JpegEncoder::new_with_quality(f, 82).encode_image(&img.to_rgb8())?;
    }
    fs::rename(tmp, &out)?;
    Ok(out)
}
