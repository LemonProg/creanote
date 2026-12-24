//! Ce que Claude a le droit de voir et de faire. Rien n'est accessible par défaut.
//!
//! Les droits restent sur ce Mac, dans `kv.claude` : `{on, boards: {id: 0|1|2}}`. Un tableau sans
//! réglage suit son parent. Chaque action est notée avec de quoi l'annuler, même après un redémarrage.
use crate::{
    App,
    board::{Board, TEXT_KEYS, plain},
    core::{Core, UNSORTED, new_id, now},
    dessin, markdown, table,
};
use crate::langue::t;
use anyhow::{Result, anyhow, bail};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use rusqlite::{OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, MutexGuard},
};

pub const COLORS: [&str; 11] = ["jaune", "peche", "rouge", "rose", "lilas", "bleu", "ciel", "menthe", "vert", "gris", "noir"];
pub const ICONS: [&str; 18] = [
    "board", "bulb", "camera", "clap", "rocket", "heart", "star", "case", "book", "brush", "globe", "music", "bag", "target", "feather",
    "archive", "shapes", "home",
];
const NONE: i64 = 0;
const READ: i64 = 1;
const WRITE: i64 = 2;
/// Au-delà, la lecture d'un tableau se fait en plusieurs fois.
const PAGE: usize = 60_000;

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn need<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().filter(|x| !x.trim().is_empty()).ok_or_else(|| anyhow!("Il manque « {k} »."))
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn num(v: &Value, k: &str) -> f64 {
    v[k].as_f64().unwrap_or(0.0)
}
/// Nombre fourni par Claude, ramené dans des limites raisonnables.
fn given(v: &Value, k: &str, min: f64, max: f64) -> Option<i64> {
    v[k].as_f64().filter(|n| n.is_finite()).map(|n| n.clamp(min, max).round() as i64)
}
/// `340` et `340.0` sont la même valeur une fois passés par le document.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}
fn color(v: &Value) -> Result<Option<&str>> {
    match v["couleur"].as_str() {
        Some(c) if !COLORS.contains(&c) => bail!("Couleur inconnue : {c}. Au choix : {}.", COLORS.join(", ")),
        c => Ok(c),
    }
}
fn hex(v: &Value) -> Result<String> {
    let h = need(v, "hex")?.to_ascii_lowercase();
    if h.len() != 7 || !h.starts_with('#') || !h[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("Une couleur s'écrit #rrggbb.");
    }
    Ok(h)
}
/// Un titre tient sur une ligne.
fn title(t: &str) -> String {
    t.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect()
}

type Items = HashMap<String, Value>;

fn kids<'a>(items: &'a Items, parent: Option<&str>) -> Vec<(&'a String, &'a Value)> {
    let mut l: Vec<_> = items.iter().filter(|(_, v)| !v["del"].is_number() && v["on"].is_null() && v["in"].as_str() == parent).collect();
    l.sort_by(|(i, a), (j, b)| {
        let key = |v: &Value| if parent.is_some() { (num(v, "o"), 0.0) } else { ((num(v, "y") / 80.0).floor(), num(v, "x")) };
        let (p, q) = (key(a), key(b));
        p.0.total_cmp(&q.0).then(p.1.total_cmp(&q.1)).then(i.cmp(j))
    });
    l
}

// --- Tailles ------------------------------------------------------------------
// L'interface mesure les cartes à l'écran ; ici on les estime, un peu larges, pour ne rien superposer.

fn width(v: &Value) -> f64 {
    let d = match s(v, "type") {
        "note" | "file" => 260.0,
        "image" | "sketch" => 300.0,
        "column" | "todo" | "link" | "comment" => 280.0,
        "table" => 40.0 + 120.0 * v.as_object().map_or(0, |o| o.keys().filter(|k| k.starts_with("k:")).count()) as f64,
        "swatch" => 130.0,
        "map" => 320.0,
        "ink" => 100.0,
        _ => 120.0,
    };
    v["w"].as_f64().unwrap_or(d)
}
fn text_height(d: &Value, w: f64) -> f64 {
    let mut h = 0.0;
    for b in crate::export::blocks(d) {
        let (size, line) = match b.kind.as_str() {
            "h1" => (12.6, 28.0),
            "h2" => (9.4, 22.5),
            _ => (7.3, 20.5),
        };
        let inside = (w - 26.0 - if matches!(b.kind.as_str(), "ul" | "ol" | "check") { 22.0 + 20.0 * b.indent as f64 } else { 0.0 }).max(40.0);
        let n: usize = b.runs.iter().map(|r| r.0.chars().count()).sum();
        h += (n as f64 * size / inside).ceil().max(1.0) * line + 3.0;
    }
    h.max(20.0)
}
fn height(items: &Items, id: &str, v: &Value, w: f64) -> f64 {
    let ratio = |a: &str, b: &str, d: f64| {
        let (a, b) = (num(v, a), num(v, b));
        if a > 0.0 && b > 0.0 { b / a } else { d }
    };
    let body = match s(v, "type") {
        "note" | "msg" | "task" => text_height(&v["text"]["d"], w) + if s(v, "type") == "task" { 12.0 } else { 23.0 },
        "column" => 74.0 + kids(items, Some(id)).iter().map(|(i, k)| height(items, i, k, w - 20.0) + 8.0).sum::<f64>(),
        "todo" => 50.0 + if v["title"].is_null() { 0.0 } else { 36.0 } + kids(items, Some(id)).iter().map(|(i, k)| height(items, i, k, w - 50.0)).sum::<f64>(),
        "image" => w * ratio("nw", "nh", 0.75),
        "sketch" => w * ratio("sw", "sh", 0.7),
        "swatch" => v["h"].as_f64().unwrap_or(130.0),
        "table" => 32.0 + if v["title"].is_null() { 0.0 } else { 36.0 } + 32.0 * v.as_object().map_or(0, |o| o.keys().filter(|k| k.starts_with("r:")).count()) as f64,
        "ink" => v["h"].as_f64().unwrap_or(100.0),
        "map" => 230.0,
        "comment" => 120.0,
        "line" => 0.0,
        _ => 142.0,
    };
    let cap = &v["cap"]["d"];
    body + if plain(cap).trim().is_empty() { 0.0 } else { text_height(cap, w) + 18.0 }
}
/// Rectangle occupé par les cartes posées sur le tableau : gauche, haut, droite, bas.
fn zone(items: &Items) -> Option<[f64; 4]> {
    kids(items, None).into_iter().filter(|(_, v)| v["type"] != "line").fold(None, |z: Option<[f64; 4]>, (i, v)| {
        let (x, y, w) = (num(v, "x"), num(v, "y"), width(v));
        let r = [x, y, x + w, y + height(items, i, v, w)];
        Some(z.map_or(r, |z| [z[0].min(r[0]), z[1].min(r[1]), z[2].max(r[2]), z[3].max(r[3])]))
    })
}

