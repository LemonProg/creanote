//! Les gestes de la personne, à la portée de Claude : réglages d'une carte, tâches datées, tableur, traits,
//! conversion, rangement, déplacement entre tableaux. Mêmes données que l'interface.
use super::{sources::Sources, *};
use chrono::{Datelike, Days, Local, Months, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Timelike, Weekday};
use std::collections::BTreeSet;

pub(super) const REPEATS: [(&str, &str); 6] = [("jour", "d"), ("jour_ouvre", "wd"), ("semaine", "w"), ("deux_semaines", "2w"), ("mois", "m"), ("an", "y")];
const CELLS: [(&str, &str); 6] = [("texte", "text"), ("nombre", "num"), ("monnaie", "cur"), ("pourcentage", "pct"), ("date", "date"), ("case", "check")];
pub(crate) const SHAPES: [&str; 7] = ["trait", "ligne", "fleche", "rectangle", "ellipse", "triangle", "etoile"];

fn one_of<'a>(l: &[(&'a str, &'a str)], v: &str) -> Result<&'a str> {
    l.iter().find(|x| x.0 == v).map(|x| x.1).ok_or_else(|| anyhow!("Valeur inconnue : {v}. Au choix : {}.", l.iter().map(|x| x.0).collect::<Vec<_>>().join(", ")))
}
/// Le nom français d'une valeur enregistrée.
fn named(l: &[(&'static str, &str)], v: &Value) -> Option<&'static str> {
    l.iter().find(|x| v == x.1).map(|x| x.0)
}

// --- Dates ----------------------------------------------------------------------

fn ms(t: NaiveDateTime) -> Result<i64> {
    Local.from_local_datetime(&t).earliest().or_else(|| Local.from_local_datetime(&(t + chrono::Duration::hours(1))).earliest()).map(|t| t.timestamp_millis()).ok_or_else(|| anyhow!("Date inconnue."))
}
fn local(t: i64) -> Option<NaiveDateTime> {
    Local.timestamp_millis_opt(t).single().map(|t| t.naive_local())
}
fn when(t: &str) -> Result<i64> {
    let t = t.trim();
    let day = |t| NaiveDate::parse_from_str(t, "%Y-%m-%d").map(|d| d.and_time(NaiveTime::MIN));
    let at = day(t).or_else(|_| NaiveDateTime::parse_from_str(t, "%Y-%m-%dT%H:%M")).or_else(|_| NaiveDateTime::parse_from_str(t, "%Y-%m-%dT%H:%M:%S"));
    ms(at.map_err(|_| anyhow!("Une date s'écrit 2026-12-31 ou 2026-12-31T14:30."))?)
}
pub(super) fn said(t: i64) -> Value {
    local(t).map_or(Value::Null, |d| json!(d.format(if d.time() == NaiveTime::MIN { "%Y-%m-%d" } else { "%Y-%m-%dT%H:%M" }).to_string()))
}
/// Une échéance sans heure se rappelle à 9 h.
fn reminder_base(due: i64) -> i64 {
    local(due).filter(|d| d.time().num_seconds_from_midnight() < 60).and_then(|d| ms(d.date().and_hms_opt(9, 0, 0)?).ok()).unwrap_or(due)
}
/// Prochaine échéance, jamais dans le passé. Même règle que l'interface (repeat.ts).
fn next_due(due: i64, rep: &str, today: NaiveDate) -> Result<i64> {
    let from = local(due).ok_or_else(|| anyhow!("Date inconnue."))?;
    let day = from.date();
    for n in 1..100_000u32 {
        let d = match rep {
            "m" => day.checked_add_months(Months::new(n)),
            "y" => day.checked_add_months(Months::new(12 * n)),
            _ => day.checked_add_days(Days::new(n as u64 * match rep { "w" => 7, "2w" => 14, _ => 1 })),
        };
        let Some(d) = d else { break };
        if d >= today && !(rep == "wd" && matches!(d.weekday(), Weekday::Sat | Weekday::Sun)) {
            return ms(d.and_time(from.time()));
        }
    }
    bail!("Date inconnue.")
}

// --- Réglages d'une carte -------------------------------------------------------

/// Champs acceptés pour une carte neuve comme pour une carte à changer.
pub(super) const COMMON: [&str; 25] = [
    "couleur", "bande", "etiquettes", "reaction", "verrouillee", "groupe", "echeance", "rappel", "repetition", "assigne", "retrait", "repliee", "apercu", "format",
    "hauteur", "rotation", "recadrage", "epaisseur", "fleche", "double_fleche", "pointilles", "courbe", "vignette", "fait", "largeur",
];
pub(super) fn known(a: &Value, more: &[&str]) -> Result<()> {
    match a.as_object().into_iter().flatten().map(|x| x.0.as_str()).find(|k| !COMMON.contains(k) && !more.contains(k)) {
        Some(k) => bail!("Champ inconnu : {k}."),
        None => Ok(()),
    }
}

/// Traduit les réglages demandés en valeurs de la carte. `v` : ce qu'elle est déjà, `kind` son type.
pub(super) fn settings(src: &Sources, kind: &str, v: &Value, a: &Value) -> Result<Vec<(String, Value)>> {
    let mut out: Vec<(String, Value)> = vec![];
    let mut set = |k: &str, x: Value| out.push((k.into(), x));
    let given_ = |k: &str| !a[k].is_null();
    let only = |k: &str, kinds: &[&str]| -> Result<bool> {
        if a.get(k).is_none_or(Value::is_null) {
            return Ok(false);
        }
        if !kinds.contains(&kind) {
            bail!("« {k} » ne convient pas à ce type de carte.");
        }
        Ok(true)
    };
    let flag = |k: &str| if a[k] == true { json!(true) } else { Value::Null };

    if let Some(c) = a["couleur"].as_str().filter(|_| kind != "board") {
        let paper = matches!(kind, "note" | "column" | "todo" | "doc" | "table" | "task" | "line" | "comment");
        let c = match c {
            "aucune" => Value::Null,
            "transparent" if paper && kind != "line" => json!("transparent"),
            _ => json!(color(a)?),
        };
        set(if paper { "color" } else { "strip" }, c);
    }
    if let Some(c) = a["bande"].as_str() {
        set("strip", if c == "aucune" { Value::Null } else { json!(color(&json!({"couleur": c}))?) });
    }
    if a["etiquettes"].is_array() {
        if kind == "line" {
            bail!("« etiquettes » ne convient pas à ce type de carte.");
        }
        let want: Vec<&Value> = list(&a["etiquettes"]).iter().filter_map(|n| src.labels.get(&title(n.as_str()?).to_lowercase())).collect();
        for (k, l) in v.as_object().into_iter().flatten().filter(|(k, _)| k.starts_with("l:")) {
            // Celle d'un collaborateur porte un autre identifiant : le même nom suffit à la garder.
            if !want.iter().any(|w| s(w, "name").to_lowercase() == s(l, "n").to_lowercase()) {
                set(k, Value::Null);
            }
        }
        for w in want {
            let here = v.as_object().into_iter().flatten().any(|(k, l)| k.starts_with("l:") && s(l, "n").to_lowercase() == s(w, "name").to_lowercase());
            if !here {
                set(&format!("l:{}", s(w, "id")), json!({"n": w["name"], "c": w["color"]}));
            }
        }
    }
    if let Some(e) = a["reaction"].as_str().map(str::trim) {
        if e.is_empty() || e.chars().count() > 8 || e.contains(':') || e.chars().any(|c| c.is_ascii() || c.is_alphabetic() || c.is_whitespace()) {
            bail!("Une réaction est un seul emoji.");
        }
        set(&format!("e:{e}:{}", src.me), json!(true));
    }
    if given_("verrouillee") {
        set("lock", flag("verrouillee"));
    }
    if let Some(g) = a["groupe"].as_str() {
        if kind == "line" || !v["in"].is_null() {
            bail!("Seules des cartes posées directement sur le tableau se groupent.");
        }
        set("grp", src.groups.get(g.trim()).map_or(Value::Null, |g| json!(g)));
    }

    // Tâches
    let due = match a.get("echeance") {
        None => v["due"].as_i64(),
        Some(_) if !matches!(kind, "task" | "todo" | "note" | "doc") => bail!("« echeance » ne convient pas à ce type de carte."),
        Some(Value::String(t)) if !t.trim().is_empty() => {
            let t = when(t)?;
            set("due", json!(t));
            if let (Some(old), Some(r), false) = (v["due"].as_i64(), v["remind"].as_i64(), given_("rappel")) {
                set("remind", json!(reminder_base(t) - (reminder_base(old) - r)));
            }
            Some(t)
        }
        Some(_) => {
            for k in ["due", "remind", "rep"] {
                set(k, Value::Null);
            }
            None
        }
    };
    if let Some(r) = a.get("rappel") {
        set("remind", match r.as_f64() {
            None => Value::Null,
            Some(m) => json!(reminder_base(due.ok_or_else(|| anyhow!("Un rappel ou une répétition demande une échéance."))?) - (m.clamp(0.0, 525_600.0) * 60_000.0) as i64),
        });
    }
    if let Some(r) = a.get("repetition") {
        let r = r.as_str().filter(|r| *r != "aucune");
        if r.is_some() && due.is_none() {
            bail!("Un rappel ou une répétition demande une échéance.");
        }
        if r.is_some() && kind != "task" {
            bail!("« repetition » ne convient pas à ce type de carte.");
        }
        set("rep", r.map(|r| one_of(&REPEATS, r)).transpose()?.map_or(Value::Null, |r| json!(r)));
    }
    if let Some(w) = a.get("assigne") {
        only("assigne", &["task"])?;
        let who = match w.as_str().map(|w| w.trim().to_lowercase()).filter(|w| !w.is_empty()) {
            None => Value::Null,
            Some(w) if w == "moi" => json!(src.me),
            Some(w) => {
                let mut l = src.people.iter().filter(|(_, p)| s(p, "name").to_lowercase() == w);
                match (l.next(), l.next()) {
                    (Some((id, _)), None) => json!(id),
                    _ => bail!("Personne introuvable dans ce projet : {w}. Au choix : {}.", src.people.iter().map(|p| s(&p.1, "name")).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(", ")),
                }
            }
        };
        set("who", who);
    }
    if only("retrait", &["task"])? {
        set("ind", given(a, "retrait", 0.0, 5.0).filter(|n| *n > 0).map_or(Value::Null, |n| json!(n)));
    }

    // Aspect
    if only("repliee", &["column"])? {
        set("fold", flag("repliee"));
    }
    if kind == "doc" && given_("apercu") {
        set("view", if a["apercu"] == true { json!("card") } else { Value::Null });
    }
    if only("format", &["swatch"])? {
        set("fmt", json!(one_of(&[("hex", "hex"), ("rgb", "rgb"), ("hsl", "hsl"), ("masque", "none")], s(a, "format"))?));
    }
    if only("hauteur", &["swatch"])? {
        set("h", json!(given(a, "hauteur", 40.0, 2000.0)));
    }
    if only("rotation", &["image"])? {
        let r = given(a, "rotation", -3600.0, 3600.0).unwrap_or(0).rem_euclid(360);
        if r % 90 != 0 {
            bail!("Une image pivote par quarts de tour : 0, 90, 180 ou 270.");
        }
        set("rot", if r == 0 { Value::Null } else { json!(r) });
    }
    if kind == "image" && let Some(c) = a.get("recadrage") {
        if c.is_null() || c == false {
            set("crop", Value::Null);
        } else {
            let p = |k: &str, d: f64| c[k].as_f64().unwrap_or(d) / 100.0;
            let (x, y) = (p("x", 0.0).clamp(0.0, 0.95), p("y", 0.0).clamp(0.0, 0.95));
            let (w, h) = (p("largeur", 100.0).clamp(0.05, 1.0 - x), p("hauteur", 100.0).clamp(0.05, 1.0 - y));
            set("crop", if w > 0.995 && h > 0.995 { Value::Null } else { json!({"x": x, "y": y, "w": w, "h": h}) });
        }
    }
    if only("vignette", &["file", "link"])? {
        let t = s(a, "vignette");
        set("prev", if t.trim().is_empty() { Value::Null } else { src.file(t, true)?["file"].clone() });
    }

    // Lignes
    let line = ["line"];
    if only("epaisseur", &line)? {
        set("weight", json!(match given(a, "epaisseur", 1.0, 4.0) { Some(1) => 1, Some(3) => 4, Some(4) => 7, _ => 2 }));
    }
    if only("fleche", &line)? {
        set("ha", if a["fleche"] == false { json!(false) } else { Value::Null });
    }
    if only("double_fleche", &line)? {
        set("hb", flag("double_fleche"));
    }
    if only("pointilles", &line)? {
        set("dash", flag("pointilles"));
    }
    if only("courbe", &line)? {
        set("cx", json!(num(&a["courbe"], "x").clamp(-1e4, 1e4)));
        set("cy", json!(num(&a["courbe"], "y").clamp(-1e4, 1e4)));
    }
    Ok(out)
}

/// Ce que `settings` sait changer, relu par Claude.
pub(super) fn tell(core: &Core, people: &[(String, Value)], v: &Value, o: &mut Map<String, Value>) {
    let mut put = |k: &str, x: Value| {
        if !x.is_null() {
            o.insert(k.into(), x);
        }
    };
    if let Some(t) = v["due"].as_i64() {
        put("echeance", said(t));
        put("rappel", v["remind"].as_i64().map_or(Value::Null, |r| json!((reminder_base(t) - r) / 60_000)));
        put("repetition", json!(named(&REPEATS, &v["rep"])));
    }
    if let Some(w) = v["who"].as_str() {
        put("assigne", people.iter().find(|p| p.0 == w).map_or(json!("?"), |p| if p.0 == core.me { json!("moi") } else { p.1["name"].clone() }));
    }
    for (k, n) in [("strip", "bande"), ("grp", "groupe"), ("ind", "retrait"), ("rot", "rotation"), ("fold", "repliee"), ("desc", "description")] {
        put(n, v[k].clone());
    }
    if v["nw"].is_number() {
        put("dimensions", json!(format!("{}x{}", num(v, "nw"), num(v, "nh"))));
    }
    if v["crop"].is_object() {
        put("recadree", json!(true));
    }
    let mine = v.as_object().into_iter().flatten().map(|x| x.0.as_str());
    let faces: BTreeSet<&str> = mine.clone().filter_map(|k| k.strip_prefix("e:")?.split(':').next()).collect();
    if !faces.is_empty() {
        put("reactions", json!(faces));
    }
    let n = mine.filter(|k| k.starts_with("s:")).count();
    if n > 0 {
        put("traits", json!(n));
    }
}

/// Cocher une tâche qui se répète prépare la suivante, comme d'un clic.
pub(super) fn finish(items: &Items, id: &str, v: &Value, done: bool, ops: &mut Vec<Value>) -> Result<()> {
    ops.push(json!({"o": "set", "id": id, "k": "done", "v": if done { json!(true) } else { Value::Null }}));
    let (Some(rep), Some(due), true) = (v["rep"].as_str(), v["due"].as_i64(), done && v["done"] != true) else { return Ok(()) };
    let next = next_due(due, rep, Local::now().date_naive())?;
    let mut again = v.clone();
    let o = again.as_object_mut().unwrap();
    o.retain(|k, _| k != "done" && !k.starts_with("e:"));
    o.insert("o".into(), json!(rank(items, s(v, "in"), Some(place(items, s(v, "in"), id) + 1))));
    o.insert("due".into(), json!(next));
    if let Some(r) = v["remind"].as_i64() {
        o.insert("remind".into(), json!(r + next - due));
    }
    ops.push(json!({"o": "set", "id": id, "k": "rep", "v": null}));
    ops.push(json!({"o": "new", "id": new_id(), "v": again}));
    Ok(())
}
fn place(items: &Items, parent: &str, id: &str) -> usize {
    kids(items, Some(parent)).iter().position(|k| k.0 == id).map_or(0, |i| i + 1)
}
/// Ordre à donner pour être le `at`-ième d'une colonne (à partir de 1), ou le dernier.
pub(super) fn rank(items: &Items, parent: &str, at: Option<usize>) -> f64 {
    let l: Vec<f64> = kids(items, Some(parent)).iter().map(|k| num(k.1, "o")).collect();
    match at.map(|a| a.max(1) - 1).filter(|a| *a < l.len()) {
        None => l.last().map_or(1.0, |o| o + 1.0),
        Some(0) => l[0] - 1.0,
        Some(a) => (l[a - 1] + l[a]) / 2.0,
    }
}

// --- Conversion -----------------------------------------------------------------

/// Passe d'une note à un document ou à une liste de tâches, et l'inverse. Rend l'identifiant de la carte obtenue.
pub(super) fn convert(core: &Core, items: &Items, id: &str, v: &Value, to: &str, ops: &mut Vec<Value>) -> Result<String> {
    let mut set = |k: &str, x: Value| ops.push(json!({"o": "set", "id": id, "k": k, "v": x}));
    let blocks = crate::export::blocks(&v["text"]["d"]);
    let clean = |a: &Value| {
        let mut a = a.clone();
        if let Some(o) = a.as_object_mut() {
            o.remove("cm");
        }
        a
    };
    let keep = |t: &str| {
        let mut n = json!({"type": t});
        for k in ["x", "y", "z", "w", "in", "o", "color", "strip", "grp"] {
            if !v[k].is_null() {
                n[k] = v[k].clone();
            }
        }
        n
    };
    let fresh = new_id();
    let mut made = vec![];
    match (s(v, "type"), to) {
        ("note", "document") => {
            let first: String = plain(&v["text"]["d"]).lines().next().unwrap_or("").chars().take(60).collect();
            for (k, x) in [("type", json!("doc")), ("title", json!(first)), ("w", Value::Null), ("sync", Value::Null)] {
                set(k, x);
            }
            return Ok(id.into());
        }
        ("doc", "note") => {
            for (k, x) in [("type", json!("note")), ("title", Value::Null), ("view", Value::Null), ("w", Value::Null)] {
                set(k, x);
            }
            return Ok(id.into());
        }
        ("note", "taches") if v["sync"].is_null() => {
            let mut l: Vec<_> = blocks.iter().filter(|b| b.runs.iter().any(|r| !r.0.trim().is_empty())).collect();
            if l.is_empty() {
                bail!("Cette note est vide.");
            }
            let mut n = keep("todo");
            if l.len() > 1 && matches!(l[0].kind.as_str(), "h1" | "h2") {
                n["title"] = json!(l.remove(0).runs.iter().map(|r| r.0.as_str()).collect::<String>());
            }
            made.push((fresh.clone(), n));
            for (i, b) in l.iter().enumerate() {
                let mut d: Vec<Value> = b.runs.iter().map(|r| json!([r.0, clean(&r.1)])).collect();
                d.push(json!(["\n", {}]));
                let mut t = json!({"type": "task", "in": fresh, "o": i + 1, "text": {"d": d}});
                if b.done {
                    t["done"] = json!(true);
                }
                if b.indent > 0 {
                    t["ind"] = json!(b.indent.min(5));
                }
                made.push((new_id(), t));
            }
        }
        ("todo", "note") => {
            let mut d = v["title"].as_str().filter(|t| !t.is_empty()).map_or(vec![], |t| vec![json!([t, {}]), json!(["\n", {"k": "h2"}])]);
            for (_, t) in kids(items, Some(id)) {
                for b in crate::export::blocks(&t["text"]["d"]) {
                    d.extend(b.runs.iter().map(|r| json!([r.0, clean(&r.1)])));
                }
                let mut a = json!({"k": "check"});
                if t["done"] == true {
                    a["dn"] = json!(true);
                }
                if t["ind"].is_number() {
                    a["in"] = t["ind"].clone();
                }
                d.push(json!(["\n", a]));
            }
            if d.is_empty() {
                bail!("Cette liste est vide.");
            }
            let mut n = keep("note");
            n["text"] = json!({"d": d});
            made.push((fresh.clone(), n));
        }
        _ => bail!("Une note devient un document ou une liste de tâches, et l'inverse. Rien d'autre ne se convertit."),
    }
    ops.extend(made.into_iter().map(|(i, v)| json!({"o": "new", "id": i, "v": v})));
    // Lignes et commentaires suivent la nouvelle carte.
    for (i, x) in items.iter().filter(|x| !x.1["del"].is_number()) {
        for e in ["a", "b"].iter().filter(|e| x["type"] == "line" && x[**e]["id"] == *id) {
            let mut end = x[*e].clone();
            end["id"] = json!(fresh);
            ops.push(json!({"o": "set", "id": i, "k": e, "v": end}));
        }
        if x["on"] == *id {
            ops.push(json!({"o": "set", "id": i, "k": "on", "v": fresh}));
        }
    }
    ops.extend(bin(&core.me, id));
    Ok(fresh)
}
pub(super) fn bin(me: &str, id: &str) -> [Value; 2] {
    [json!({"o": "set", "id": id, "k": "del", "v": now()}), json!({"o": "set", "id": id, "k": "delBy", "v": me})]
}

// --- Tableur --------------------------------------------------------------------

fn axis(v: &Map<String, Value>, p: &str) -> Vec<String> {
    let mut l: Vec<_> = v.iter().filter(|(k, _)| k.starts_with(p)).map(|(k, x)| (num(x, "o"), k.clone())).collect();
    l.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    l.into_iter().map(|x| x.1).collect()
}
/// « B » donne 1, « AA » donne 26.
fn column(t: &str) -> Option<usize> {
    let t = t.trim().to_ascii_uppercase();
    (!t.is_empty() && t.len() < 3 && t.bytes().all(|b| b.is_ascii_uppercase())).then(|| t.bytes().fold(0, |n, b| n * 26 + (b - b'A') as usize + 1) - 1)
}
/// La ligne ou la colonne visée par `{"ligne": 3}` ou `{"colonne": "B"}`, à partir de zéro.
fn aim(x: &Value) -> Result<(&'static str, usize)> {
    let row = x["ligne"].as_u64().filter(|n| *n > 0).map(|n| ("r:", n as usize - 1));
    row.or_else(|| Some(("k:", column(x["colonne"].as_str()?)?))).ok_or_else(|| anyhow!("Précise une ligne (à partir de 1) ou une colonne (A, B…)."))
}
pub(super) fn sheet(id: &str, v: &Value, a: &Value) -> Result<Vec<Value>> {
    let old = v.as_object().unwrap();
    let mut t = old.clone();
    let fresh = |p: &str| format!("{p}{}", &new_id()[..8]);
    let new_axis = |p: &str, o: f64| if p == "k:" { json!({"o": o, "w": 120}) } else { json!({"o": o}) };
    // De la fin vers le début : chaque numéro désigne la ligne telle que Claude l'a lue.
    let mut gone = list(&a["supprimer"]).iter().map(aim).collect::<Result<Vec<_>>>()?;
    gone.sort_by(|a, b| b.1.cmp(&a.1));
    gone.dedup();
    for (p, n) in gone {
        let l = axis(&t, p);
        let k = l.get(n).ok_or_else(|| anyhow!("Cette ligne ou cette colonne n'existe pas."))?;
        if l.len() < 2 {
            bail!("Il faut garder au moins une ligne et une colonne.");
        }
        let part = if p == "r:" { 1 } else { 2 };
        t.retain(|c, _| c != k && !(c.starts_with("c:") && c.split(':').nth(part) == Some(&k[2..])));
    }
    for x in list(&a["inserer"]) {
        let (p, n) = aim(x)?;
        let l = axis(&t, p);
        let o = |i: usize| num(&t[&l[i]], "o");
        let at = match n {
            0 => o(0) - 1.0,
            n if n < l.len() => (o(n - 1) + o(n)) / 2.0,
            _ => o(l.len() - 1) + 1.0,
        };
        t.insert(fresh(p), new_axis(p, at));
    }
    for x in list(&a["largeurs"]) {
        let ("k:", n) = aim(x)? else { bail!("Seule une colonne a une largeur.") };
        let k = axis(&t, "k:").get(n).cloned().ok_or_else(|| anyhow!("Cette ligne ou cette colonne n'existe pas."))?;
        t.get_mut(&k).unwrap()["w"] = json!(given(x, "largeur", 40.0, 700.0).unwrap_or(120));
    }
    for x in list(&a["cellules"]) {
        let name = need(x, "case")?;
        let cut = name.find(|c: char| c.is_ascii_digit()).unwrap_or(name.len());
        let at = column(&name[..cut]).zip(name[cut..].parse::<usize>().ok().filter(|n| *n > 0));
        let (c, r) = at.filter(|(c, r)| *c < 40 && *r <= 400).ok_or_else(|| anyhow!("Case inconnue : {name}. Exemple : B2."))?;
        for (p, n) in [("r:", r - 1), ("k:", c)] {
            while axis(&t, p).len() <= n {
                let o = axis(&t, p).last().map_or(0.0, |k| num(&t[k], "o") + 1.0);
                t.insert(fresh(p), new_axis(p, o));
            }
        }
        let k = format!("c:{}:{}", &axis(&t, "r:")[r - 1][2..], &axis(&t, "k:")[c][2..]);
        let mut cell = t.get(&k).and_then(Value::as_object).cloned().unwrap_or_default();
        let mut put = |k: &str, v: Value| if v.is_null() { cell.remove(k) } else { cell.insert(k.into(), v) };
        if let Some(w) = x["type"].as_str() {
            put("t", if w == "auto" { Value::Null } else { json!(one_of(&CELLS, w)?) });
        }
        match &x["valeur"] {
            Value::Null => {}
            Value::Bool(b) => drop(put("v", json!(if *b { "1" } else { "" }))),
            Value::String(t) => drop(put("v", json!(t))),
            n => drop(put("v", json!(n.to_string()))),
        }
        if let Some(b) = x["gras"].as_bool() {
            put("b", if b { json!(1) } else { Value::Null });
        }
        if let Some(f) = x["fond"].as_str() {
            put("bg", if f == "aucune" { Value::Null } else { json!(color(&json!({"couleur": f}))?) });
        }
        if let Some(al) = x["alignement"].as_str() {
            put("al", json!(one_of(&[("gauche", "left"), ("centre", "center"), ("droite", "right")], al)?));
        }
        if cell.iter().all(|(k, v)| k == "v" && v == "") {
            t.remove(&k);
        } else {
            t.insert(k, Value::Object(cell));
        }
    }
    if axis(&t, "r:").len() > 400 || axis(&t, "k:").len() > 40 {
        bail!("Un tableur a entre 1 et 400 lignes, et entre 1 et 40 colonnes.");
    }
    let keys: BTreeSet<&String> = old.keys().chain(t.keys()).collect();
    let null = Value::Null;
    let ops: Vec<Value> = keys.into_iter().filter(|k| !same(old.get(*k).unwrap_or(&null), t.get(*k).unwrap_or(&null))).map(|k| json!({"o": "set", "id": id, "k": k, "v": t.get(k)})).collect();
    if ops.is_empty() {
        bail!("Rien à changer dans ce tableur.");
    }
    Ok(ops)
}

// --- Traits et formes -----------------------------------------------------------

/// Contour d'une forme tirée d'un coin à l'autre. Mêmes points que l'interface (draw.ts).
fn outline(kind: &str, a: [f64; 2], b: [f64; 2], w: f64) -> Vec<[f64; 2]> {
    use std::f64::consts::PI;
    if matches!(kind, "ligne" | "fleche") {
        let (r, len) = ((b[1] - a[1]).atan2(b[0] - a[0]), (b[0] - a[0]).hypot(b[1] - a[1]));
        if kind == "ligne" {
            return vec![a, b];
        }
        let n = (w * 3.0 + 6.0).min(len * 0.6);
        let wing = |x: f64| [b[0] - (r + x).cos() * n, b[1] - (r + x).sin() * n];
        return vec![a, b, wing(0.5), b, wing(-0.5)];
    }
    let ring = |n: usize, r: &dyn Fn(usize) -> f64| -> Vec<[f64; 2]> {
        (0..=n).map(|i| (i as f64 / n as f64 * 2.0 * PI - PI / 2.0, r(i))).map(|(t, r)| [0.5 + r * t.cos(), 0.5 + r * t.sin()]).collect()
    };
    let mut l = match kind {
        "rectangle" => vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]],
        "triangle" => vec![[0.5, 0.0], [1.0, 1.0], [0.0, 1.0], [0.5, 0.0]],
        "ellipse" => ring(32, &|_| 0.5),
        _ => ring(10, &|i| if i % 2 == 1 { 0.2 } else { 0.5 }),
    };
    if kind == "etoile" {
        for i in 0..2 {
            let (lo, hi) = l.iter().fold((f64::MAX, f64::MIN), |m, p| (m.0.min(p[i]), m.1.max(p[i])));
            l.iter_mut().for_each(|p| p[i] = (p[i] - lo) / (hi - lo));
        }
    }
    let (x, y) = (a[0].min(b[0]), a[1].min(b[1]));
    l.iter().map(|p| [x + p[0] * (b[0] - a[0]).abs(), y + p[1] * (b[1] - a[1]).abs()]).collect()
}
struct Trait {
    points: Vec<[f64; 2]>,
    w: f64,
    v: Value,
}
/// `scale` : de l'unité de Claude à celle du dessin, en largeur puis en hauteur.
fn strokes(l: &[Value], scale: [f64; 2], pen: f64) -> Result<Vec<Trait>> {
    let base = now();
    let kinds = [("ligne", "line"), ("fleche", "arrow"), ("rectangle", "rect"), ("ellipse", "oval"), ("triangle", "tri"), ("etoile", "star")];
    l.iter()
        .enumerate()
        .map(|(i, x)| {
            let kind = x["forme"].as_str().unwrap_or("trait");
            if !SHAPES.contains(&kind) {
                bail!("Forme inconnue : {kind}. Au choix : {}.", SHAPES.join(", "));
            }
            let pts: Vec<[f64; 2]> = list(&x["points"]).iter().filter_map(|p| Some([p[0].as_f64()?.clamp(-1e5, 1e5) * scale[0], p[1].as_f64()?.clamp(-1e5, 1e5) * scale[1]])).collect();
            if pts.len() < 2 || pts.len() > 2000 {
                bail!("Il faut au moins deux points : [[x, y], [x, y]].");
            }
            let c = match x["couleur"].as_str().unwrap_or("encre") {
                "encre" => "encre".to_string(),
                c => hex(&json!({"hex": c}))?,
            };
            let w = [3.0, 6.0, 12.0, 24.0][given(x, "epaisseur", 1.0, 4.0).unwrap_or(2) as usize - 1] * pen;
            let points = if kind == "trait" { pts } else { outline(kind, pts[0], pts[pts.len() - 1], w) };
            let mut v = json!({"c": c, "w": w, "t": base + i as i64});
            if kind != "trait" {
                v["k"] = json!(kinds.iter().find(|k| k.0 == kind).unwrap().1);
            }
            if x["pleine"] == true && !matches!(kind, "trait" | "ligne" | "fleche") {
                v["f"] = json!(true);
            }
            Ok(Trait { points, w, v })
        })
        .collect()
}
impl Trait {
    fn done(self, dx: f64, dy: f64) -> (String, Value) {
        let p: Vec<String> = self.points.iter().map(|p| format!("{},{},0.5", ((p[0] - dx) * 10.0).round(), ((p[1] - dy) * 10.0).round())).collect();
        let mut v = self.v;
        v["p"] = json!(p.join(";"));
        (format!("s:{}", &new_id()[..8]), v)
    }
}
/// Traits posés sur une image ou un croquis, en pourcentages de sa largeur et de sa hauteur.
pub(super) fn mark(id: &str, v: &Value, a: &Value) -> Result<Vec<Value>> {
    let (w, h) = match s(v, "type") {
        "sketch" => (v["sw"].as_f64().unwrap_or(1000.0), v["sh"].as_f64().unwrap_or(700.0)),
        "image" => {
            let (w, h) = (v["nw"].as_f64().unwrap_or(4.0).max(1.0), v["nh"].as_f64().unwrap_or(3.0).max(1.0));
            (1000.0, 1000.0 * if num(v, "rot") % 180.0 == 0.0 { h / w } else { w / h })
        }
        _ => bail!("On dessine sur une image, sur un croquis, ou directement sur le tableau."),
    };
    let mut ops = vec![];
    if a["effacer"] == true {
        ops.extend(v.as_object().into_iter().flatten().filter(|(k, _)| k.starts_with("s:")).map(|(k, _)| json!({"o": "set", "id": id, "k": k, "v": null})));
    }
    ops.extend(strokes(list(&a["traits"]), [w / 100.0, h / 100.0], 1.4)?.into_iter().map(|t| t.done(0.0, 0.0)).map(|(k, v)| json!({"o": "set", "id": id, "k": k, "v": v})));
    if ops.is_empty() {
        bail!("Aucun trait à dessiner.");
    }
    Ok(ops)
}
/// Traits posés sur le tableau lui-même, aux positions du tableau.
pub(super) fn ink(a: &Value) -> Result<Value> {
    let l = strokes(list(&a["traits"]), [1.0, 1.0], 1.0)?;
    if l.is_empty() {
        bail!("Aucun trait à dessiner.");
    }
    let pad = l.iter().map(|t| t.w).fold(0.0, f64::max);
    let all = || l.iter().flat_map(|t| &t.points);
    let edge = |i: usize| all().fold((f64::MAX, f64::MIN), |m, p| (m.0.min(p[i]), m.1.max(p[i])));
    let ((x0, x1), (y0, y1)) = (edge(0), edge(1));
    let (x, y, w, h) = ((x0 - pad).floor(), (y0 - pad).floor(), x1 - x0 + 2.0 * pad, y1 - y0 + 2.0 * pad);
    let mut v = json!({"type": "ink", "x": x as i64, "y": y as i64, "w": w.round() as i64, "sw": w, "sh": h});
    for t in l {
        let (k, t) = t.done(x, y);
        v[k] = t;
    }
    Ok(v)
}

// --- Rangement ------------------------------------------------------------------

pub(crate) const LAYOUTS: [&str; 12] = ["grille", "rangee", "gauche", "centre", "droite", "haut", "milieu", "bas", "repartir_largeur", "repartir_hauteur", "colonne", "relier"];
/// Aligne, répartit, réunit en colonne ou relie. Les hauteurs sont estimées, comme pour poser de nouvelles cartes.
pub(super) fn arrange(items: &Items, ids: &[String], how: &str, a: &Value) -> Result<Vec<Value>> {
    let mut l: Vec<(&String, [f64; 4])> = vec![];
    for id in ids {
        let v = editable(items, id)?;
        if s(v, "type") == "line" || !v["in"].is_null() {
            bail!("La carte {id} n'est pas posée directement sur le tableau : elle ne se range pas ainsi.");
        }
        let w = width(v);
        l.push((id, [num(v, "x"), num(v, "y"), w, height(items, id, v, w)]));
    }
    if l.len() < 2 && how != "colonne" {
        bail!("Il faut au moins deux cartes à ranger.");
    }
    let edge = |i: usize| l.iter().fold((f64::MAX, f64::MIN), |m, (_, r)| (m.0.min(r[i]), m.1.max(r[i] + r[i + 2])));
    let ((x0, x1), (y0, y1)) = (edge(0), edge(1));
    let set = |id: &str, k: &str, n: f64| json!({"o": "set", "id": id, "k": k, "v": n.round() as i64});
    l.sort_by(|(_, a), (_, b)| (a[1] / 80.0).floor().total_cmp(&(b[1] / 80.0).floor()).then(a[0].total_cmp(&b[0])));
    let gap = a["espace"].as_f64().unwrap_or(20.0).clamp(0.0, 1000.0);
    let mut ops = vec![];
    match how {
        "grille" => {
            let cols = given(a, "par_ligne", 1.0, 40.0).map_or_else(|| (l.len() as f64).sqrt().ceil() as usize, |n| n as usize);
            let w = l.iter().map(|x| x.1[2]).fold(0.0, f64::max);
            let mut low = vec![y0; cols];
            for (id, r) in &l {
                let c = (0..cols).min_by(|a, b| low[*a].total_cmp(&low[*b])).unwrap();
                ops.extend([set(id, "x", x0 + c as f64 * (w + gap)), set(id, "y", low[c])]);
                low[c] += r[3] + gap;
            }
        }
        "rangee" => {
            l.sort_by(|a, b| a.1[0].total_cmp(&b.1[0]));
            let mut x = x0;
            for (id, r) in &l {
                ops.extend([set(id, "x", x), set(id, "y", y0)]);
                x += r[2] + gap;
            }
        }
        "repartir_largeur" | "repartir_hauteur" => {
            let (k, i, from, to) = if how == "repartir_largeur" { ("x", 0, x0, x1) } else { ("y", 1, y0, y1) };
            l.sort_by(|a, b| a.1[i].total_cmp(&b.1[i]));
            let gap = (to - from - l.iter().map(|x| x.1[i + 2]).sum::<f64>()) / (l.len() - 1) as f64;
            let mut at = from;
            for (id, r) in &l {
                ops.push(set(id, k, at));
                at += r[i + 2] + gap;
            }
        }
        "colonne" => {
            let col = new_id();
            ops.push(json!({"o": "new", "id": col, "v": {"type": "column", "title": a["titre"].as_str().map(title).unwrap_or_default(), "x": x0.round() as i64, "y": y0.round() as i64, "z": top(items)}}));
            for (n, (id, _)) in l.iter().enumerate() {
                if matches!(s(&items[*id], "type"), "column" | "ink") {
                    bail!("La carte {id} ne peut pas aller dans {col}.");
                }
                for (k, x) in [("in", json!(col)), ("o", json!(n + 1)), ("x", Value::Null), ("y", Value::Null), ("grp", Value::Null)] {
                    ops.push(json!({"o": "set", "id": id, "k": k, "v": x}));
                }
            }
        }
        "relier" => ops.extend(ids.windows(2).map(|p| json!({"o": "new", "id": new_id(), "v": {"type": "line", "a": {"id": p[0], "x": 0, "y": 0}, "b": {"id": p[1], "x": 0, "y": 0}}}))),
        _ => {
            for (id, r) in &l {
                ops.push(match how {
                    "gauche" => set(id, "x", x0),
                    "centre" => set(id, "x", x0 + (x1 - x0 - r[2]) / 2.0),
                    "droite" => set(id, "x", x1 - r[2]),
                    "haut" => set(id, "y", y0),
                    "milieu" => set(id, "y", y0 + (y1 - y0 - r[3]) / 2.0),
                    "bas" => set(id, "y", y1 - r[3]),
                    _ => bail!("Rangement inconnu : {how}. Au choix : {}.", LAYOUTS.join(", ")),
                });
            }
        }
    }
    Ok(ops)
}
/// Au-dessus de tout le reste.
pub(super) fn top(items: &Items) -> i64 {
    items.values().filter_map(|v| v["z"].as_f64()).fold(0.0, f64::max) as i64 + 1
}

// --- D'un tableau à l'autre -----------------------------------------------------

impl Core {
    /// Claude peut lire ce tableau et tout ce qu'il contient.
    pub(super) fn claude_whole(&self, id: &str) -> Result<()> {
        let (mut stack, mut seen) = (vec![id.to_string()], BTreeSet::new());
        while let Some(b) = stack.pop() {
            if !seen.insert(b.clone()) {
                continue;
            }
            let (l, _) = self.claude_level(&b)?;
            let gone: bool = self.store.db.query_row("SELECT trashed FROM boards WHERE id=?", [&b], |r| r.get(0)).optional()?.unwrap_or(true);
            if l < READ && (!gone || b == id) {
                bail!("Ce tableau en contient un auquel tu n'as pas accès : il ne peut pas être copié ni archivé en entier.");
            }
            if !gone {
                stack.extend(self.children(&b)?);
            }
        }
        Ok(())
    }

    /// Copie ou déplace des cartes. Rend les cartes obtenues, avec leur contenu.
    pub(super) fn claude_move(&mut self, a: &Value) -> Result<Value> {
        let from = need(a, "tableau")?;
        let to = a["vers"].as_str().unwrap_or(from);
        let copy = a["copier"] == true;
        self.claude_may(from, if copy { READ } else { WRITE })?;
        self.claude_may(to, WRITE)?;
        if from == to && !copy {
            bail!("Dans le même tableau, une carte se déplace avec modifier_cartes.");
        }
        let items = self.glance(from)?.1;
        let ids: Vec<String> = list(&a["cartes"]).iter().filter_map(|x| x.as_str().map(String::from)).collect();
        if ids.is_empty() || ids.len() > 200 {
            bail!("Il faut entre 1 et 200 cartes par appel.");
        }
        let sync = copy && a["synchronisee"] == true;
        if sync {
            self.claude_may(from, WRITE)?;
        }
        for id in &ids {
            let v = if copy { items.get(id).filter(|v| !v["del"].is_number()).ok_or_else(|| anyhow!("Carte introuvable : {id}. Relis le tableau."))? } else { editable(&items, id)? };
            if matches!(s(v, "type"), "line" | "msg" | "task") {
                bail!("Une ligne, un message ou une tâche ne voyage pas seul : déplace ses cartes ou sa liste.");
            }
            if sync && s(v, "type") != "note" {
                bail!("Seules des notes se synchronisent.");
            }
        }
        // Un sous-tableau rangé dans une colonne part avec elle.
        let inside = |id: &str| -> Vec<&Value> {
            let mut out = vec![&items[id]];
            out.extend(kids(&items, Some(id)).iter().map(|k| k.1));
            out
        };
        for v in ids.iter().flat_map(|i| inside(i)).filter(|v| v["type"] == "board") {
            if v["sc"] == true {
                self.claude_may(s(v, "ref"), READ)?;
            } else if copy {
                self.claude_whole(s(v, "ref"))?;
            } else {
                self.claude_may(s(v, "ref"), WRITE)?;
            }
        }
        // L'ensemble garde sa disposition ; ce qui sort d'une colonne se range à la suite.
        let there = if from == to { items.clone() } else { self.glance(to)?.1 };
        let free: Vec<&String> = ids.iter().filter(|i| items[*i]["in"].is_null()).collect();
        let corner = free.iter().fold([f64::MAX; 2], |m, i| [m[0].min(num(&items[*i], "x")), m[1].min(num(&items[*i], "y"))]);
        let low = zone(&there).map_or((40.0, 40.0), |z| (z[0], z[3] + 50.0));
        let (x, y) = (a["x"].as_f64().unwrap_or(low.0).clamp(-1e6, 1e6), a["y"].as_f64().unwrap_or(low.1).clamp(-1e6, 1e6));
        let mut under = free.iter().map(|i| num(&items[*i], "y") - corner[1] + height(&items, i, &items[*i], width(&items[*i])) + 20.0).fold(0.0, f64::max);
        let (mut z, mut set, mut was) = (top(&there), Map::new(), Map::new());
        for id in &ids {
            let v = &items[id];
            let (dx, dy) = if v["in"].is_null() { (num(v, "x") - corner[0], num(v, "y") - corner[1]) } else { (0.0, under) };
            if !v["in"].is_null() {
                under += height(&items, id, v, width(v)) + 20.0;
            }
            set.insert(id.clone(), json!({"x": (x + dx).round() as i64, "y": (y + dy).round() as i64, "z": z, "in": null, "o": null, "on": null}));
            was.insert(id.clone(), ["x", "y", "z", "in", "o", "on"].iter().map(|k| (k.to_string(), v[*k].clone())).collect());
            z += 1;
        }
        let made = self.transfer(from, &ids, to, copy, &json!(set), sync)?;
        let undo = if copy {
            let now = self.glance(to)?.1;
            json!(now.keys().filter(|k| !there.contains_key(*k)).map(|k| json!({"o": "new", "b": to, "id": k})).collect::<Vec<_>>())
        } else {
            json!([{"o": "move", "b": to, "from": from, "ids": ids, "was": was}])
        };
        let what = format!("A {} {}", if copy { "copié" } else { "déplacé" }, plural(ids.len(), "carte"));
        self.claude_tell(to, &what, &undo)?;
        Ok(made)
    }

    /// Remet à leur place des cartes déplacées, dans leur état d'aujourd'hui.
    pub(super) fn claude_back(&mut self, u: &Value) -> Result<()> {
        let (b, from) = (s(u, "b"), s(u, "from"));
        let (here, home) = (self.glance(b)?.1, self.glance(from)?.1);
        let ids: Vec<String> = list(&u["ids"]).iter().filter_map(|i| i.as_str()).filter(|i| here.contains_key(*i)).map(String::from).collect();
        if ids.is_empty() {
            return Ok(());
        }
        let mut was = u["was"].clone();
        for i in &ids {
            // Sa colonne a pu disparaître entre-temps : elle revient alors sur le tableau.
            let lost = was[i]["in"].as_str().is_some_and(|p| p != UNSORTED && home.get(p).is_none_or(|v| v["del"].is_number()));
            if lost {
                was[i] = json!({"x": 40, "y": zone(&home).map_or(40.0, |z| z[3] + 50.0).round() as i64, "in": null, "o": null, "on": null});
            }
        }
        self.transfer(b, &ids, from, false, &was, false).map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_as_the_interface_does() {
        let at = |t: &str| when(t).unwrap();
        assert_eq!(said(at("2026-12-31")), "2026-12-31");
        assert_eq!(said(at("2026-12-31T14:30")), "2026-12-31T14:30");
        assert_eq!(said(reminder_base(at("2026-12-31"))), "2026-12-31T09:00");
        assert!(when("demain").is_err());
        let day = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        let next = |t: &str, r: &str, now| said(next_due(at(t), r, now).unwrap());
        assert_eq!(next("2026-01-31", "m", day(2026, 1, 1)), "2026-02-28");
        assert_eq!(next("2026-01-31", "m", day(2026, 3, 2)), "2026-03-31");
        assert_eq!(next("2026-12-25T10:00", "wd", day(2026, 12, 25)), "2026-12-28T10:00");
        assert_eq!(next("2026-01-01", "w", day(2026, 12, 25)), "2026-12-31");
    }

    #[test]
    fn a_sheet_keeps_its_cells_in_place() {
        let v = json!({"type": "table", "r:a": {"o": 0}, "r:b": {"o": 1}, "k:x": {"o": 0, "w": 120}, "k:y": {"o": 1, "w": 120},
            "c:a:x": {"v": "Poste"}, "c:a:y": {"v": "€"}, "c:b:x": {"v": "Décor"}, "c:b:y": {"v": "1200"}});
        let run = |a: Value| {
            let mut t = v.clone();
            for op in sheet("t", &v, &a).unwrap() {
                match op["v"].is_null() {
                    true => drop(t.as_object_mut().unwrap().remove(s(&op, "k"))),
                    false => t[s(&op, "k")] = op["v"].clone(),
                }
            }
            t
        };
        let t = run(json!({"inserer": [{"ligne": 2}], "cellules": [{"case": "A2", "valeur": "Casting"}, {"case": "C4", "valeur": 3, "type": "monnaie", "gras": true}]}));
        assert_eq!(crate::export::cells(&t), [["Poste", "€", ""], ["Casting", "", ""], ["Décor", "1200", ""], ["", "", "3"]]);
        assert_eq!(crate::export::cells(&run(json!({"supprimer": [{"ligne": 1}, {"colonne": "A"}]}))), [["1200"]]);
        assert!(sheet("t", &v, &json!({"supprimer": [{"ligne": 1}, {"ligne": 2}]})).is_err());
        assert!(sheet("t", &v, &json!({"cellules": [{"case": "2B", "valeur": "x"}]})).is_err());
        assert_eq!((column("A"), column("z"), column("AA"), column("1")), (Some(0), Some(25), Some(26), None));
    }

    #[test]
    fn shapes_match_the_pen() {
        let v = json!({"type": "image", "nw": 200, "nh": 100});
        let ops = mark("i", &v, &json!({"traits": [{"forme": "rectangle", "points": [[10, 10], [50, 90]], "couleur": "#d64545", "epaisseur": 1}]})).unwrap();
        assert_eq!(ops[0]["v"]["p"], "1000,500,0.5;5000,500,0.5;5000,4500,0.5;1000,4500,0.5;1000,500,0.5");
        let i = ink(&json!({"traits": [{"points": [[100, 100], [200, 150]]}]})).unwrap();
        assert_eq!((&i["x"], &i["y"], &i["w"]), (&json!(94), &json!(94), &json!(112)));
        assert!(mark("i", &json!({"type": "note"}), &json!({})).is_err() && ink(&json!({"traits": [{"points": [[1, 1]]}]})).is_err());
    }
}
