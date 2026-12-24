//! Synchronisation d'un projet partagé avec le relais.
//!
//! Une connexion WebSocket par projet. Tout est chiffré avant l'envoi. Hors ligne, les
//! modifications s'accumulent dans les documents et partent à la reconnexion.
use crate::{App, core::Project, crypto::{Device, Keys, b64, unb64}, net::{Heard, Instant, connect, http, interval, sleep, sleep_until}, transfer};
use crate::compte::{BOOK, MINE};
use anyhow::{Result, anyhow, bail};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, atomic::{AtomicI64, Ordering::SeqCst}},
    time::Duration,
};
use tokio::sync::mpsc;

/// Types de messages échangés avec le relais (premier octet).
const UPDATE: u8 = 1; // suivi, dans le sens relais -> client, du numéro d'ordre (u64 BE)
const PRESENCE: u8 = 2;
const COMPACT: u8 = 3;
const ACK: u8 = 4;
const READY: u8 = 5; // suivi d'un octet de version sur les relais qui savent retirer quelqu'un
const CARD: u8 = 6;
const FILE: u8 = 7; // avancement d'un fichier envoyé par quelqu'un d'autre

/// Au-delà, les modifications sont découpées pour rester sous la limite du relais.
const CHUNK: usize = 900_000;
/// Nombre de messages stockés qui déclenche un regroupement en instantanés.
const COMPACT_EVERY: i64 = 1500;

pub enum Cmd {
    Dirty,
    Presence(Value),
    Fetch,
    Card,
    /// L'écran se rallume ou le réseau revient : vérifier la connexion tout de suite.
    Wake,
}

type Parts = HashMap<String, Vec<Option<Vec<u8>>>>;

/// Clair d'une modification : `[longueur id][id][n° de lot 8o][index u16][total u16][données]`.
fn frame(board: &str, batch: &[u8; 8], i: u16, n: u16, data: &[u8]) -> Vec<u8> {
    let mut b = vec![board.len() as u8];
    b.extend(board.as_bytes());
    b.extend(batch);
    b.extend(i.to_be_bytes());
    b.extend(n.to_be_bytes());
    b.extend(data);
    b
}
fn unframe(parts: &mut Parts, b: &[u8]) -> Result<Option<(String, Vec<u8>)>> {
    let len = *b.first().ok_or_else(|| anyhow!("vide"))? as usize;
    if b.len() < len + 13 {
        bail!("message tronqué");
    }
    let board = String::from_utf8(b[1..=len].to_vec())?;
    let h = &b[len + 1..];
    let (i, n) = (u16::from_be_bytes([h[8], h[9]]) as usize, u16::from_be_bytes([h[10], h[11]]) as usize);
    if n <= 1 {
        return Ok(Some((board, h[12..].to_vec())));
    }
    if i >= n {
        bail!("morceau invalide");
    }
    let key = format!("{board}{:?}", &h[..8]);
    let slot = parts.entry(key.clone()).or_insert_with(|| vec![None; n]);
    if slot.len() != n {
        bail!("morceau invalide");
    }
    slot[i] = Some(h[12..].to_vec());
    if slot.iter().any(Option::is_none) {
        return Ok(None);
    }
    Ok(parts.remove(&key).map(|p| (board, p.into_iter().flatten().flatten().collect())))
}

/// Ce qui autorise ce Mac à ouvrir et fermer des salles.
#[derive(Clone)]
pub struct Access {
    /// Clé de création du serveur, vide sur un serveur ouvert à tous.
    pub key: String,
    pub dev: Device,
}
impl Access {
    /// La clé de création ferme toutes les salles, y compris celles d'avant les propriétaires.
    fn closing(&self, room: &str) -> String {
        if self.key.is_empty() { self.dev.owner_token(room) } else { self.key.clone() }
    }
}

