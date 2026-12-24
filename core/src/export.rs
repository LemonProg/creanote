//! Exports linéaires : Markdown, texte, Word, et archive ZIP des fichiers.
use crate::{board::plain, core::Core, table};
use crate::langue::t;
use anyhow::{Result, anyhow, bail};
use docx_rs::*;
use serde_json::Value;
use std::io::{Cursor, Write};

/// Un bloc de texte avec son type (`h1`, `ul`…) et ses segments mis en forme.
pub(crate) struct Block {
    pub kind: String,
    pub indent: usize,
    pub done: bool,
    pub runs: Vec<(String, Value)>,
}

pub(crate) fn blocks(d: &Value) -> Vec<Block> {
    let mut out = vec![];
    let mut runs = vec![];
    for run in d.as_array().into_iter().flatten() {
        let mut rest = run[0].as_str().unwrap_or("");
        while let Some(i) = rest.find('\n') {
            if i > 0 {
                runs.push((rest[..i].to_string(), run[1].clone()));
            }
            out.push(Block {
                kind: run[1]["k"].as_str().unwrap_or("p").into(),
                indent: run[1]["in"].as_u64().unwrap_or(0) as usize,
                done: run[1]["dn"].as_bool().unwrap_or(false),
                runs: std::mem::take(&mut runs),
            });
            rest = &rest[i + 1..];
        }
        if !rest.is_empty() {
            runs.push((rest.to_string(), run[1].clone()));
        }
    }
    if !runs.is_empty() {
        out.push(Block { kind: "p".into(), indent: 0, done: false, runs });
    }
    out
}

/// Contenu d'un tableau à plat, dans l'ordre de lecture.
enum Part {
    Heading(usize, String),
    Text(Value),
    Task { done: bool, indent: usize, d: Value },
    Table(Vec<Vec<String>>),
    Image(String, String),
    Line(String),
}

fn num(v: &Value, k: &str) -> f64 {
    v[k].as_f64().unwrap_or(0.0)
}

pub fn cells(v: &Value) -> Vec<Vec<String>> {
    let axis = |p: &str| {
        let mut a: Vec<(&str, f64)> = v
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(k, x)| k.strip_prefix(p).map(|id| (id, num(x, "o"))))
            .collect();
        a.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(b.0)));
        a.into_iter().map(|x| x.0.to_string()).collect::<Vec<_>>()
    };
    let (rows, cols) = (axis("r:"), axis("k:"));
    rows.iter()
        .map(|r| cols.iter().map(|c| v[format!("c:{r}:{c}")]["v"].as_str().unwrap_or("").to_string()).collect())
        .collect()
}

fn walk(core: &Core, items: &[(String, Value)], parent: Option<&str>, depth: usize, out: &mut Vec<Part>) {
    let mut here: Vec<&(String, Value)> = items
        .iter()
        .filter(|(_, v)| !v["del"].is_number() && v["in"].as_str() == parent && v["on"].is_null())
        .collect();
    here.sort_by(|(_, a), (_, b)| {
        if parent.is_some() {
            num(a, "o").total_cmp(&num(b, "o"))
        } else {
            // Bandes horizontales de 80 px, puis de gauche à droite.
            let key = |v: &Value| ((num(v, "y") / 80.0).floor(), num(v, "x"));
            key(a).partial_cmp(&key(b)).unwrap()
        }
    });
    for (id, v) in here {
        let title = v["title"].as_str().unwrap_or("").to_string();
        match v["type"].as_str().unwrap_or("") {
            "note" | "msg" => out.push(Part::Text(v["text"]["d"].clone())),
            "doc" => {
                out.push(Part::Heading(depth, title));
                out.push(Part::Text(v["text"]["d"].clone()));
            }
            "column" | "todo" | "comment" => {
                if !title.is_empty() {
                    out.push(Part::Heading(depth, title));
                }
                walk(core, items, Some(id), depth + 1, out);
            }
            "task" => out.push(Part::Task {
                done: v["done"].as_bool().unwrap_or(false),
                indent: num(v, "ind") as usize,
                d: v["text"]["d"].clone(),
            }),
            "board" => {
                let info = core.info(v["ref"].as_str().unwrap_or("")).unwrap_or_default();
                out.push(Part::Line(format!("▸ {}", info["title"].as_str().unwrap_or(&t("Tableau")))));
            }
            "link" => {
                let url = v["url"].as_str().unwrap_or("");
                out.push(Part::Line(if title.is_empty() { url.into() } else { format!("{title} : {url}") }));
            }
            "image" => out.push(Part::Image(v["file"].as_str().unwrap_or("").into(), v["name"].as_str().unwrap_or("image").into())),
            "file" => out.push(Part::Line(format!("{}{}", t("Fichier : "), v["name"].as_str().unwrap_or("")))),
            "swatch" => out.push(Part::Line(format!("{}{} {title}", t("Couleur : "), v["hex"].as_str().unwrap_or("")))),
            "map" => out.push(Part::Line(format!("{}{}", t("Lieu : "), v["place"].as_str().unwrap_or("")))),
            "table" => {
                if !title.is_empty() {
                    out.push(Part::Heading(depth, title));
                }
                let raw = cells(v);
                let shown = table::calc(&raw).ok().and_then(|c| serde_json::from_value(c).ok()).unwrap_or(raw);
                out.push(Part::Table(shown));
            }
            _ => {}
        }
        if plain(&v["cap"]["d"]).trim() != "" {
            out.push(Part::Text(v["cap"]["d"].clone()));
        }
    }
}