// --- Droits, journal et annulation ----------------------------------------------

impl Core {
    fn claude(&self) -> Value {
        self.store.kv("claude").unwrap_or_else(|| json!({"on": false, "boards": {}}))
    }

    /// Droit réel sur un tableau, et le tableau dont il vient.
    fn claude_level(&self, id: &str) -> Result<(i64, Option<String>)> {
        let conf = self.claude();
        let mut cur = Some(id.to_string());
        let mut found = None;
        for _ in 0..60 {
            let Some(b) = cur else { break };
            let row: Option<(Option<String>, bool)> =
                self.store.db.query_row("SELECT parent,trashed FROM boards WHERE id=?", [&b], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            let Some((parent, false)) = row else { return Ok((NONE, None)) };
            if found.is_none() && let Some(l) = conf["boards"][&b].as_i64() {
                found = Some((l, Some(b)));
            }
            cur = parent;
        }
        Ok(found.unwrap_or((NONE, None)))
    }
    /// Droit effectif, montré en permanence dans la barre du haut.
    pub fn claude_here(&self, id: &str) -> Result<i64> {
        Ok(if self.claude()["on"] == true { self.claude_level(id)?.0 } else { NONE })
    }
    fn claude_may(&self, id: &str, level: i64) -> Result<()> {
        let (l, _) = self.claude_level(id)?;
        if l == NONE {
            bail!("Tableau inconnu ou non autorisé. La personne peut l'ouvrir dans CreaNote, cliquer sur « Claude » en haut à droite, puis choisir ce que tu peux y faire.");
        }
        if l < level {
            bail!("La personne t'a donné ce tableau en lecture seule. Elle peut changer cela avec le bouton « Claude », en haut à droite dans CreaNote.");
        }
        Ok(())
    }
    pub fn claude_set(&self, a: &Value) -> Result<()> {
        let mut c = self.claude();
        if let Some(on) = a["on"].as_bool() {
            c["on"] = json!(on);
        }
        if let Some(b) = a["b"].as_str() {
            match a["level"].as_i64() {
                Some(l) => c["boards"][b] = json!(l.clamp(NONE, WRITE)),
                None => drop(c["boards"].as_object_mut().and_then(|o| o.remove(b))),
            }
        }
        self.store.set_kv("claude", &c)
    }

    /// Tout ce que montre le panneau « Claude ».
    pub fn claude_state(&self, here: Option<&str>) -> Result<Value> {
        let conf = self.claude();
        let name = |id: &str| -> Result<String> {
            Ok(self.store.db.query_row("SELECT title FROM boards WHERE id=?", [id], |r| r.get(0)).optional()?.unwrap_or_default())
        };
        let mut boards = vec![];
        for (id, l) in conf["boards"].as_object().into_iter().flatten() {
            // Un réglage sur un tableau supprimé attend sa restauration, sans être montré.
            if self.claude_level(id)?.1.is_some() {
                boards.push(json!({"id": id, "title": name(id)?, "level": l}));
            }
        }
        let mut st = self.store.db.prepare_cached("SELECT id,at,board,title,what,undo IS NOT NULL,undone FROM claude_log ORDER BY id DESC LIMIT 60")?;
        let log = st
            .query_map([], |r| {
                Ok(json!({"id": r.get::<_, i64>(0)?, "at": r.get::<_, i64>(1)?, "b": r.get::<_, String>(2)?, "title": r.get::<_, String>(3)?,
                    "what": t(&r.get::<_, String>(4)?), "wrote": r.get::<_, bool>(5)?, "undone": r.get::<_, bool>(6)?}))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let here = match here {
            Some(b) => {
                let (level, from) = self.claude_level(b)?;
                let via = from.filter(|f| f != b).map(|f| name(&f)).transpose()?;
                json!({"level": level, "own": conf["boards"][b].is_i64(), "via": via})
            }
            None => Value::Null,
        };
        Ok(json!({"on": conf["on"] == true, "seen": self.store.kv("claude_seen"), "boards": boards, "log": log, "here": here, "home": self.home()}))
    }

    fn claude_note(&self, board: &str, what: &str, undo: Option<&Value>) -> Result<i64> {
        let db = &self.store.db;
        if undo.is_none() {
            // Relire dix fois le même tableau ne remplit pas le journal.
            let last: Option<i64> = db
                .query_row("SELECT id FROM (SELECT * FROM claude_log ORDER BY id DESC LIMIT 1) WHERE board=? AND what=? AND undo IS NULL", [board, what], |r| r.get(0))
                .optional()?;
            if let Some(id) = last {
                db.execute("UPDATE claude_log SET at=? WHERE id=?", params![now(), id])?;
                return Ok(id);
            }
        }
        let title = self.info(board)?["title"].as_str().unwrap_or("").to_string();
        db.execute("INSERT INTO claude_log(at,board,title,what,undo) VALUES(?,?,?,?,?)", params![now(), board, title, what, undo.map(|u| u.to_string())])?;
        let id = db.last_insert_rowid();
        db.execute("DELETE FROM claude_log WHERE id<=?", [id - 500])?;
        Ok(id)
    }

    /// Contenu d'un tableau. Lu sans l'ouvrir : l'historique d'annulation des tableaux ouverts n'est pas touché.
    fn glance(&self, id: &str) -> Result<(Value, Items)> {
        let read = |b: &Board| (b.meta(), b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect());
        if id == crate::compte::BOOK {
            bail!("Ce tableau n'existe plus.");
        }
        if let Some(b) = self.opened(id) {
            return Ok(read(b));
        }
        let (snap, ups) = self.store.load_board(id)?.ok_or_else(|| anyhow!("Ce tableau n'est pas encore arrivé sur ce Mac."))?;
        Ok(read(&Board::load(id, snap, ups)?))
    }

    /// Applique les changements de Claude d'un seul bloc et note de quoi revenir en arrière.
    /// `fresh` : tableaux nés de cette action. Retirer leur vignette suffit, leur contenu la suit à la corbeille.
    fn claude_apply(&mut self, board: &str, what: &str, groups: Value, fresh: &[String]) -> Result<i64> {
        let mut undo = vec![];
        for g in list(&groups) {
            let b = s(g, "b");
            if fresh.iter().any(|f| f == b) {
                continue;
            }
            let (meta, items) = self.glance(b)?;
            for op in list(&g["ops"]) {
                let (id, k) = (s(op, "id"), s(op, "k"));
                undo.push(match s(op, "o") {
                    "new" => json!({"o": "new", "b": b, "id": id}),
                    "meta" => json!({"o": "meta", "b": b, "k": k, "was": meta[k]}),
                    o => json!({"o": o, "b": b, "id": id, "k": k, "was": items.get(id).map_or(&Value::Null, |v| &v[k])}),
                });
            }
        }
        let done = self.apply_from(&groups, true);
        // La valeur laissée par Claude, telle que le document la rend : si elle a changé depuis, on n'y touchera pas.
        let mut after: HashMap<String, (Value, Items)> = HashMap::new();
        for u in &mut undo {
            let b = s(u, "b").to_string();
            if !after.contains_key(&b) {
                after.insert(b.clone(), self.glance(&b)?);
            }
            let (meta, items) = &after[&b];
            let k = s(u, "k").to_string();
            u["now"] = match s(u, "o") {
                "new" => continue,
                "meta" => meta[&k].clone(),
                _ => items.get(s(u, "id")).map_or(Value::Null, |v| v[&k].clone()),
            };
        }
        let id = self.claude_note(board, what, Some(&json!(undo)))?;
        done?;
        (self.sink)(json!({"t": "claude", "id": id, "b": board, "title": self.info(board)?["title"], "what": t(what)}));
        Ok(id)
    }

    /// Crée les tableaux et les cartes d'un brouillon ; `at` est le tableau où elles se posent.
    fn claude_draft(&mut self, at: &str, note: &str, what: &str, d: Draft) -> Result<Vec<Value>> {
        let (mut groups, mut fresh) = (vec![], vec![]);
        for (id, title, meta, ops) in d.boards {
            self.make_board(&id, &title, Some(&meta))?;
            if !ops.is_empty() {
                groups.push(json!({"b": id, "ops": ops}));
            }
            fresh.push(id);
        }
        groups.push(json!({"b": at, "ops": d.ops}));
        self.claude_apply(note, what, json!(groups), &fresh)?;
        Ok(d.made)
    }

    /// Crée un tableau rempli, dans `parent` ou sur l'accueil, où Claude n'a accès qu'à ce qu'il crée.
    fn claude_board(&mut self, parent: Option<&str>, title: &str, meta: Value, what: &str, inside: Draft) -> Result<(String, Vec<Value>)> {
        let id = new_id();
        let at = parent.map_or_else(|| self.home(), String::from);
        let items = self.glance(&at)?.1;
        let z = zone(&items);
        let (x, y) = z.map_or((40.0, 40.0), |z| (z[0], z[3] + 40.0));
        let mut d = Draft { items, ..Default::default() };
        d.boards.push((id.clone(), title.into(), meta, inside.ops));
        d.boards.extend(inside.boards);
        d.add(&new_id(), json!({"type": "board", "ref": id, "x": x.round() as i64, "y": y.round() as i64}), None);
        self.claude_draft(&at, &id, what, d)?;
        if parent.is_none() {
            self.claude_set(&json!({"b": id, "level": WRITE}))?;
        }
        Ok((id, inside.made))
    }

    /// Défait une action de Claude. Ce qui a été retouché depuis reste en place ; ce qu'il a créé va à la corbeille.
    pub fn claude_undo(&mut self, id: Option<i64>) -> Result<Value> {
        let row: Option<(i64, String, String, String)> = self
            .store
            .db
            .query_row(
                "SELECT id,undo,board,what FROM claude_log WHERE undo IS NOT NULL AND undone=0 AND (?1 IS NULL OR id=?1) ORDER BY id DESC LIMIT 1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((id, undo, board, what)) = row else { bail!("Il n'y a plus rien à annuler.") };
        let undo: Vec<Value> = serde_json::from_str(&undo)?;
        let mut groups: Vec<Value> = vec![];
        let (mut kept, mut seen) = (0, HashMap::new());
        for u in undo.iter().rev() {
            let b = s(u, "b");
            if !seen.contains_key(b) {
                seen.insert(b.to_string(), self.glance(b)?);
            }
            let (meta, items) = &seen[b];
            let (i, k) = (s(u, "id"), s(u, "k"));
            let text = |v: &Value| if TEXT_KEYS.contains(&k) { v["d"].clone() } else { v.clone() };
            let mut ops = vec![];
            if u["o"] == "new" {
                if items.get(i).is_some_and(|v| !v["del"].is_number()) {
                    ops.push(json!({"o": "set", "id": i, "k": "del", "v": now()}));
                    ops.push(json!({"o": "set", "id": i, "k": "delBy", "v": self.me}));
                }
            } else {
                let cur = if u["o"] == "meta" { &meta[k] } else { items.get(i).map_or(&Value::Null, |v| &v[k]) };
                let (cur, was) = (text(cur), text(&u["was"]));
                if same(&cur, &was) {
                } else if !same(&cur, &text(&u["now"])) {
                    kept += 1;
                } else if u["o"] == "text" && !was.is_null() {
                    ops.push(json!({"o": "text", "id": i, "k": k, "v": was}));
                } else {
                    ops.push(json!({"o": if u["o"] == "meta" { "meta" } else { "set" }, "id": i, "k": k, "v": was}));
                }
            }
            match groups.iter_mut().find(|g| g["b"] == b) {
                Some(g) => g["ops"].as_array_mut().unwrap().extend(ops),
                None if ops.is_empty() => {}
                None => groups.push(json!({"b": b, "ops": ops})),
            }
        }
        let changed = !groups.is_empty();
        self.apply_from(&json!(groups), true)?;
        self.store.db.execute("UPDATE claude_log SET undone=1 WHERE id=?", [id])?;
        Ok(json!({"what": what, "b": board, "changed": changed, "kept": kept}))
    }
}

// --- Outils ---------------------------------------------------------------------

/// Cartes en cours de création. Rien n'est écrit avant que toute la demande soit vérifiée.
#[derive(Default)]
struct Draft {
    ops: Vec<Value>,
    items: Items,
    refs: HashMap<String, String>,
    /// Tableaux à créer : identifiant, titre, réglages, contenu.
    boards: Vec<(String, String, Value, Vec<Value>)>,
    made: Vec<Value>,
}

impl Draft {
    fn add(&mut self, id: &str, mut v: Value, name: Option<&str>) {
        v.as_object_mut().unwrap().retain(|_, x| !x.is_null());
        for k in TEXT_KEYS {
            if v[k].is_array() {
                v[k] = json!({"d": v[k]});
            }
        }
        v.as_object_mut().unwrap().retain(|_, x| !x.is_null());
        if let Some(n) = name {
            self.refs.insert(n.into(), id.into());
        }
        self.items.insert(id.into(), v.clone());
        self.ops.push(json!({"o": "new", "id": id, "v": v}));
    }
}

fn image_card(core: &Core, svg: &str, name: &str) -> Result<Value> {
    let d = dessin::clean(svg)?;
    let name = format!("{}.svg", crate::export::safe_name(name));
    let file = core.store.put_file(&d.svg)?;
    Ok(json!({"type": "image", "file": file, "name": name, "mime": "image/svg+xml", "size": d.svg.len(), "nw": d.w, "nh": d.h}))
}

/// Traduit une carte décrite par Claude. `parent` : la colonne qui la contient.
fn card(core: &Core, d: &mut Draft, a: &Value, parent: Option<(&str, usize)>) -> Result<String> {
    let id = new_id();
    let kind = need(a, "type")?;
    if parent.is_some() && matches!(kind, "colonne" | "ligne") {
        bail!("Une colonne ne peut pas contenir de carte « {kind} ».");
    }
    let text = |k: &str| a[k].as_str().map(markdown::parse);
    let name = a["titre"].as_str().map(title);
    let mut v = match kind {
        "note" => json!({"type": "note", "text": markdown::parse(need(a, "texte")?)}),
        "colonne" => json!({"type": "column", "title": name.clone().unwrap_or_default()}),
        "taches" => json!({"type": "todo", "title": name}),
        "lien" => {
            let url = need(a, "url")?.trim();
            if !markdown::safe_url(url) {
                bail!("Adresse refusée : {url}");
            }
            json!({"type": "link", "url": url, "title": name})
        }
        "couleur" => json!({"type": "swatch", "hex": hex(a)?, "title": name}),
        "document" => json!({"type": "doc", "title": name.clone().unwrap_or_default(), "text": text("texte").unwrap_or(json!([["\n", {}]]))}),
        "croquis" => json!({"type": "sketch", "sw": 1000, "sh": 562}),
        "dessin" => image_card(core, need(a, "svg")?, name.as_deref().unwrap_or(&t("Dessin")))?,
        "tableur" => {
            let rows = list(&a["lignes"]);
            let cols = rows.iter().map(|r| list(r).len()).max().unwrap_or(0);
            if cols == 0 || cols > 40 || rows.len() > 400 {
                bail!("Un tableur a entre 1 et 400 lignes, et entre 1 et 40 colonnes.");
            }
            let mut t = json!({"type": "table", "title": name});
            let axis = |n: usize| (0..n).map(|_| new_id()[..8].to_string()).collect::<Vec<_>>();
            let (r, k) = (axis(rows.len()), axis(cols));
            for (i, x) in r.iter().enumerate() {
                t[format!("r:{x}")] = json!({"o": i});
            }
            for (i, x) in k.iter().enumerate() {
                t[format!("k:{x}")] = json!({"o": i, "w": 120});
            }
            for (i, row) in rows.iter().enumerate() {
                for (j, c) in list(row).iter().enumerate() {
                    let c = c.as_str().map_or_else(|| if c.is_null() { String::new() } else { c.to_string() }, String::from);
                    if !c.is_empty() {
                        t[format!("c:{}:{}", r[i], k[j])] = json!({"v": c});
                    }
                }
            }
            t
        }
        "tableau" => {
            let meta = json!({"color": color(a)?.unwrap_or("bleu"), "icon": icon(a)?});
            let (b, mut sub) = (new_id(), Draft::default());
            if !list(&a["cartes"]).is_empty() {
                cards(core, &mut sub, list(&a["cartes"]))?;
            }
            d.boards.push((b.clone(), name.clone().unwrap_or_else(|| t("Sans titre")), meta, sub.ops));
            d.boards.extend(sub.boards);
            json!({"type": "board", "ref": b})
        }
        "ligne" => {
            let end = |k: &str| -> Result<Value> {
                let n = need(a, k)?;
                let id = d.refs.get(n).cloned().or_else(|| d.items.contains_key(n).then(|| n.to_string()));
                let id = id.ok_or_else(|| anyhow!("La ligne vise « {n} », qui n'est ni une carte du tableau ni une « ref » de cet appel."))?;
                Ok(json!({"id": id, "x": 0, "y": 0}))
            };
            let mut l = json!({"type": "line", "a": end("de")?, "b": end("vers")?, "label": a["texte"].as_str().map(title), "color": color(a)?});
            if a["fleche"] == false {
                l["ha"] = json!(false);
            }
            if a["pointilles"] == true {
                l["dash"] = json!(true);
            }
            l
        }
        _ => bail!("Type de carte inconnu : {kind}."),
    };
    if kind != "ligne" && kind != "tableau" && let Some(c) = color(a)? {
        v[if matches!(kind, "note" | "colonne" | "taches" | "document" | "tableur") { "color" } else { "strip" }] = json!(c);
    }
    if matches!(kind, "dessin" | "lien" | "croquis") && let Some(c) = text("legende") {
        v["cap"] = c;
    }
    if !matches!(kind, "ligne" | "tableur" | "tableau" | "document") && let Some(w) = given(a, "largeur", 80.0, 2000.0) {
        v["w"] = json!(w);
    }
    match parent {
        Some((p, at)) => {
            v["in"] = json!(p);
            v["o"] = json!(at + 1);
        }
        None if kind != "ligne" => {
            for k in ["x", "y"] {
                v[k] = json!(given(a, k, -1e6, 1e6));
            }
        }
        None => {}
    }
    d.add(&id, v, a["ref"].as_str());
    match kind {
        "colonne" => {
            for (i, c) in list(&a["cartes"]).iter().enumerate() {
                card(core, d, c, Some((&id, i)))?;
            }
        }
        "taches" => {
            for (i, t) in list(&a["taches"]).iter().enumerate() {
                let (t, done) = t.as_str().map_or((s(t, "texte"), t["fait"] == true), |t| (t, false));
                d.add(&new_id(), json!({"type": "task", "in": id, "o": i + 1, "text": markdown::parse(t), "done": done.then_some(true)}), None);
            }
        }
        _ => {}
    }
    Ok(id)
}
fn icon(a: &Value) -> Result<Option<&str>> {
    match a["icone"].as_str() {
        Some(i) if !ICONS.contains(&i) => bail!("Icône inconnue : {i}. Au choix : {}.", ICONS.join(", ")),
        i => Ok(i),
    }
}

/// Pose plusieurs cartes. Celles sans position se rangent sous l'existant, en rangées.
fn cards(core: &Core, d: &mut Draft, l: &[Value]) -> Result<()> {
    if l.is_empty() || l.len() > 200 {
        bail!("Il faut entre 1 et 200 cartes par appel.");
    }
    let start = zone(&d.items);
    let mut z = d.items.values().filter_map(|v| v["z"].as_f64()).fold(0.0, f64::max) as i64;
    let first = d.ops.len();
    // Les lignes en dernier : elles visent d'autres cartes.
    for line in [false, true] {
        for a in l.iter().filter(|a| (a["type"] == "ligne") == line) {
            let id = card(core, d, a, None)?;
            d.made.push(json!({"id": id, "ref": a["ref"], "type": a["type"]}));
        }
    }
    let (x0, mut x, mut y, mut low) = {
        let (x, y) = start.map_or((40.0, 40.0), |z| (z[0], z[3] + 50.0));
        (x, x, y, 0f64)
    };
    for n in first..d.ops.len() {
        let id = s(&d.ops[n], "id").to_string();
        let mut v = d.items[&id].clone();
        if !v["in"].is_null() || v["type"] == "line" {
            continue;
        }
        if v["x"].is_null() || v["y"].is_null() {
            let w = width(&v);
            if x > x0 && x + w > x0 + 1250.0 {
                (x, y, low) = (x0, y + low + 30.0, 0.0);
            }
            v["x"] = json!(x.round() as i64);
            v["y"] = json!(y.round() as i64);
            x += w + 30.0;
            low = low.max(height(&d.items, &id, &v, w));
        }
        z += 1;
        v["z"] = json!(z);
        d.ops[n]["v"] = v.clone();
        d.items.insert(id, v);
    }
    Ok(())
}

fn plural(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n > 1 { "s" } else { "" })
}

fn describe(core: &Core, items: &Items, id: &str, v: &Value) -> Result<Value> {
    let mut o = Map::new();
    let kind = match s(v, "type") {
        "column" => "colonne",
        "todo" => "taches",
        "task" => "tache",
        "link" => "lien",
        "swatch" => "couleur",
        "table" => "tableur",
        "doc" => "document",
        "sketch" => "croquis",
        "board" => "tableau",
        "file" => "fichier",
        "map" => "lieu",
        "comment" => "commentaire",
        "msg" => "message",
        "ink" => "trace",
        "image" if v["mime"] == "image/svg+xml" => "dessin",
        t => t,
    };
    o.insert("id".into(), json!(id));
    o.insert("type".into(), json!(kind));
    if v["in"].is_null() && v["on"].is_null() {
        let w = width(v);
        for (k, n) in [("x", num(v, "x")), ("y", num(v, "y")), ("l", w), ("h", height(items, id, v, w))] {
            o.insert(k.into(), json!(n.round() as i64));
        }
    }
    for (k, n) in [("title", "titre"), ("url", "url"), ("hex", "hex"), ("name", "nom"), ("place", "lieu"), ("color", "couleur"), ("lock", "verrouillee")] {
        if !v[k].is_null() && v[k] != "" {
            o.insert(n.into(), v[k].clone());
        }
    }
    for (k, n) in [("text", "texte"), ("cap", "legende")] {
        let t = markdown::write(&v[k]["d"]);
        if !t.is_empty() {
            o.insert(n.into(), json!(t));
        }
    }
    if s(v, "type") == "task" {
        o.insert("fait".into(), json!(v["done"] == true));
    }
    if v["due"].is_number() {
        o.insert("echeance_ms".into(), v["due"].clone());
    }
    let tags: Vec<&str> = v.as_object().into_iter().flatten().filter(|(k, _)| k.starts_with("l:")).filter_map(|(_, l)| l["n"].as_str()).collect();
    if !tags.is_empty() {
        o.insert("etiquettes".into(), json!(tags));
    }
    match s(v, "type") {
        "table" => {
            let raw = crate::export::cells(v);
            let shown = table::calc(&raw).ok().and_then(|c| serde_json::from_value::<Vec<Vec<String>>>(c).ok());
            o.insert("lignes".into(), json!(raw));
            if let Some(c) = shown.filter(|c| *c != raw) {
                o.insert("resultats".into(), json!(c));
            }
        }
        "board" => {
            let r = s(v, "ref");
            // Un raccourci peut mener à un tableau que Claude n'a pas le droit de connaître.
            if core.claude_level(r)?.0 >= READ {
                o.insert("tableau".into(), json!(r));
                o.insert("titre".into(), core.info(r)?["title"].clone());
            } else {
                o.insert("titre".into(), json!("(non autorisé)"));
            }
        }
        _ => {}
    }
    let mut inside = vec![];
    for (i, k) in kids(items, Some(id)) {
        inside.push(describe(core, items, i, k)?);
    }
    if !inside.is_empty() {
        o.insert("cartes".into(), json!(inside));
    }
    let mut pins = vec![];
    for (i, c) in items.iter().filter(|(_, c)| c["on"] == *id && !c["del"].is_number()) {
        pins.push(describe(core, items, i, c)?);
    }
    if !pins.is_empty() {
        o.insert("commentaires".into(), json!(pins));
    }
    Ok(Value::Object(o))
}

fn text(v: Value) -> Result<Value> {
    Ok(json!([{"type": "text", "text": v.as_str().map_or_else(|| v.to_string(), String::from)}]))
}

/// Exécute un outil demandé par Claude et rend le contenu de la réponse MCP.
pub fn call(app: &Arc<App>, name: &str, a: &Value) -> Result<Value> {
    let lock = || app.core.lock().unwrap();
    if lock().claude()["on"] != true {
        bail!("La personne n'a pas activé Claude dans CreaNote. Elle peut le faire avec le bouton « Claude », en haut à droite de l'application.");
    }
    match name {
        "lister_tableaux" => {
            let c = lock();
            let ids: Vec<(String, String, Option<String>)> = c
                .store
                .db
                .prepare("SELECT id,title,parent FROM boards WHERE trashed=0 ORDER BY modified DESC LIMIT 5000")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<Result<_, _>>()?;
            let mut out = vec![];
            for (id, title, parent) in ids {
                let l = c.claude_level(&id)?.0;
                if l == NONE {
                    continue;
                }
                let parent = match parent {
                    Some(p) if c.claude_level(&p)?.0 >= READ => Some(p),
                    _ => None,
                };
                out.push(json!({"id": id, "titre": title, "dans": parent, "acces": if l == WRITE { "lecture et dessin" } else { "lecture seule" }}));
                if out.len() == 300 {
                    break;
                }
            }
            if out.is_empty() {
                return text(json!("Aucun tableau autorisé pour l'instant. Tu peux en créer un avec creer_tableau ou storyboard. Pour un tableau existant, la personne l'ouvre dans CreaNote et clique sur « Claude », en haut à droite."));
            }
            text(json!({"tableaux": out}))
        }
        "lire_tableau" => {
            let id = need(a, "tableau")?;
            let c = lock();
            c.claude_may(id, READ)?;
            let (meta, items) = c.glance(id)?;
            c.claude_note(id, "A lu le tableau", None)?;
            let (top, lines): (Vec<_>, Vec<_>) = kids(&items, None).into_iter().partition(|(_, v)| v["type"] != "line");
            let from = a["debut"].as_u64().unwrap_or(0) as usize;
            let mut o = json!({"titre": meta["title"], "nombre_de_cartes": top.len(), "zone_occupee": zone(&items).map(|z| json!({"gauche": z[0] as i64, "haut": z[1] as i64, "droite": z[2] as i64, "bas": z[3] as i64}))});
            let (mut out, mut size) = (vec![], 0);
            for (n, (i, v)) in top.iter().enumerate().skip(from) {
                let d = describe(&c, &items, i, v)?;
                size += d.to_string().len();
                if size > PAGE && !out.is_empty() {
                    o["suite"] = json!(format!("Il reste des cartes : rappelle lire_tableau avec debut={n}."));
                    break;
                }
                out.push(d);
            }
            o["cartes"] = json!(out);
            if from == 0 {
                let l: Vec<_> = lines.iter().map(|(i, v)| json!({"id": i, "de": v["a"]["id"], "vers": v["b"]["id"], "texte": v["label"]})).collect();
                let rest: Vec<_> = kids(&items, Some(UNSORTED)).into_iter().take(100).map(|(i, v)| describe(&c, &items, i, v)).collect::<Result<_>>()?;
                o["lignes"] = json!(l);
                o["a_trier"] = json!(rest);
            }
            text(o)
        }
        "voir_image" => {
            let (id, item) = (need(a, "tableau")?, need(a, "carte")?);
            let hash = {
                let c = lock();
                c.claude_may(id, READ)?;
                let (_, items) = c.glance(id)?;
                let v = items.get(item).filter(|v| !v["del"].is_number()).ok_or_else(|| anyhow!("Carte introuvable."))?;
                let hash = if v["type"] == "image" { s(v, "file") } else { s(v, "prev") }.to_string();
                if hash.is_empty() {
                    bail!("Cette carte n'a pas d'image.");
                }
                c.claude_note(id, "A regardé des images", None)?;
                hash
            };
            let path = app.file(&hash, Some(1200)).ok_or_else(|| anyhow!("Cette image n'est pas encore arrivée sur ce Mac."))?;
            let data = std::fs::read(path)?;
            let mime = match &data[..data.len().min(12)] {
                [0x89, b'P', b'N', b'G', ..] => "image/png",
                [0xff, 0xd8, ..] => "image/jpeg",
                [b'G', b'I', b'F', ..] => "image/gif",
                [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P'] => "image/webp",
                [b'<', ..] => return text(json!(String::from_utf8_lossy(&data))),
                _ => bail!("Ce format d'image ne peut pas être lu ici."),
            };
            if data.len() > 4_000_000 {
                bail!("Cette image est trop lourde pour être regardée ici.");
            }
            Ok(json!([{"type": "image", "data": B64.encode(&data), "mimeType": mime}]))
        }
        "creer_tableau" => {
            let (parent, mut d) = (a["dans"].as_str(), Draft::default());
            let mut c = writable(app, parent)?;
            if !list(&a["cartes"]).is_empty() {
                cards(&c, &mut d, list(&a["cartes"]))?;
            }
            let meta = json!({"color": color(a)?.unwrap_or("bleu"), "icon": icon(a)?});
            let (id, made) = c.claude_board(parent, &title(need(a, "titre")?), meta, "A créé le tableau", d)?;
            text(json!({"tableau": id, "cartes": made}))
        }
        "ajouter_cartes" => {
            let id = need(a, "tableau")?;
            let mut c = writable(app, Some(id))?;
            let mut d = Draft { items: c.glance(id)?.1, ..Default::default() };
            cards(&c, &mut d, list(&a["cartes"]))?;
            let what = format!("A ajouté {}", plural(d.made.len(), "carte"));
            text(json!({"cartes": c.claude_draft(id, id, &what, d)?}))
        }
        "storyboard" => storyboard(app, a),
        "modifier_cartes" => {
            let id = need(a, "tableau")?;
            let mut c = writable(app, Some(id))?;
            let items = c.glance(id)?.1;
            let l = list(&a["changements"]);
            if l.is_empty() || l.len() > 200 {
                bail!("Il faut entre 1 et 200 changements par appel.");
            }
            let (mut ops, mut others) = (vec![], vec![]);
            for ch in l {
                change(&c, &items, ch, &mut ops, &mut others)?;
            }
            others.push(json!({"b": id, "ops": ops}));
            c.claude_apply(id, &format!("A modifié {}", plural(l.len(), "carte")), json!(others), &[])?;
            text(json!("C'est fait."))
        }
        "supprimer_cartes" => {
            let id = need(a, "tableau")?;
            let mut c = writable(app, Some(id))?;
            let items = c.glance(id)?.1;
            let mut ids: Vec<&str> = list(&a["cartes"]).iter().filter_map(Value::as_str).collect();
            for i in &ids {
                editable(&items, i)?;
            }
            let n = ids.len();
            if n == 0 {
                bail!("Aucune carte à supprimer.");
            }
            for (i, v) in &items {
                if v["type"] == "line" && !v["del"].is_number() && !ids.contains(&i.as_str()) && ["a", "b"].iter().any(|e| ids[..n].contains(&s(&v[*e], "id"))) {
                    ids.push(i);
                }
            }
            let (t, me) = (now(), c.me.clone());
            let ops: Vec<Value> = ids.iter().flat_map(|i| [json!({"o": "set", "id": i, "k": "del", "v": t}), json!({"o": "set", "id": i, "k": "delBy", "v": me})]).collect();
            c.claude_apply(id, &format!("A mis {} à la corbeille", plural(n, "carte")), json!([{"b": id, "ops": ops}]), &[])?;
            text(json!("C'est fait. Les cartes sont dans la corbeille du tableau."))
        }
        "annuler" => {
            let r = lock().claude_undo(None)?;
            text(json!(format!("Annulé : {}.{}", s(&r, "what"), if num(&r, "kept") > 0.0 { " Ce que la personne a retouché depuis est resté." } else { "" })))
        }
        "montrer_tableau" => {
            let id = need(a, "tableau")?;
            lock().claude_may(id, READ)?;
            *app.show.lock().unwrap() = Some(id.into());
            app.emit(json!({"t": "show", "b": id}));
            text(json!("Le tableau est ouvert dans CreaNote."))
        }
        _ => bail!("Outil inconnu : {name}. CreaNote n'est peut-être pas à jour."),
    }
}

/// Verrouille le cœur après avoir vérifié que Claude peut écrire dans `board`.
fn writable<'a>(app: &'a App, board: Option<&str>) -> Result<MutexGuard<'a, Core>> {
    let c = app.core.lock().unwrap();
    if let Some(b) = board {
        c.claude_may(b, WRITE)?;
    }
    Ok(c)
}

fn editable<'a>(items: &'a Items, id: &str) -> Result<&'a Value> {
    let v = items.get(id).filter(|v| !v["del"].is_number()).ok_or_else(|| anyhow!("Carte introuvable : {id}. Relis le tableau."))?;
    if v["lock"] == true {
        bail!("La carte {id} est verrouillée par la personne.");
    }
    if matches!(s(v, "type"), "comment" | "msg") {
        bail!("Les commentaires ne se modifient pas.");
    }
    Ok(v)
}

