//! Un tableau = un document CRDT Loro.
//!
//! Racine `meta` : titre, icône, couleur… Racine `items` : id -> carte (map à plat).
//! Les textes riches (`text`, `cap`) sont des `LoroText` ; chaque bloc finit par `\n`,
//! et ce `\n` porte le type du bloc dans l'attribut `k`.
use crate::core::UNSORTED;
use anyhow::{Result, anyhow, bail};
use loro::{
    Container, ExpandType, ExportMode, Index, LoroDoc, LoroMap, LoroText, LoroValue, StyleConfig,
    StyleConfigMap, Subscription, UndoManager, ValueOrContainer, VersionVector, event::Diff,
};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::{Arc, Mutex},
};

pub const TEXT_KEYS: [&str; 2] = ["text", "cap"];
/// Marques qui ne s'étendent pas au texte tapé juste après.
const TIGHT: [&str; 6] = ["k", "a", "m", "cm", "al", "in"];
pub const META: &str = "@meta";

/// Nombre d'éléments visibles dans un tableau, par emplacement.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub boards: i64,
    pub cards: i64,
    /// Rangés dans « À trier ».
    pub unsorted: i64,
}

pub struct Board {
    pub id: String,
    pub doc: LoroDoc,
    pub undo: UndoManager,
    changed: Arc<Mutex<Changes>>,
    _sub: Subscription,
    revs: HashMap<(String, String), u64>,
    pub saved: VersionVector,
    pub pending_updates: u32,
    /// Reçu, mais illisible tant que ce qui le précède n'est pas arrivé.
    pub awaited: VersionVector,
}

/// Cartes modifiées, et parmi elles les textes `(carte, clé)`.
#[derive(Default)]
struct Changes {
    items: BTreeSet<String>,
    texts: BTreeSet<(String, String)>,
}

type Attrs = BTreeMap<String, Value>;

pub fn to_json(v: &LoroValue) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}
fn to_loro(v: &Value) -> LoroValue {
    LoroValue::from(v.clone())
}

impl Board {
    pub fn new(id: &str) -> Result<Self> {
        Self::wrap(id, LoroDoc::new())
    }

    pub fn load(id: &str, snapshot: Option<Vec<u8>>, updates: Vec<Vec<u8>>) -> Result<Self> {
        let doc = LoroDoc::new();
        let mut all: Vec<Vec<u8>> = snapshot.into_iter().collect();
        let n = updates.len() as u32;
        all.extend(updates);
        let pending = if all.is_empty() { None } else { doc.import_batch(&all)?.pending };
        let mut board = Self::wrap(id, doc)?;
        for (peer, (_, end)) in pending.iter().flat_map(|p| p.iter()) {
            board.awaited.set_end(loro::ID::new(*peer, *end));
        }
        board.pending_updates = n;
        Ok(board)
    }

    fn wrap(id: &str, doc: LoroDoc) -> Result<Self> {
        let mut styles = StyleConfigMap::new();
        for key in TIGHT {
            styles.insert(key.into(), StyleConfig { expand: ExpandType::None });
        }
        doc.config_text_style(styles);
        doc.config_default_text_style(Some(StyleConfig { expand: ExpandType::After }));
        let changed: Arc<Mutex<Changes>> = Default::default();
        let sink = changed.clone();
        let sub = doc.subscribe_root(Arc::new(move |e| {
            let mut set = sink.lock().unwrap();
            for ev in &e.events {
                // path : [(racine, clé racine), (map des cartes, id), …]
                let keys: Vec<&Index> = ev.path.iter().map(|(_, i)| i).collect();
                match keys.first() {
                    Some(Index::Key(root)) if root.as_ref() == "meta" => {
                        set.items.insert(META.into());
                    }
                    Some(Index::Key(root)) if root.as_ref() == "items" => match keys.get(1) {
                        Some(Index::Key(item)) => {
                            set.items.insert(item.to_string());
                            if let Some(Index::Key(k)) = keys.get(2) {
                                set.texts.insert((item.to_string(), k.to_string()));
                            }
                        }
                        _ => {
                            if let Diff::Map(delta) = &ev.diff {
                                set.items.extend(delta.updated.keys().map(|k| k.to_string()));
                            }
                        }
                    },
                    _ => {}
                }
            }
        }));
        let mut undo = UndoManager::new(&doc);
        undo.set_merge_interval(0);
        undo.set_max_undo_steps(200);
        undo.add_exclude_origin_prefix("sys");
        let saved = doc.oplog_vv();
        Ok(Self { id: id.into(), doc, undo, changed, _sub: sub, revs: HashMap::new(), saved, pending_updates: 0, awaited: VersionVector::new() })
    }