pub(crate) fn md_runs(runs: &[(String, Value)], code: bool) -> String {
    runs.iter()
        .map(|(t, a)| {
            if code {
                return t.clone();
            }
            let (lead, core, tail) = (
                &t[..t.len() - t.trim_start().len()],
                t.trim(),
                if t.trim().is_empty() { "" } else { &t[t.trim_end().len()..] },
            );
            if core.is_empty() {
                return t.clone();
            }
            let mut s = core.to_string();
            for (k, m) in [("c", "`"), ("b", "**"), ("i", "*"), ("s", "~~")] {
                if a[k] == true {
                    s = format!("{m}{s}{m}");
                }
            }
            if let Some(u) = a["a"].as_str() {
                s = format!("[{s}]({u})");
            }
            format!("{lead}{s}{tail}")
        })
        .collect()
}

fn markdown(d: &Value) -> String {
    let mut out = String::new();
    let mut n = 0;
    let mut code = false;
    for b in blocks(d) {
        if (b.kind == "code") != code {
            code = !code;
            out.push_str("```\n");
        }
        let pad = "  ".repeat(b.indent);
        let t = md_runs(&b.runs, code);
        n = if b.kind == "ol" { n + 1 } else { 0 };
        let line = match b.kind.as_str() {
            "h1" => format!("## {t}\n"),
            "h2" => format!("### {t}\n"),
            "quote" => format!("> {t}\n"),
            "ul" => format!("{pad}- {t}"),
            "ol" => format!("{pad}{n}. {t}"),
            "check" => format!("{pad}- [{}] {t}", if b.done { "x" } else { " " }),
            "code" => t,
            _ => format!("{t}\n"),
        };
        out.push_str(&line);
        out.push('\n');
    }
    if code {
        out.push_str("```\n");
    }
    out
}

fn gather(core: &mut Core, board: &str, item: Option<&str>) -> Result<(String, Vec<Part>)> {
    if board == crate::compte::BOOK {
        bail!("Ce tableau n'existe plus.");
    }
    let b = core.board(board)?;
    let items: Vec<(String, Value)> = b.ids().into_iter().filter_map(|i| b.item(&i).map(|v| (i, v))).collect();
    let title = b.meta()["title"].as_str().unwrap_or(&t("Tableau")).to_string();
    if let Some(id) = item {
        let v = b.item(id).ok_or_else(|| anyhow!("document absent"))?;
        return Ok((v["title"].as_str().unwrap_or("Document").into(), vec![Part::Text(v["text"]["d"].clone())]));
    }
    let mut out = vec![];
    walk(core, &items, None, 1, &mut out);
    Ok((title, out))
}

pub fn safe_name(t: &str) -> String {
    let s: String = t.chars().map(|c| if "/\\:*?\"<>|\n".contains(c) || c.is_control() { ' ' } else { c }).collect();
    let s: String = s.trim().trim_start_matches('.').chars().take(100).collect();
    if s.is_empty() { "CreaNote".into() } else { s }
}

pub fn export(core: &mut Core, board: &str, item: Option<&str>, format: &str) -> Result<(String, Vec<u8>)> {
    let (title, parts) = gather(core, board, item)?;
    let name = safe_name(&title);
    match format {
        "md" | "txt" => {
            let md = format == "md";
            let mut o = if md { format!("# {title}\n\n") } else { format!("{title}\n\n") };
            for p in parts {
                match p {
                    Part::Heading(n, t) if md => o += &format!("{} {t}\n\n", "#".repeat((n + 1).min(6))),
                    Part::Heading(_, t) => o += &format!("{t}\n\n"),
                    Part::Text(d) => {
                        o += &if md { markdown(&d) } else { plain(&d) };
                        o.push('\n');
                    }
                    Part::Task { done, indent, d } => {
                        let t = plain(&d);
                        o += &format!("{}- [{}] {}\n", "  ".repeat(indent), if done { "x" } else { " " }, t.trim());
                    }
                    Part::Table(rows) => {
                        for (i, r) in rows.iter().enumerate() {
                            if md {
                                let r: Vec<_> = r.iter().map(|c| c.replace('|', "\\|").replace('\n', " ")).collect();
                                o += &format!("| {} |\n", r.join(" | "));
                                if i == 0 {
                                    o += &format!("|{}\n", " --- |".repeat(r.len()));
                                }
                            } else {
                                o += &format!("{}\n", r.join("\t"));
                            }
                        }
                        o.push('\n');
                    }
                    Part::Image(_, n) => o += &format!("[{n}]\n\n"),
                    Part::Line(t) => o += &format!("{t}\n\n"),
                }
            }
            Ok((format!("{name}.{format}"), o.into_bytes()))
        }
        "docx" => Ok((format!("{name}.docx"), docx(core, &title, parts)?)),
        "zip" => Ok((format!("{name}.zip"), archive(core, board)?)),
        _ => bail!("format inconnu"),
    }
}

