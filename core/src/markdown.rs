//! Markdown simple de et vers le format de texte de CreaNote, pour les échanges avec Claude.
use crate::export::{blocks, md_runs};
use serde_json::{Map, Value, json};

/// Une ligne par bloc ; les lignes vides ne font que séparer.
pub fn parse(md: &str) -> Value {
    let mut out: Vec<Value> = vec![];
    let mut code = false;
    for line in md.replace('\r', "").replace('\t', "    ").split('\n') {
        if line.trim_start().starts_with("```") {
            code = !code;
            continue;
        }
        let mut attrs = Map::new();
        if code {
            if !line.is_empty() {
                out.push(json!([line, {}]));
            }
            out.push(json!(["\n", {"k": "code"}]));
            continue;
        }
        let body = line.trim();
        if body.is_empty() {
            continue;
        }
        let indent = ((line.len() - line.trim_start().len()) / 2).min(6);
        let number = body.find(". ").filter(|&i| i <= 3 && body[..i].bytes().all(|b| b.is_ascii_digit()) && i > 0);
        let strip = |ps: &[&str]| ps.iter().find_map(|p| body.strip_prefix(p));
        let (kind, rest) = if let Some(r) = strip(&["- [ ] ", "- [x] ", "- [X] "]) {
            if !body.starts_with("- [ ]") {
                attrs.insert("dn".into(), json!(true));
            }
            ("check", r)
        } else if let Some(r) = strip(&["# "]) {
            ("h1", r)
        } else if let Some(r) = strip(&["## ", "### ", "#### ", "##### ", "###### "]) {
            ("h2", r)
        } else if let Some(r) = strip(&["- ", "* ", "+ ", "• "]) {
            ("ul", r)
        } else if let Some(r) = strip(&["> "]) {
            ("quote", r)
        } else if let Some(i) = number {
            ("ol", &body[i + 2..])
        } else {
            ("p", body)
        };
        if kind != "p" {
            attrs.insert("k".into(), json!(kind));
        }
        if indent > 0 && matches!(kind, "ul" | "ol" | "check") {
            attrs.insert("in".into(), json!(indent));
        }
        inline(rest.trim(), &Map::new(), &mut out);
        out.push(json!(["\n", attrs]));
    }
    if out.is_empty() {
        out.push(json!(["\n", {}]));
    }
    Value::Array(out)
}

fn inline(t: &str, attrs: &Map<String, Value>, out: &mut Vec<Value>) {
    let mut from = 0;
    let mut i = 0;
    while i < t.len() {
        let rest = &t[i..];
        let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric());
        let mut hit: Option<(&str, &str, Value, usize)> = None;
        for (m, k) in [("`", "c"), ("**", "b"), ("__", "b"), ("~~", "s"), ("*", "i"), ("_", "i")] {
            let Some(r) = rest.strip_prefix(m) else { continue };
            if r.is_empty() || r.starts_with(char::is_whitespace) || word(t[..i].chars().next_back()) {
                continue;
            }
            // La marque fermante touche la fin d'un mot : « 2 * 3 * 4 » reste tel quel.
            let end = r.match_indices(m).map(|x| x.0).find(|&e| {
                e > 0 && !r[..e].ends_with(char::is_whitespace) && !word(r[e + m.len()..].chars().next()) && (m.len() > 1 || k == "c" || !r[e + 1..].starts_with(m))
            });
            if let Some(e) = end {
                hit = Some((k, &r[..e], json!(true), m.len() * 2 + e));
                break;
            }
        }
        if hit.is_none() && let Some(r) = rest.strip_prefix('[')
            && let Some(a) = r.find("](") && let Some(b) = r[a..].find(')')
        {
            let url = &r[a + 2..a + b];
            if a > 0 && safe_url(url) {
                hit = Some(("a", &r[..a], json!(url), a + b + 2));
            }
        }
        let Some((k, inner, v, len)) = hit else {
            i += rest.chars().next().map_or(1, char::len_utf8);
            continue;
        };
        if from < i {
            out.push(json!([&t[from..i], attrs]));
        }
        let mut more = attrs.clone();
        more.insert(k.into(), v);
        if k == "c" { out.push(json!([inner, more])) } else { inline(inner, &more, out) }
        i += len;
        from = i;
    }
    if from < t.len() {
        out.push(json!([&t[from..], attrs]));
    }
}

pub fn safe_url(u: &str) -> bool {
    let l = u.to_ascii_lowercase();
    ["https://", "http://", "mailto:"].iter().any(|p| l.starts_with(p)) && !u.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// L'inverse de [`parse`].
pub fn write(d: &Value) -> String {
    let mut out: Vec<String> = vec![];
    let (mut n, mut code) = (0, false);
    for b in blocks(d) {
        if (b.kind == "code") != code {
            code = !code;
            out.push("```".into());
        }
        let (pad, t) = ("  ".repeat(b.indent), md_runs(&b.runs, code).replace('\u{2028}', "\n"));
        n = if b.kind == "ol" { n + 1 } else { 0 };
        out.push(match b.kind.as_str() {
            "h1" => format!("# {t}"),
            "h2" => format!("## {t}"),
            "quote" => format!("> {t}"),
            "ul" => format!("{pad}- {t}"),
            "ol" => format!("{pad}{n}. {t}"),
            "check" => format!("{pad}- [{}] {t}", if b.done { "x" } else { " " }),
            _ => t,
        });
    }
    if code {
        out.push("```".into());
    }
    out.join("\n").trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let md = "# Titre\nDu **gras**, de l'*italique* et `du code`\n- un\n  - deux\n- [x] fait\n1. a\n2. b\n> cité\n[lien](https://a.fr/b)\n```\nlet x = 1;\n```";
        assert_eq!(write(&parse(md)), md);
        assert_eq!(parse("Un\n\ndeux"), json!([["Un", {}], ["\n", {}], ["deux", {}], ["\n", {}]]));
        for same in ["2 * 3 * 4", "nom_de_fichier_long", "**", "a [b](javascript:x)", "é**", "[", "`", "*é", "5. "] {
            assert_eq!(crate::board::plain(&parse(same)).trim(), same.trim(), "{same}");
        }
        assert_eq!(parse(""), json!([["\n", {}]]));
        assert_eq!(parse("**a *b* c**"), json!([["a ", {"b": true}], ["b", {"b": true, "i": true}], [" c", {"b": true}], ["\n", {}]]));
    }
}