    /// Il manque encore de quoi lire une partie de ce qui est enregistré.
    pub fn incomplete(&self) -> bool {
        !self.doc.oplog_vv().includes_vv(&self.awaited)
    }

    fn items_map(&self) -> LoroMap {
        self.doc.get_map("items")
    }
    fn item_map(&self, id: &str) -> Option<LoroMap> {
        match self.items_map().get(id) {
            Some(ValueOrContainer::Container(Container::Map(m))) => Some(m),
            _ => None,
        }
    }

    pub fn meta(&self) -> Value {
        to_json(&self.doc.get_map("meta").get_value())
    }
    pub fn set_meta(&self, key: &str, v: &Value) -> Result<()> {
        let m = self.doc.get_map("meta");
        if v.is_null() {
            m.delete(key)?
        } else {
            m.insert(key, to_loro(v))?
        }
        Ok(())
    }

    pub fn ids(&self) -> Vec<String> {
        self.items_map().keys().map(|k| k.to_string()).collect()
    }

    pub fn item(&self, id: &str) -> Option<Value> {
        let m = self.item_map(id)?;
        let mut out = Map::new();
        m.for_each(|k, v| {
            let val = match v {
                ValueOrContainer::Value(v) => to_json(&v),
                ValueOrContainer::Container(Container::Text(t)) => {
                    let rev = self.revs.get(&(id.to_string(), k.to_string())).copied().unwrap_or(0);
                    json!({ "r": rev, "d": delta(&t) })
                }
                _ => return,
            };
            out.insert(k.to_string(), val);
        });
        Some(Value::Object(out))
    }

