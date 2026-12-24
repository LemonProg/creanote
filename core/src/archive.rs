//! Archive `.creanote` : un tableau, ses sous-tableaux et leurs fichiers dans un seul fichier, pour
//! le garder ailleurs ou l'ouvrir sur un autre Mac. Non chiffrée : la personne choisit où elle va.
use crate::core::{Core, UNSORTED, new_id, now};
use anyhow::{Result, anyhow, bail};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    io::{Cursor, Read, Seek, Write},
    path::PathBuf,
};

pub struct Content {
    pub title: String,
    root: String,
    boards: Vec<(String, Value)>,
    files: Vec<(String, PathBuf)>,
    /// Fichiers pas encore arrivés sur ce Mac.
    pub missing: usize,
}

/// Ni à la corbeille, ni dans une colonne ou une liste jetée.
fn shown<'a>(mut v: &'a Value, all: &'a HashMap<String, Value>) -> bool {
    for _ in 0..20 {
        if v["del"].is_number() {
            return false;
        }
        match v["on"].as_str().or(v["in"].as_str()) {
            None | Some(UNSORTED) => return true,
            Some(p) => match all.get(p) {
                Some(p) => v = p,
                None => return false,
            },
        }
    }
    false
}

impl Core {
    /// Un tableau et ses sous-tableaux, sans la corbeille, avec les empreintes de leurs fichiers.
    pub(crate) fn collect(&mut self, root: &str) -> Result<(Vec<(String, Value)>, BTreeSet<String>)> {
        let (mut todo, mut seen, mut boards, mut files) = (vec![root.to_string()], HashSet::new(), vec![], BTreeSet::new());
        while let Some(id) = todo.pop() {
            if !seen.insert(id.clone()) {
                continue;
            }
            let b = self.board(&id)?;
            let all: HashMap<String, Value> = b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect();
            let mut items = Map::new();
            for (i, v) in all.iter().filter(|(_, v)| shown(v, &all)) {
                if v["type"] == "board" && v["sc"] != true && let Some(r) = v["ref"].as_str() {
                    todo.push(r.into());
                }
                files.extend(["file", "prev"].iter().filter_map(|k| v[k].as_str().map(String::from)));
                items.insert(i.clone(), v.clone());
            }
            let mut meta = b.meta();
            if let Some(m) = meta.as_object_mut() {
                m.retain(|k, _| !k.starts_with("m:"));
            }
            boards.push((id, json!({"meta": meta, "items": items})));
        }
        Ok((boards, files))
    }
    pub fn gather_archive(&mut self, root: &str) -> Result<Content> {
        let (boards, files) = self.collect(root)?;
        let all = files.len();
        let files: Vec<_> = files.into_iter().filter_map(|h| self.store.file_path(&h).filter(|p| p.exists()).map(|p| (h, p))).collect();
        let title = self.info(root)?["title"].as_str().unwrap_or_default().to_string();
        Ok(Content { title, root: root.into(), boards, missing: all - files.len(), files })
    }

    /// Recrée le contenu d'une archive sous de nouveaux identifiants, posé sur l'accueil.
    pub fn read_archive(&mut self, data: &[u8]) -> Result<Value> {
        let odd = || anyhow!("Ce fichier n'est pas une archive CreaNote, ou il est abîmé.");
        let mut z = zip::ZipArchive::new(Cursor::new(data)).map_err(|_| odd())?;
        let mut json = |name: &str| -> Result<Value> {
            let mut s = String::new();
            z.by_name(name).map_err(|_| odd())?.read_to_string(&mut s)?;
            serde_json::from_str(&s).map_err(|_| odd())
        };
        let head = json("archive.json")?;
        if head["format"].as_i64().ok_or_else(odd)? > 1 {
            bail!("Cette archive vient d'une version plus récente de CreaNote. Mets d'abord l'application à jour.");
        }
        let root = head["root"].as_str().ok_or_else(odd)?.to_string();
        let ids: Vec<String> = serde_json::from_value(head["boards"].clone()).map_err(|_| odd())?;
        let mut boards = vec![];
        for id in &ids {
            let b = json(&format!("tableaux/{id}.json"))?;
            if !b["items"].is_object() {
                return Err(odd());
            }
            boards.push((id.clone(), b));
        }
        if !ids.contains(&root) {
            return Err(odd());
        }
        // Tout est relu et vérifié avant d'écrire le premier tableau.
        for i in 0..z.len() {
            let mut f = z.by_index(i).map_err(|_| odd())?;
            let Some(hash) = f.name().map_err(|_| odd())?.strip_prefix("fichiers/").map(String::from) else { continue };
            let mut d = vec![];
            f.read_to_end(&mut d).map_err(|_| odd())?;
            if blake3::hash(&d).to_hex().as_str() != hash {
                return Err(odd());
            }
            self.store.put_file(&d)?;
        }
        self.place_copy(&root, boards, None)
    }

