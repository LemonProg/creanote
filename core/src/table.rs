//! Calcul des tableaux (formules) avec IronCalc.
use ironcalc_base::Model;
use serde_json::{Value, json};

/// Noms anglais courants acceptés en plus des noms français.
const ALIASES: &[(&str, &str)] = &[
    ("SUM", "SOMME"), ("AVERAGE", "MOYENNE"), ("COUNT", "NB"), ("COUNTA", "NBVAL"), ("IF", "SI"),
    ("ROUND", "ARRONDI"), ("TODAY", "AUJOURDHUI"), ("SUMIF", "SOMME.SI"), ("COUNTIF", "NB.SI"),
    ("PRODUCT", "PRODUIT"), ("AND", "ET"), ("OR", "OU"), ("NOW", "MAINTENANT"), ("SQRT", "RACINE"),
    ("MEDIAN", "MEDIANE"), ("IFERROR", "SIERREUR"), ("VLOOKUP", "RECHERCHEV"),
];

/// Le moteur calcule à la française. Une formule écrite à l'anglaise (`=ROUND(A1*1.5, 1)`) y est ramenée.
fn translate(input: &str) -> String {
    if !input.starts_with('=') {
        // « 1.5 » tapé sur un clavier anglais est un nombre, pas un texte.
        let n = input.trim().trim_start_matches('-');
        let decimal = n.split_once('.').is_some_and(|(a, b)| !b.is_empty() && a.chars().chain(b.chars()).all(|c| c.is_ascii_digit()));
        return if decimal { input.replace('.', ",") } else { input.to_string() };
    }
    let english = !input.contains(';') && input.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| ALIASES.iter().any(|(en, _)| w.eq_ignore_ascii_case(en)));
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len() + 8);
    let mut word = String::new();
    let mut quoted = false;
    for (i, &ch) in chars.iter().enumerate() {
        let digit = |j: Option<usize>| j.and_then(|j| chars.get(j)).is_some_and(char::is_ascii_digit);
        let ch = match ch {
            ',' if english && !quoted => ';',
            '.' if !quoted && digit(i.checked_sub(1)) && digit(Some(i + 1)) => ',',
            c => c,
        };
        if ch == '"' {
            quoted = !quoted;
        }
        if !quoted && (ch.is_alphanumeric() || ch == '.' || ch == '_') {
            word.push(ch);
            continue;
        }
        if ch == '(' {
            let upper = word.to_uppercase();
            match ALIASES.iter().find(|(en, _)| *en == upper) {
                Some((_, fr)) => out.push_str(fr),
                None => out.push_str(&word),
            }
        } else {
            out.push_str(&word);
        }
        word.clear();
        out.push(ch);
    }
    out.push_str(&word);
    out
}

/// `rows` : lignes de cellules saisies. Renvoie les valeurs affichées, dans la même forme.
pub fn calc(rows: &[Vec<String>]) -> Result<Value, String> {
    let mut model = Model::new_empty("t", "fr", "Europe/Paris", "fr")?;
    for (r, row) in rows.iter().enumerate() {
        for (c, cell) in row.iter().enumerate() {
            if !cell.is_empty() {
                let _ = model.set_user_input(0, r as i32 + 1, c as i32 + 1, translate(cell));
            }
        }
    }
    model.evaluate();
    let out: Vec<Vec<Value>> = rows
        .iter()
        .enumerate()
        .map(|(r, row)| {
            (0..row.len())
                .map(|c| json!(model.get_formatted_cell_value(0, r as i32 + 1, c as i32 + 1).unwrap_or_default()))
                .collect()
        })
        .collect();
    Ok(json!(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn english_formulas() {
        let row = |f: &str| calc(&[vec!["1.5".into(), "2".into(), f.into()]]).unwrap()[0][2].clone();
        assert_eq!(row("=SUM(A1,B1)"), "3,5");
        assert_eq!(row("=A1*1.5"), "2,25");
        assert_eq!(row("=SI(A1>1;\"a.b, c\";2)"), "a.b, c");
        assert_eq!(row("=IF(A1>1, \"a.b, c\", 2)"), "a.b, c");
    }
    #[test]
    fn formulas() {
        let rows = vec![
            vec!["10".into(), "2,5".into(), "=A1*B1".into()],
            vec!["=SOMME(A1:B1)".into(), "=SUM(A1:B1)".into(), "=1/0".into()],
            vec!["=SI(A1>5;\"SUM(\";\"non\")".into(), "bonjour".into(), "".into()],
        ];
        let v = calc(&rows).unwrap();
        assert_eq!(v[0][2], "25");
        assert_eq!(v[1][0], "12,5");
        assert_eq!(v[1][1], "12,5");
        assert_eq!(v[1][2], "#DIV/0!");
        assert_eq!(v[2][0], "SUM(");
        assert_eq!(v[2][1], "bonjour");
    }
}