/// Crée la salle sur le relais.
pub async fn create_room(p: &Project, access: &Access) -> Result<()> {
    let mut req = http().post(format!("{}/r/{}", p.relay, p.id));
    if !access.key.is_empty() {
        req = req.bearer_auth(&access.key);
    }
    let res = req
        .body(json!({"read": p.keys.read_token(), "write": p.keys.write_token(), "owner": access.dev.owner_token(&p.id)}).to_string())
        .send()
        .await
        .map_err(|_| anyhow!("Le serveur de partage est injoignable. Vérifie son adresse."))?;
    match res.status().as_u16() {
        200 => Ok(()),
        401 if access.key.is_empty() => bail!("Ce serveur demande une clé. Ajoute-la dans Réglages, Serveur de partage."),
        401 => bail!("Le serveur a refusé la clé de création."),
        429 => bail!("Le serveur de partage a atteint sa limite du jour. Réessaie demain, ou utilise ton propre serveur : Réglages, Serveur de partage."),
        507 => bail!("Le serveur de partage est plein. Tu peux utiliser le tien : Réglages, Serveur de partage."),
        c => bail!("Le serveur a répondu une erreur ({c})."),
    }
}

pub fn token(p: &Project) -> String {
    p.keys.write_token().unwrap_or_else(|| p.keys.read_token())
}

/// Ce que devient une salle qui refuse l'accès.
pub enum Fate {
    /// Toujours ouverte, ou serveur d'une ancienne version.
    Open,
    /// La clé a changé et voici la nouvelle.
    Moved(Keys),
    /// La clé a changé et rien n'est prévu pour ce Mac.
    Gone,
}

pub async fn fate(p: &Project, dev: &Device) -> Result<Fate> {
    let res = http().get(format!("{}/r/{}/moved", p.relay, p.id)).bearer_auth(token(p)).send().await?;
    match res.status().as_u16() {
        200 => {}
        401 | 404 => return Ok(Fate::Open),
        c => bail!("Le serveur a répondu une erreur ({c})."),
    }
    let boxes: Vec<String> = serde_json::from_slice(&res.bytes().await?)?;
    for b in boxes {
        // Signée avec l'ancienne clé d'édition, puis chiffrée pour un seul appareil.
        let Ok(b) = unb64(&b).and_then(|b| p.keys.open_signed(&b, "move")) else { continue };
        let Ok(link) = dev.open_box(&b, &p.id) else { continue };
        let (keys, _, root) = Keys::from_invite(&String::from_utf8(link)?)?;
        if root == p.root {
            return Ok(Fate::Moved(keys));
        }
    }
    Ok(Fate::Gone)
}

/// Éteint la page : le relais efface tout et ferme la salle.
pub async fn close_room(p: &Project, access: &Access) -> Result<()> {
    let res = http()
        .post(format!("{}/r/{}/move", p.relay, p.id))
        .bearer_auth(access.closing(&p.id))
        // Rien à attendre : l'original est ici.
        .body(json!({"since": (1i64 << 53) - 1, "boxes": []}).to_string())
        .send()
        .await
        .map_err(|_| anyhow!("Le serveur de partage est injoignable : rien n'est coupé. Vérifie ta connexion, puis réessaie."))?;
    match res.status().as_u16() {
        // Déjà fermée ou inconnue : le lien ne montre plus rien.
        200 | 404 | 409 => Ok(()),
        401 => bail!("Le serveur a refusé la clé de création : rien n'est coupé."),
        c => bail!("Le serveur a répondu une erreur ({c}) : rien n'est coupé."),
    }
}

/// Cartes des membres, de la plus ancienne à la plus récente. Vide sur un serveur d'une ancienne version.
pub async fn cards(p: &Project) -> Result<Vec<Vec<u8>>> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let res = http().get(format!("{}/r/{}/cards", p.relay, p.id)).bearer_auth(token(p)).send().await?;
    if res.status() == 404 {
        return Ok(vec![]);
    }
    let list: Vec<String> = serde_json::from_slice(&res.error_for_status()?.bytes().await?)?;
    Ok(list.iter().filter_map(|c| STANDARD.decode(c).ok()).collect())
}