    /// Pose sur l'accueil une copie de tableaux venus d'ailleurs. Leurs fichiers sont déjà rangés.
    pub(crate) fn place_copy(&mut self, root: &str, boards: Vec<(String, Value)>, name: Option<&str>) -> Result<Value> {
        let fresh: HashMap<&str, String> = boards.iter().map(|(i, _)| (i.as_str(), new_id())).collect();
        let new_root = fresh.get(root).ok_or_else(|| anyhow!("tableau principal absent"))?.clone();
        for (id, b) in &boards {
            let mut meta = b["meta"].clone();
            let title = meta.as_object_mut().and_then(|m| m.remove("title")).and_then(|t| t.as_str().map(String::from)).unwrap_or_default();
            let title = name.filter(|_| id == root).map_or(title, String::from);
            let mut items = vec![];
            for (i, v) in b["items"].as_object().unwrap() {
                let mut v = v.clone();
                let Some(o) = v.as_object_mut() else { continue };
                o.remove("sync");
                if o.get("type") == Some(&json!("board")) {
                    let r = o.get("ref").and_then(|r| r.as_str()).unwrap_or_default().to_string();
                    match fresh.get(r.as_str()) {
                        Some(n) => o.insert("ref".into(), json!(n)),
                        // Raccourci vers un tableau resté hors de l'archive.
                        None if o.get("sc") == Some(&json!(true)) && self.info(&r)?["missing"] != true => None,
                        None => continue,
                    };
                }
                for (k, l) in o.iter().filter(|(k, _)| k.starts_with("l:")) {
                    let (n, c) = (l["n"].as_str().unwrap_or_default(), l["c"].as_str().unwrap_or_default());
                    self.store.db.execute("INSERT OR IGNORE INTO labels VALUES(?,?,?)", [&k[2..], n, c])?;
                }
                items.push((i.clone(), v));
            }
            let new = &fresh[id.as_str()];
            self.make_board(new, &title, Some(&meta))?;
            self.fill_board(new, &items)?;
        }
        self.place_on_home(&new_root)?;
        Ok(json!({"id": new_root, "title": self.info(&new_root)?["title"], "boards": boards.len()}))
    }
}

impl Content {
    pub fn write(&self, out: impl Write + Seek) -> Result<()> {
        let mut z = zip::ZipWriter::new(out);
        let text = zip::write::SimpleFileOptions::default();
        // Images et vidéos sont déjà compressées.
        let raw = text.compression_method(zip::CompressionMethod::Stored).large_file(true);
        z.start_file("archive.json", text)?;
        let ids: Vec<&String> = self.boards.iter().map(|b| &b.0).collect();
        z.write_all(json!({"format": 1, "root": self.root, "title": self.title, "at": now(), "boards": ids}).to_string().as_bytes())?;
        for (id, b) in &self.boards {
            z.start_file(format!("tableaux/{id}.json"), text)?;
            z.write_all(b.to_string().as_bytes())?;
        }
        for (hash, path) in &self.files {
            z.start_file(format!("fichiers/{hash}"), raw)?;
            std::io::copy(&mut std::fs::File::open(path)?, &mut z)?;
        }
        z.finish()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    #[test]
    fn an_archive_opens_on_another_mac() {
        let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let open = |d: &std::path::Path| Core::open(d, Arc::new(|_| ()), Arc::new(|_| ())).unwrap();
        let (mut a, mut b) = (open(da.path()), open(db.path()));
        let (film, sub, other) = (a.new_board("Film", None).unwrap(), a.new_board("Repérages", None).unwrap(), a.new_board("Privé", None).unwrap());
        let hash = a.store.put_file(b"contenu").unwrap();
        a.apply(&json!([{"b": film, "ops": [
            {"o":"meta","k":"m:x","v":{"name":"Sam"}}, {"o":"meta","k":"color","v":"rose"},
            {"o":"new","id":"s","v":{"type":"board","ref":sub,"x":1}}, {"o":"new","id":"r","v":{"type":"board","ref":other,"sc":true,"x":1}},
            {"o":"new","id":"c","v":{"type":"column","x":1,"del":1}}, {"o":"new","id":"jete","v":{"type":"note","in":"c","text":"secret"}},
            {"o":"new","id":"t","v":{"type":"note","in":"unsorted","l:e1":{"n":"Urgent","c":"rouge"}}}]},
            {"b": sub, "ops": [{"o":"new","id":"f","v":{"type":"file","file":hash,"name":"a.pdf"}}, {"o":"new","id":"g","v":{"type":"file","file":"ab".repeat(32),"name":"b.pdf"}}]}])).unwrap();
        let c = a.gather_archive(&film).unwrap();
        assert_eq!(c.missing, 1);
        let mut out = Cursor::new(vec![]);
        c.write(&mut out).unwrap();
        let out = out.into_inner();
        assert!(!String::from_utf8_lossy(&out).contains("secret"));
        let root = b.read_archive(&out).unwrap()["id"].as_str().unwrap().to_string();
        assert_ne!(root, film);
        let d = b.open_board(&root).unwrap();
        assert_eq!((&d["meta"]["title"], &d["meta"]["color"], &d["meta"]["m:x"]), (&json!("Film"), &json!("rose"), &Value::Null));
        assert_eq!(d["items"].as_object().unwrap().keys().collect::<Vec<_>>(), ["s", "t"]);
        let n = d["items"]["s"]["ref"].as_str().unwrap();
        assert_eq!(b.info(n).unwrap()["title"], "Repérages");
        assert_eq!(b.path(n).unwrap().len(), 3);
        assert!(b.store.has_file(&hash));
        assert_eq!(b.store.labels().unwrap()[0]["name"], "Urgent");
        // Abîmée : refusée, sans rien laisser sur l'accueil.
        let before = b.info(&b.home()).unwrap()["boards"].clone();
        let mut bad = out.clone();
        let at = bad.windows(7).position(|w| w == b"contenu").unwrap();
        bad[at] ^= 1;
        assert!(b.read_archive(&bad).is_err());
        assert!(b.read_archive(b"rien").is_err());
        assert_eq!(b.info(&b.home()).unwrap()["boards"], before);
    }
}