fn change(core: &Core, items: &Items, a: &Value, ops: &mut Vec<Value>, others: &mut Vec<Value>) -> Result<()> {
    let id = need(a, "id")?;
    let v = editable(items, id)?;
    let kind = s(v, "type");
    let known = ["id", "texte", "titre", "legende", "x", "y", "largeur", "couleur", "fait", "svg", "hex", "url", "colonne"];
    if let Some(k) = a.as_object().into_iter().flatten().map(|x| x.0).find(|k| !known.contains(&k.as_str())) {
        bail!("Changement inconnu : {k}.");
    }
    let n = ops.len();
    let mut set = |k: &str, x: Value| ops.push(json!({"o": "set", "id": id, "k": k, "v": x}));
    for k in ["x", "y"] {
        if let Some(x) = given(a, k, -1e6, 1e6) {
            if kind == "line" || !v["in"].is_null() {
                bail!("La carte {id} n'a pas de position propre : elle suit sa colonne ou ses extrémités.");
            }
            set(k, json!(x));
        }
    }
    if let Some(w) = given(a, "largeur", 80.0, 2000.0) {
        set("w", json!(w));
    }
    if kind == "task" && let Some(d) = a["fait"].as_bool() {
        set("done", if d { json!(true) } else { Value::Null });
    }
    if kind == "swatch" && !a["hex"].is_null() {
        set("hex", json!(hex(a)?));
    }
    if kind == "link" && let Some(u) = a["url"].as_str() {
        if !markdown::safe_url(u) {
            bail!("Adresse refusée : {u}");
        }
        set("url", json!(u));
    }
    if let Some(col) = a["colonne"].as_str() {
        if items.get(col).is_none_or(|c| c["type"] != "column" || c["del"].is_number()) || matches!(kind, "column" | "line" | "task" | "ink") {
            bail!("La carte {id} ne peut pas aller dans {col}.");
        }
        let last = kids(items, Some(col)).last().map_or(0.0, |(_, v)| num(v, "o"));
        for (k, x) in [("in", json!(col)), ("o", json!(last + 1.0 + n as f64 * 1e-3)), ("x", Value::Null), ("y", Value::Null)] {
            set(k, x);
        }
    }
    if kind == "image" && let Some(svg) = a["svg"].as_str() {
        let c = image_card(core, svg, s(v, "name").trim_end_matches(".svg"))?;
        for k in ["file", "name", "mime", "size", "nw", "nh"] {
            set(k, c[k].clone());
        }
        set("crop", Value::Null);
    }
    let mut meta = vec![];
    if let Some(c) = color(a)? {
        match kind {
            "board" => meta.push(json!({"o": "meta", "k": "color", "v": c})),
            "note" | "column" | "todo" | "doc" | "table" | "task" | "line" => set("color", json!(c)),
            _ => set("strip", json!(c)),
        }
    }
    if let Some(t) = a["titre"].as_str().map(title) {
        match kind {
            "board" => meta.push(json!({"o": "meta", "k": "title", "v": t})),
            "line" => set("label", json!(t)),
            "column" | "todo" | "link" | "swatch" | "doc" | "table" => set("title", json!(t)),
            _ => bail!("Une carte de ce type n'a pas de titre : utilise texte ou legende."),
        }
    }
    if !meta.is_empty() {
        core.claude_may(s(v, "ref"), WRITE)?;
        others.push(json!({"b": v["ref"], "ops": meta}));
    }
    if let Some(t) = a["texte"].as_str() {
        if !matches!(kind, "note" | "doc" | "task") {
            bail!("Une carte de ce type n'a pas de texte : utilise titre ou legende.");
        }
        ops.push(json!({"o": "text", "id": id, "k": "text", "v": markdown::parse(t)}));
    }
    if let Some(t) = a["legende"].as_str() {
        if !matches!(kind, "image" | "link" | "file" | "sketch" | "map") {
            bail!("Une carte de ce type n'a pas de légende.");
        }
        ops.push(json!({"o": "text", "id": id, "k": "cap", "v": markdown::parse(t)}));
    }
    if ops.len() == n && a["couleur"].is_null() && a["titre"].is_null() {
        bail!("Rien à changer sur la carte {id}.");
    }
    Ok(())
}