/// Change la clé du projet et ne la remet qu'aux personnes de `keep`. L'ancienne salle est
/// effacée et fermée d'un coup, seulement une fois que tout son contenu est arrivé ici.
pub async fn rekey(app: &Arc<App>, p: &Project, access: &Access, keep: &[String], out: &[String]) -> Result<Keys> {
    const OFFLINE: &str = "Ce projet n'est pas connecté au serveur de partage. Vérifie ta connexion, puis réessaie.";
    let seen = app.seen(&p.id).ok_or_else(|| anyhow!(OFFLINE))?;
    if seen.load(SeqCst) < 0 {
        bail!(OFFLINE);
    }
    let next = Project { keys: Keys::generate(), ..p.clone() };
    let next = Project { id: next.keys.room(), ..next };
    let cards = cards(p).await.map_err(|_| anyhow!(OFFLINE))?;
    let (dev, people) = {
        let mut core = app.core.lock().unwrap();
        // Pour le compte, les « personnes » sont mes autres appareils.
        (core.device()?, if p.role == MINE { core.staying(out)? } else { core.people(p, &cards)? })
    };
    let stay: Vec<Value> = people.into_iter().filter(|v| (p.role == MINE || keep.iter().any(|k| v["u"] == **k)) && !out.iter().any(|o| v["u"] == **o)).collect();
    let seal = |to: &[u8; 32], editor: bool| -> Result<String> {
        let link = next.keys.invite(&p.relay, &p.root, editor)?;
        Ok(b64(&p.keys.seal_signed(&Device::seal_for(to, link.as_bytes(), &p.id)?, "move")?))
    };
    // La mienne aussi : si la réponse du serveur se perd, ce Mac suivra comme les autres.
    let mut boxes = vec![seal(&dev.public(), true)?];
    for v in &stay {
        let key: [u8; 32] = unb64(v["key"].as_str().unwrap_or(""))?.try_into().map_err(|_| anyhow!("clé d'appareil invalide"))?;
        // Une clé fantaisiste ne doit pas empêcher le changement pour les autres.
        boxes.extend(seal(&key, v["role"] == "editor").ok());
    }
    transfer::fetch_all(app, p).await.map_err(|_| anyhow!("Des fichiers du projet n'ont pas encore pu être récupérés. Réessaie dans un instant."))?;
    create_room(&next, access).await?;
    app.core.lock().unwrap().store.set_kv(&format!("people:{}", next.id), &json!({"keep": stay, "out": out}))?;
    for _ in 0..40 {
        let since = seen.load(SeqCst);
        if since < 0 {
            // Coupure passagère, ou salle déjà fermée par une réponse perdue.
            sleep(Duration::from_millis(250)).await;
            continue;
        }
        let res = http()
            .post(format!("{}/r/{}/move", p.relay, p.id))
            .bearer_auth(access.closing(&p.id))
            .body(json!({"since": since, "boxes": boxes}).to_string())
            .send()
            .await;
        match res.map(|r| r.status().as_u16()) {
            Ok(200) => return Ok(next.keys),
            // Une modification est en route : on l'attend.
            Ok(412) => sleep(Duration::from_millis(250)).await,
            Ok(401) => bail!("Le serveur a refusé la clé de création."),
            Ok(404) => bail!("Le serveur de partage doit d'abord être mis à jour."),
            Ok(409) => match fate(p, &dev).await {
                Ok(Fate::Moved(k)) if k.room() == next.id => return Ok(next.keys),
                _ => bail!("La clé de ce projet vient déjà d'être changée."),
            },
            Ok(c) => bail!("Le serveur a répondu une erreur ({c})."),
            Err(_) => match fate(p, &dev).await {
                Ok(Fate::Moved(k)) if k.room() == next.id => return Ok(next.keys),
                _ => sleep(Duration::from_millis(500)).await,
            },
        }
    }
    bail!("Le serveur n'a pas confirmé le changement. Vérifie la liste des personnes, puis réessaie si besoin.")
}

/// Le relais n'accepte plus rien dans cette salle.
#[derive(Debug)]
struct Full;
impl std::fmt::Display for Full {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("salle pleine")
    }
}
impl std::error::Error for Full {}

/// Le serveur efface une salle que personne n'ouvre pendant des mois. Le Mac qui l'avait ouverte la
/// refait et y renvoie tout ; les autres membres la retrouvent à la même adresse.
async fn reopen(app: &Arc<App>, p: &Project) -> bool {
    // Mon téléphone connaît mes projets, mais n'en est pas le propriétaire aux yeux du serveur.
    if cfg!(target_arch = "wasm32") || !matches!(p.role.as_str(), "owner" | MINE | crate::page::PAGE) {
        return false;
    }
    let Ok(access) = app.access(&p.relay) else { return false };
    create_room(p, &access).await.is_ok()
}