    /// Ce qu'on voit en ouvrant le tableau. Une carte dont la colonne est à la corbeille n'est plus
    /// à l'écran, même si elle n'a pas été supprimée elle-même.
    pub fn counts(&self) -> Counts {
        let get = |id: &str, k: &str| match self.item_map(id)?.get(k)? {
            ValueOrContainer::Value(v) => Some(to_json(&v)),
            _ => None,
        };
        let text = |id: &str, k: &str| get(id, k).and_then(|v| v.as_str().map(String::from)).filter(|v| !v.is_empty());
        let mut n = Counts::default();
        'items: for id in self.ids() {
            let kind = text(&id, "type").unwrap_or_default();
            if matches!(kind.as_str(), "line" | "ink" | "task" | "msg") || text(&id, "on").is_some() {
                continue;
            }
            let mut inbox = false;
            let mut cur = id.clone();
            // Borné : deux déplacements simultanés peuvent former une boucle, qui ne s'affiche nulle part.
            for depth in 0.. {
                if depth > 20 || self.item_map(&cur).is_none() || get(&cur, "del").is_some_and(|d| d.is_number()) {
                    continue 'items;
                }
                match text(&cur, "on").or_else(|| text(&cur, "in")) {
                    None => break,
                    Some(p) if p == UNSORTED => {
                        inbox = true;
                        break;
                    }
                    Some(p) => cur = p,
                }
            }
            if inbox {
                n.unsorted += 1;
            } else if kind == "board" && get(&id, "sc").and_then(|v| v.as_bool()) != Some(true) {
                n.boards += 1;
            } else {
                n.cards += 1;
            }
        }
        n
    }

    /// Crée une carte à partir de son JSON (`text`/`cap` acceptent `{d:[…]}` ou une chaîne).
    pub fn create(&mut self, id: &str, v: &Value) -> Result<()> {
        let obj = v.as_object().ok_or_else(|| anyhow!("carte invalide"))?;
        let m = self.items_map().insert_container(id, LoroMap::new())?;
        for (k, v) in obj {
            if v.is_null() {
                continue;
            }
            if TEXT_KEYS.contains(&k.as_str()) {
                let d = match v {
                    Value::String(s) => json!([[format!("{s}\n"), {}]]),
                    _ => v.get("d").cloned().unwrap_or(json!([])),
                };
                write_text(&m.ensure_mergeable_text(k)?, &d)?;
            } else {
                m.insert(k, to_loro(v))?;
            }
        }
        Ok(())
    }

    pub fn set(&self, id: &str, key: &str, v: &Value) -> Result<()> {
        // La carte a pu être supprimée par quelqu'un d'autre entre-temps.
        let Some(m) = self.item_map(id) else { return Ok(()) };
        if TEXT_KEYS.contains(&key) {
            if !v.is_null() {
                bail!("utiliser set_text pour {key}");
            }
            // Vidé avant d'être retiré : une légende recréée plus tard repart de zéro.
            write_text(&m.ensure_mergeable_text(key)?, &serde_json::json!([]))?;
        }
        if v.is_null() {
            m.delete(key)?
        } else {
            m.insert(key, to_loro(v))?
        }
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        if self.item_map(id).is_some() {
            self.items_map().delete(id)?;
        }
        Ok(())
    }

    /// Texte riche actuel et sa révision locale.
    pub fn text(&self, id: &str, key: &str) -> Result<(u64, Value)> {
        let m = self.item_map(id).ok_or_else(|| anyhow!("carte absente"))?;
        let t = m.ensure_mergeable_text(key)?;
        Ok((self.revs.get(&(id.into(), key.into())).copied().unwrap_or(0), delta(&t)))
    }

    pub fn set_text(&self, id: &str, key: &str, d: &Value) -> Result<()> {
        let m = self.item_map(id).ok_or_else(|| anyhow!("carte absente"))?;
        write_text(&m.ensure_mergeable_text(key)?, d)
    }

    /// Valide la transaction et renvoie les cartes modifiées depuis le dernier appel.
    pub fn commit(&mut self) -> BTreeSet<String> {
        self.doc.commit();
        let set = std::mem::take(&mut *self.changed.lock().unwrap());
        for text in set.texts {
            *self.revs.entry(text).or_insert(0) += 1;
        }
        set.items
    }

    pub fn updates_since(&self, vv: &VersionVector) -> Result<Vec<u8>> {
        Ok(self.doc.export(ExportMode::updates(vv))?)
    }
    pub fn snapshot(&self) -> Result<Vec<u8>> {
        Ok(self.doc.export(ExportMode::Snapshot)?)
    }
    /// Instantané sans l'historique ancien, pour les tableaux jamais partagés.
    pub fn compact_snapshot(&self) -> Result<Vec<u8>> {
        Ok(self.doc.export(ExportMode::shallow_snapshot(&self.doc.oplog_frontiers()))?)
    }
}

pub fn delta(t: &LoroText) -> Value {
    let v = to_json(&t.get_richtext_value());
    let runs = v.as_array().cloned().unwrap_or_default();
    Value::Array(
        runs.into_iter()
            .map(|r| {
                let mut attrs = r.get("attributes").and_then(|a| a.as_object().cloned()).unwrap_or_default();
                attrs.retain(|_, v| !v.is_null());
                json!([r["insert"], attrs])
            })
            .collect(),
    )
}

pub fn plain(d: &Value) -> String {
    d.as_array().map(|a| a.iter().filter_map(|r| r[0].as_str()).collect::<String>()).unwrap_or_default()
}