/// Un plan par carte : le dessin, et tout le reste en légende. La présentation les montre dans l'ordre.
fn storyboard(app: &App, a: &Value) -> Result<Value> {
    let into = a["tableau"].as_str();
    let mut c = writable(app, into.or(a["dans"].as_str()))?;
    let plans = list(&a["plans"]);
    if plans.is_empty() || plans.len() > 100 {
        bail!("Un storyboard a entre 1 et 100 plans.");
    }
    let (sw, sh) = match a["format"].as_str().unwrap_or("16:9") {
        "16:9" => (1600, 900),
        "9:16" => (900, 1600),
        "4:3" => (1600, 1200),
        "1:1" => (1200, 1200),
        "4:5" => (1200, 1500),
        "2.39:1" => (1912, 800),
        f => bail!("Format inconnu : {f}."),
    };
    let name = title(need(a, "titre")?);
    let cols = a["plans_par_ligne"].as_u64().unwrap_or(3).clamp(1, 8) as usize;
    let w = if sh > sw { 240.0 } else { 340.0 };
    let mut d = Draft { items: into.map(|b| c.glance(b)).transpose()?.map(|g| g.1).unwrap_or_default(), ..Default::default() };
    let (x0, mut y) = zone(&d.items).map_or((40, 40.0), |z| (z[0].round() as i64, z[3] + 60.0));
    let mut z = d.items.values().filter_map(|v| v["z"].as_f64()).fold(0.0, f64::max) as i64 + 1;
    if into.is_some() {
        d.add(&new_id(), json!({"type": "note", "color": "transparent", "x": x0, "y": y.round() as i64, "w": 560, "z": z, "text": [[name, {}], ["\n", {"k": "h1"}]]}), None);
        y += 80.0;
    }
    let first = a["premier_numero"].as_u64().unwrap_or(1) as usize;
    for (r, row) in plans.chunks(cols).enumerate() {
        let mut low = 0f64;
        for (i, p) in row.iter().enumerate() {
            let n = first + r * cols + i;
            let mut v = match p["dessin"].as_str().filter(|x| !x.trim().is_empty()) {
                Some(svg) => image_card(&c, svg, &format!("{}{n}", t("Plan "))).map_err(|e| anyhow!("Plan {n} : {e}"))?,
                None => json!({"type": "sketch", "sw": sw, "sh": sh}),
            };
            // Le numéro et les données techniques sur une ligne, puis l'action, le dialogue et le son.
            let tech: Vec<String> = ["cadrage", "mouvement", "duree"].iter().filter_map(|k| p[*k].as_str()).map(title).filter(|t| !t.is_empty()).collect();
            let mut cap = vec![json!([format!("{}{n}", t("Plan ")), {"b": true}])];
            if !tech.is_empty() {
                cap.push(json!([format!("  {}", tech.join(" · ")), {}]));
            }
            cap.push(json!(["\n", {}]));
            if let Some(t) = p["description"].as_str().filter(|t| !t.trim().is_empty()) {
                cap.extend(list(&markdown::parse(t)).to_vec());
            }
            for (k, label) in [("dialogue", t("Dialogue : ")), ("son", t("Son : "))] {
                if let Some(t) = p[k].as_str().map(title).filter(|t| !t.is_empty()) {
                    cap.extend([json!([label, {"b": true}]), json!([t, {"i": true}]), json!(["\n", {}])]);
                }
            }
            let id = new_id();
            for (k, x) in [("cap", json!(cap)), ("w", json!(w as i64)), ("x", json!(x0 + i as i64 * (w as i64 + 30))), ("y", json!(y.round() as i64)), ("z", json!(z))] {
                v[k] = x;
            }
            z += 1;
            d.add(&id, v, None);
            low = low.max(height(&d.items, &id, &d.items[&id], w));
            d.made.push(json!({"id": id, "plan": n}));
        }
        y += low + 30.0;
    }
    let what = format!("A créé un storyboard de {} plan{}", plans.len(), if plans.len() > 1 { "s" } else { "" });
    let (id, made) = match into {
        Some(b) => (b.to_string(), c.claude_draft(b, b, &what, d)?),
        None => c.claude_board(a["dans"].as_str(), &name, json!({"color": "lilas", "icon": "clap"}), &what, d)?,
    };
    text(json!({"tableau": id, "plans": made}))
}