pub async fn run(app: Arc<App>, id: String, mut rx: mpsc::UnboundedReceiver<Cmd>, seen: Arc<AtomicI64>) {
    let mut wait = 1;
    loop {
        let Ok(Some(p)) = app.core.lock().unwrap().project(&id) else { return };
        let res = session(&app, &p, &mut rx, &seen).await;
        if seen.swap(-1, SeqCst) >= 0 {
            // La connexion marchait : une coupure, même brutale, se répare tout de suite.
            wait = 1;
        }
        let status = match &res {
            Ok(true) => return,
            Ok(false) => "offline",
            Err(e) if e.is::<Full>() => {
                // Insister ne libérerait pas de place.
                wait = 600;
                "full"
            }
            Err(e) if e.to_string().contains("404") && reopen(&app, &p).await => {
                sleep(Duration::from_secs(1)).await;
                continue;
            }
            Err(e) if e.to_string().contains("401") || e.to_string().contains("404") => {
                let dev = app.core.lock().unwrap().device();
                let fate = match dev {
                    Ok(d) => fate(&p, &d).await,
                    Err(e) => Err(e),
                };
                match fate {
                    Ok(Fate::Moved(keys)) if app.rekeyed(&id, &keys).is_ok() => return,
                    Ok(Fate::Gone) => {
                        let done = app.core.lock().unwrap().store.db.execute("UPDATE projects SET gone=1 WHERE id=?", [&id]);
                        if done.is_ok_and(|n| n > 0) {
                            app.emit(json!({"t":"sync","project":id,"status":"removed"}));
                        }
                        return;
                    }
                    _ => "refused",
                }
            }
            Err(e) => {
                // Limite du jour atteinte : revenir chaque minute la ferait durer pour tout le monde.
                if e.to_string().contains("429") {
                    wait = wait.max(600);
                }
                "offline"
            }
        };
        app.emit(json!({"t":"sync","project":id,"status":status}));
        let end = Instant::now() + Duration::from_secs(wait);
        wait = if wait >= 600 { 600 } else { (wait * 2).min(60) };
        loop {
            // Les autres ordres reçus d'ici là seront repris par la prochaine connexion.
            tokio::select! {
                _ = sleep_until(end) => break,
                cmd = rx.recv() => match cmd {
                    None => return,
                    Some(Cmd::Wake) => { wait = 1; break }
                    Some(_) => {}
                }
            }
        }
    }
}