fn chars(d: &Value) -> (Vec<char>, Vec<Arc<Attrs>>) {
    let (mut cs, mut ats) = (vec![], vec![]);
    for run in d.as_array().into_iter().flatten() {
        let attrs: Attrs = run[1]
            .as_object()
            .map(|o| o.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default();
        let attrs = Arc::new(attrs);
        for c in run[0].as_str().unwrap_or("").chars() {
            cs.push(c);
            ats.push(attrs.clone());
        }
    }
    (cs, ats)
}

/// Amène `t` au contenu `d` avec une modification minimale, pour que les frappes
/// simultanées de deux personnes se combinent au lieu de s'écraser.
fn write_text(t: &LoroText, d: &Value) -> Result<()> {
    let (new, new_attrs) = chars(d);
    let (old, _) = chars(&delta(t));
    let max = old.len().min(new.len());
    let pre = (0..max).take_while(|&i| old[i] == new[i]).count();
    let suf = (0..max - pre).take_while(|&i| old[old.len() - 1 - i] == new[new.len() - 1 - i]).count();
    let del = old.len() - pre - suf;
    if del > 0 {
        t.delete(pre, del)?;
    }
    let ins: String = new[pre..new.len() - suf].iter().collect();
    if !ins.is_empty() {
        t.insert(pre, &ins)?;
    }
    let (_, cur) = chars(&delta(t));
    let mut keys: BTreeSet<&String> = BTreeSet::new();
    let mut seen: Vec<*const Attrs> = vec![];
    for a in cur.iter().chain(new_attrs.iter()) {
        if seen.last() != Some(&Arc::as_ptr(a)) {
            seen.push(Arc::as_ptr(a));
            keys.extend(a.keys());
        }
    }
    for key in keys {
        let mut i = 0;
        while i < new.len() {
            let want = new_attrs[i].get(key);
            if cur[i].get(key) == want {
                i += 1;
                continue;
            }
            let start = i;
            while i < new.len() && new_attrs[i].get(key) == want && cur[i].get(key) != want {
                i += 1;
            }
            match want {
                Some(v) => t.mark(start..i, key, to_loro(v))?,
                None => t.unmark(start..i, key)?,
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(b: &mut Board, id: &str, text: &str) {
        b.create(id, &json!({"type":"note","x":1,"y":2.5,"text":text})).unwrap();
        b.commit();
    }

    #[test]
    fn concurrent_text_merges() {
        let mut a = Board::new("a").unwrap();
        note(&mut a, "n", "bonjour monde");
        let mut b = Board::load("a", Some(a.snapshot().unwrap()), vec![]).unwrap();
        a.set_text("n", "text", &json!([["bonjour ",{}],["beau",{"b":true}],[" monde\n",{}]])).unwrap();
        b.set_text("n", "text", &json!([["bonjour monde !",{}],["\n",{"k":"h1"}]])).unwrap();
        a.commit();
        b.commit();
        a.doc.import(&b.snapshot().unwrap()).unwrap();
        b.doc.import(&a.snapshot().unwrap()).unwrap();
        assert!(a.commit().contains("n"));
        b.commit();
        let (_, da) = a.text("n", "text").unwrap();
        assert_eq!(da, b.text("n", "text").unwrap().1);
        assert_eq!(plain(&da), "bonjour beau monde !\n");
        assert_eq!(da, json!([["bonjour ",{}],["beau",{"b":true}],[" monde !",{}],["\n",{"k":"h1"}]]));
    }

    #[test]
    fn change_tracking_and_undo() {
        let mut a = Board::new("a").unwrap();
        note(&mut a, "n", "x");
        a.set("n", "x", &json!(50)).unwrap();
        assert_eq!(a.commit().into_iter().collect::<Vec<_>>(), ["n"]);
        a.set_meta("title", &json!("T")).unwrap();
        assert!(a.commit().contains(META));
        a.undo.undo().unwrap();
        a.undo.undo().unwrap();
        assert_eq!(a.item("n").unwrap()["x"], 1);
        a.undo.undo().unwrap();
        assert!(a.item("n").is_none());
        a.undo.redo().unwrap();
        assert_eq!(plain(&a.item("n").unwrap()["text"]["d"]), "x\n");
        let snap = a.compact_snapshot().unwrap();
        let b = Board::load("a", Some(snap), vec![]).unwrap();
        assert_eq!(b.item("n").unwrap()["y"], 2.5);
    }
}