fn paragraph(b: &Block) -> Paragraph {
    let mut p = Paragraph::new();
    let bullet = match b.kind.as_str() {
        "ul" => "•  ",
        "check" if b.done => "☑  ",
        "check" => "☐  ",
        _ => "",
    };
    if !bullet.is_empty() {
        p = p.add_run(Run::new().add_text(bullet)).indent(Some(360 * (b.indent as i32 + 1)), None, None, None);
    }
    for (t, a) in &b.runs {
        let mut r = Run::new().add_text(t);
        if a["b"] == true || b.kind.starts_with('h') {
            r = r.bold();
        }
        if a["i"] == true || b.kind == "quote" {
            r = r.italic();
        }
        if a["u"] == true {
            r = r.underline("single");
        }
        if a["s"] == true {
            r = r.strike();
        }
        r = match b.kind.as_str() {
            "h1" => r.size(36),
            "h2" => r.size(28),
            "small" => r.size(18),
            "code" => r.fonts(RunFonts::new().ascii("Menlo")),
            _ => r,
        };
        p = match a["a"].as_str() {
            Some(u) => p.add_hyperlink(Hyperlink::new(u, HyperlinkType::External).add_run(r.color("0F6B5C"))),
            None => p.add_run(r),
        };
    }
    p
}

fn docx(core: &Core, title: &str, parts: Vec<Part>) -> Result<Vec<u8>> {
    let mut d = Docx::new().add_paragraph(Paragraph::new().add_run(Run::new().add_text(title).size(48).bold()));
    for p in parts {
        d = match p {
            Part::Heading(n, t) => {
                d.add_paragraph(Paragraph::new().add_run(Run::new().add_text(t).bold().size(if n < 2 { 36 } else { 28 })))
            }
            Part::Text(t) => blocks(&t).iter().fold(d, |d, b| d.add_paragraph(paragraph(b))),
            Part::Task { done, indent, d: t } => blocks(&t).into_iter().fold(d, |d, mut b| {
                b.kind = "check".into();
                b.done = done;
                b.indent = indent;
                d.add_paragraph(paragraph(&b))
            }),
            Part::Table(rows) => {
                let rows = rows
                    .iter()
                    .map(|r| {
                        TableRow::new(
                            r.iter()
                                .map(|c| TableCell::new().add_paragraph(Paragraph::new().add_run(Run::new().add_text(c))))
                                .collect(),
                        )
                    })
                    .collect();
                d.add_table(Table::new(rows)).add_paragraph(Paragraph::new())
            }
            Part::Image(hash, name) => {
                let img = core.store.read_file(&hash).and_then(|b| {
                    let img = image::load_from_memory(&b).ok()?.thumbnail(1200, 1200);
                    let mut png = Cursor::new(vec![]);
                    img.write_to(&mut png, image::ImageFormat::Png).ok()?;
                    Some((png.into_inner(), img.width(), img.height()))
                });
                match img {
                    Some((png, w, h)) => {
                        let k = (450.0 / w as f64).min(1.0) * 9525.0;
                        let pic = Pic::new_with_dimensions(png, w, h).size((w as f64 * k) as u32, (h as f64 * k) as u32);
                        d.add_paragraph(Paragraph::new().add_run(Run::new().add_image(pic)))
                    }
                    None => d.add_paragraph(Paragraph::new().add_run(Run::new().add_text(format!("[{name}]")))),
                }
            }
            Part::Line(t) => d.add_paragraph(Paragraph::new().add_run(Run::new().add_text(t))),
        };
    }
    let mut out = Cursor::new(vec![]);
    d.build().pack(&mut out)?;
    Ok(out.into_inner())
}

fn archive(core: &mut Core, board: &str) -> Result<Vec<u8>> {
    let b = core.board(board)?;
    let items: Vec<Value> = b.ids().iter().filter_map(|i| b.item(i)).filter(|v| !v["del"].is_number()).collect();
    let mut z = zip::ZipWriter::new(Cursor::new(vec![]));
    let opt = zip::write::SimpleFileOptions::default();
    let mut used = std::collections::HashSet::new();
    for v in items {
        let Some(data) = v["file"].as_str().and_then(|h| core.store.read_file(h)) else { continue };
        let base = safe_name(v["name"].as_str().unwrap_or("fichier"));
        let mut name = base.clone();
        let mut n = 2;
        while !used.insert(name.clone()) {
            name = match base.rsplit_once('.') {
                Some((a, e)) => format!("{a} ({n}).{e}"),
                None => format!("{base} ({n})"),
            };
            n += 1;
        }
        z.start_file(name, opt)?;
        z.write_all(&data)?;
    }
    if used.is_empty() {
        bail!("Ce tableau ne contient aucun fichier.");
    }
    Ok(z.finish()?.into_inner())
}