/// `Ok(true)` : le projet a été quitté.
async fn session(app: &Arc<App>, p: &Project, rx: &mut mpsc::UnboundedReceiver<Cmd>, seen: &AtomicI64) -> Result<bool> {
    app.emit(json!({"t":"sync","project":p.id,"status":"connecting"}));
    let url = format!("{}/r/{}?since={}", p.relay.replacen("http", "ws", 1), p.id, p.since);
    let res = connect(&url, &token(p)).await;
    // Un navigateur cache la raison d'un refus : on la redemande autrement.
    #[cfg(target_arch = "wasm32")]
    if res.is_err() {
        http().get(format!("{}/r/{}/cards", p.relay, p.id)).bearer_auth(token(p)).send().await?.error_for_status()?;
    }
    let (mut tx, mut stream) = res?;
    let mut parts: Parts = HashMap::new();
    let mut parts_at = Instant::now();
    // Un message que ce Mac n'a pas su ranger : il ne doit pas le faire effacer chez les autres.
    let mut unread = false;
    let mut ready = false;
    let mut since = p.since;
    // Lots envoyés, pas encore confirmés : `(messages restants, tableau, version)`.
    let mut flight: Vec<(usize, String, Vec<u8>)> = vec![];
    let mut dirty = true;
    let mut has_cards = false;
    let mut page = false;
    let (done, mut finished) = mpsc::unbounded_channel::<()>();
    let transfer = || transfer::start(app, p, &done);
    app.transfers.retry_now(&p.id, None);
    let mut stored = 0i64;
    let mut compact_at: Option<i64> = None;
    let mut beat = interval(Duration::from_secs(25));
    let mut last_heard = Instant::now();

    loop {
        if ready && dirty && flight.is_empty() && p.keys.signer.is_some() {
            dirty = false;
            let out = app.core.lock().unwrap().outgoing(&p.id)?;
            for (board, data, vv) in out {
                let batch: [u8; 8] = crate::crypto::random();
                let n = data.chunks(CHUNK).count();
                for (i, c) in data.chunks(CHUNK).enumerate() {
                    let mut m = vec![UPDATE];
                    m.extend(p.keys.seal_signed(&frame(&board, &batch, i as u16, n as u16, c), "update")?);
                    tx.send(m).await?;
                }
                flight.push((n, board, vv));
            }
            if flight.is_empty() {
                if let Some(upto) = compact_at.take().filter(|_| !unread) {
                    // Les instantanés sont arrivés : les anciens messages ne servent plus.
                    let mut m = vec![COMPACT];
                    m.extend((upto as u64).to_be_bytes());
                    tx.send(m).await?;
                    stored = 0;
                }
                transfer();
            }
        }
        let retry_at = app.transfers.next(&p.id);
        tokio::select! {
            msg = stream.next() => {
                let Some(msg) = msg? else { return Ok(false) };
                last_heard = Instant::now();
                let data = match msg {
                    Heard::Data(d) => d,
                    Heard::Beat => continue,
                    Heard::Full => bail!(Full),
                };
                match data.first().copied() {
                    Some(UPDATE) if data.len() > 9 => {
                        since = u64::from_be_bytes(data[1..9].try_into()?) as i64;
                        stored += 1;
                        // Un message falsifié ou illisible est ignoré, sans bloquer la suite.
                        let clear = p.keys.open_signed(&data[9..], "update").and_then(|c| unframe(&mut parts, &c));
                        let mut core = app.core.lock().unwrap();
                        parts_at = last_heard;
                        let mut is_book = false;
                        if let Ok(Some((board, up))) = clear {
                            is_book = ready && board == BOOK;
                            unread |= core.incoming(&p.id, &board, &up).is_err();
                        }
                        // Un lot incomplet doit être relu en entier après une coupure.
                        if parts.is_empty() {
                            core.store.db.execute("UPDATE projects SET since=? WHERE id=?", rusqlite::params![since, p.id])?;
                        }
                        drop(core);
                        if is_book { app.read_book(); }
                        if ready { seen.store(since, SeqCst); }
                        if ready { let _ = app.kick(&p.id, Cmd::Fetch); }
                    }
                    Some(PRESENCE) => {
                        if let Ok(clear) = p.keys.open(&data[1..], "presence")
                            && let Ok(v) = serde_json::from_slice::<Value>(&clear)
                        {
                            app.emit(json!({"t":"presence","project":p.id,"p":v}));
                        }
                    }
                    Some(FILE) => {
                        if transfer::announced(app, p, &data[1..]) {
                            transfer();
                        }
                    }
                    Some(ACK) => {
                        stored += 1;
                        if data.len() >= 9 {
                            // Le relais livre dans l'ordre : tout ce qui précède est déjà arrivé.
                            since = u64::from_be_bytes(data[1..9].try_into()?) as i64;
                            if parts.is_empty() {
                                app.core.lock().unwrap().store.db.execute("UPDATE projects SET since=? WHERE id=?", rusqlite::params![since, p.id])?;
                            }
                            seen.store(since, SeqCst);
                        }
                        if let Some(f) = flight.first_mut() {
                            f.0 -= 1;
                            if f.0 == 0 {
                                let (_, board, vv) = flight.remove(0);
                                app.core.lock().unwrap().confirm(&board, &vv)?;
                                dirty |= flight.is_empty();
                            }
                        }
                    }
                    Some(READY) if data.len() >= 9 => {
                        ready = true;
                        dirty = true;
                        // Premier numéro de la salle, après la version. Plus haut que le mien : elle a été
                        // effacée puis refaite, et ce que j'avais envoyé n'y est plus.
                        let born = data.get(10..18).map_or(0, |b| u64::from_be_bytes(b.try_into().unwrap()) as i64);
                        // `p.since` et non `since` : un autre membre a pu déjà y renvoyer sa part.
                        if p.since < born {
                            if p.since > 0 && p.keys.signer.is_some() {
                                let mut core = app.core.lock().unwrap();
                                core.resend(&p.id)?;
                                core.store.db.execute("DELETE FROM uploads WHERE project=?", [&p.id])?;
                            }
                            since = since.max(born);
                        }
                        seen.store(since, SeqCst);
                        page = app.core.lock().unwrap().is_page(p);
                        // Un téléphone reçoit les nouvelles clés par le compte. Sa carte prendrait la place de celle du Mac.
                        has_cards = data.len() > 9 && !cfg!(target_arch = "wasm32") && p.role != MINE && !page;
                        if has_cards {
                            let card = app.core.lock().unwrap().my_card(p)?;
                            tx.send([&[CARD][..], &card].concat()).await?;
                        }
                        stored = u64::from_be_bytes(data[1..9].try_into()?) as i64;
                        app.core.lock().unwrap().introduce(p)?;
                        if p.role == MINE { app.read_book(); }
                        app.core.lock().unwrap().sign_in(p)?;
                        app.emit(json!({"t":"sync","project":p.id,"status":"online"}));
                    }
                    _ => {}
                }
                if ready && stored > COMPACT_EVERY && compact_at.is_none() && flight.is_empty() && parts.is_empty() && !unread && p.keys.signer.is_some() {
                    compact_at = Some(since);
                    stored = 0;
                    app.core.lock().unwrap().resend(&p.id)?;
                    dirty = true;
                }
            }
            cmd = rx.recv() => match cmd {
                None => return Ok(true),
                Some(Cmd::Dirty) => {
                    // Regroupe les frappes rapprochées en un seul message.
                    sleep(Duration::from_millis(40)).await;
                    dirty = true;
                }
                // Les visiteurs d'une page ne se voient pas entre eux.
                Some(Cmd::Presence(v)) if ready && !page => {
                    let mut m = vec![PRESENCE];
                    m.extend(p.keys.seal(v.to_string().as_bytes(), "presence")?);
                    tx.send(m).await?;
                }
                Some(Cmd::Fetch) => {
                    transfer();
                }
                // Un téléphone en veille garde des connexions mortes sans le savoir.
                Some(Cmd::Wake) => {
                    if last_heard.elapsed() > Duration::from_secs(30) { return Ok(false) }
                    tx.beat().await?;
                }
                Some(Cmd::Card) if has_cards => {
                    let card = app.core.lock().unwrap().my_card(p)?;
                    tx.send([&[CARD][..], &card].concat()).await?;
                }
                _ => {}
            },
            // Relit l'heure du prochain essai.
            Some(()) = finished.recv() => {}
            _ = sleep_until(retry_at.unwrap_or_else(Instant::now)), if retry_at.is_some() => transfer(),
            _ = beat.tick() => {
                if last_heard.elapsed() > Duration::from_secs(70) { return Ok(false) }
                tx.beat().await?;
                // Envoi abandonné en route par quelqu'un, qui le refera en entier : ne plus attendre la suite.
                if !parts.is_empty() && parts_at.elapsed() > Duration::from_secs(600) {
                    parts.clear();
                    app.core.lock().unwrap().store.db.execute("UPDATE projects SET since=? WHERE id=?", rusqlite::params![since, p.id])?;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frames_reassemble_out_of_order() {
        let mut parts = Parts::new();
        let b = [7u8; 8];
        assert!(unframe(&mut parts, &frame("ab", &b, 1, 2, b"monde")).unwrap().is_none());
        let (id, d) = unframe(&mut parts, &frame("ab", &b, 0, 2, b"bonjour ")).unwrap().unwrap();
        assert_eq!((id.as_str(), d.as_slice()), ("ab", &b"bonjour monde"[..]));
        assert!(parts.is_empty());
        assert!(unframe(&mut parts, &[200, 1, 2]).is_err());
    }
}
