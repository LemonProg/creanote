//! Français ou anglais. Le code est écrit en français ; `anglais.json` donne l'anglais de ce qu'une personne peut lire.
//! Dans ce fichier, `{}` tient la place d'un morceau variable.
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{
        LazyLock,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
};

static ENGLISH: AtomicBool = AtomicBool::new(false);
static WORDS: LazyLock<HashMap<String, String>> = LazyLock::new(|| serde_json::from_str(include_str!("anglais.json")).expect("anglais.json"));

/// `lang` : « fr », « en-US »… Tout ce qui n'est pas du français donne l'anglais.
pub fn set(lang: &str) {
    ENGLISH.store(!lang.to_lowercase().starts_with("fr"), Relaxed);
}
pub fn code() -> &'static str {
    if ENGLISH.load(Relaxed) { "en" } else { "fr" }
}

/// Le texte dans la langue de l'application. Un texte inconnu reste tel quel.
pub fn t(text: &str) -> String {
    if !ENGLISH.load(Relaxed) {
        return text.into();
    }
    if let Some(e) = WORDS.get(text) {
        return e.clone();
    }
    // La phrase la plus précise d'abord : celle qui a le plus de texte fixe.
    let found = WORDS.iter().filter(|(k, _)| k.contains("{}")).filter_map(|(k, e)| Some((k.len(), fill(k, e, text)?))).max_by_key(|(n, _)| *n);
    found.map_or_else(|| text.into(), |(_, e)| e)
}

fn fill(pattern: &str, english: &str, text: &str) -> Option<String> {
    let fixed: Vec<&str> = pattern.split("{}").collect();
    let mut rest = text.strip_prefix(fixed[0])?;
    let mut out = english.to_string();
    for (i, f) in fixed.iter().enumerate().skip(1) {
        let end = if i + 1 == fixed.len() { rest.len().checked_sub(f.len()).filter(|n| rest.is_char_boundary(*n) && rest[*n..] == **f)? } else { rest.find(f)? };
        // Le morceau repris ne doit pas compter comme une place libre.
        out = out.replacen("{}", &rest[..end].replace("{}", "{\u{200b}}"), 1);
        rest = &rest[end + f.len()..];
    }
    Some(out)
}

/// Traduit les textes d'un objet, sous les clés données.
pub fn within(v: &mut Value, keys: &[&str]) {
    match v {
        Value::Array(l) => l.iter_mut().for_each(|x| within(x, keys)),
        Value::Object(o) => {
            for (k, x) in o {
                match x {
                    Value::String(s) if keys.contains(&k.as_str()) => *s = t(s),
                    _ => within(x, keys),
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sentences_and_their_moving_parts() {
        let e = |k: &str, text: &str| fill(k, &WORDS[k], text);
        assert_eq!(e("Rappel : {}", "Rappel : payer {} €").as_deref(), Some("Reminder: payer {\u{200b}} €"));
        assert_eq!(e("La carte {} ne peut pas aller dans {}.", "La carte a ne peut pas aller dans b.").as_deref(), Some("Card a cannot go into b."));
        assert_eq!(e("Le serveur a répondu une erreur ({}).", "Le serveur a répondu une erreur (500) : rien n'est coupé."), None);
        assert!(WORDS.iter().all(|(k, v)| k.matches("{}").count() == v.matches("{}").count()));
    }
}
