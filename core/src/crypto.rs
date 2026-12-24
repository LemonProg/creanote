//! Chiffrement de bout en bout des projets partagés.
//!
//! Le secret du projet (32 octets) ne quitte jamais les machines des membres : il est dans le
//! lien d'invitation. Le relais ne connaît que des jetons dérivés, qui ne permettent pas de
//! remonter au secret. Les éditeurs signent chaque modification : ni un lecteur ni le relais
//! ne peuvent en fabriquer une.
use anyhow::{Result, anyhow, bail};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce, aead::{Aead, Payload}};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use x25519_dalek::{PublicKey, StaticSecret};

fn encrypt(key: [u8; 32], plain: &[u8], aad: &str) -> Result<Vec<u8>> {
    let nonce: [u8; 24] = random();
    let ct = XChaCha20Poly1305::new(&key.into())
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: plain, aad: aad.as_bytes() })
        .map_err(|_| anyhow!("chiffrement impossible"))?;
    Ok([&nonce[..], &ct].concat())
}
fn decrypt(key: [u8; 32], data: &[u8], aad: &str) -> Result<Vec<u8>> {
    if data.len() < 40 {
        bail!("message trop court");
    }
    XChaCha20Poly1305::new(&key.into())
        .decrypt(XNonce::from_slice(&data[..24]), Payload { msg: &data[24..], aad: aad.as_bytes() })
        .map_err(|_| anyhow!("message illisible ou altéré"))
}

pub fn b64(b: &[u8]) -> String {
    B64.encode(b)
}
pub fn unb64(s: &str) -> Result<Vec<u8>> {
    Ok(B64.decode(s)?)
}

/// Clé propre à ce Mac. Elle permet de recevoir la nouvelle clé d'un projet quand quelqu'un en
/// est retiré, sans que la personne retirée, qui connaît l'ancienne, puisse la lire.
#[derive(Clone)]
pub struct Device(pub [u8; 32]);

impl Device {
    pub fn public(&self) -> [u8; 32] {
        PublicKey::from(&StaticSecret::from(self.0)).to_bytes()
    }
    /// Emplacement de ma carte dans une salle : sans lien visible d'un projet à l'autre.
    pub fn slot(&self, room: &str) -> [u8; 32] {
        blake3::derive_key(&format!("creanote 2026-12 card slot {room}"), &self.0)
    }
    /// Prouve au serveur que c'est ce Mac qui a ouvert la salle : lui seul peut la fermer. Les autres
    /// membres ont toutes les clés du projet, mais pas celle-ci.
    pub fn owner_token(&self, room: &str) -> String {
        B64.encode(blake3::derive_key(&format!("creanote 2026-12 owner {room}"), &self.0))
    }
    fn box_key(shared: &[u8; 32], from: &[u8; 32], to: &[u8; 32]) -> [u8; 32] {
        blake3::derive_key("creanote 2026-12 key box", &[&shared[..], from, to].concat())
    }
    /// Chiffre pour un seul appareil.
    pub fn seal_for(to: &[u8; 32], plain: &[u8], room: &str) -> Result<Vec<u8>> {
        let once = StaticSecret::from(random::<32>());
        let from = PublicKey::from(&once).to_bytes();
        let shared = once.diffie_hellman(&PublicKey::from(*to));
        if !shared.was_contributory() {
            bail!("clé d'appareil invalide");
        }
        Ok([&from[..], &encrypt(Self::box_key(shared.as_bytes(), &from, to), plain, room)?].concat())
    }
    pub fn open_box(&self, data: &[u8], room: &str) -> Result<Vec<u8>> {
        let (from, ct) = data.split_first_chunk::<32>().ok_or_else(|| anyhow!("message trop court"))?;
        let shared = StaticSecret::from(self.0).diffie_hellman(&PublicKey::from(*from));
        decrypt(Self::box_key(shared.as_bytes(), from, &self.public()), ct, room)
    }
}

#[derive(Clone)]
pub struct Keys {
    pub secret: [u8; 32],
    pub signer: Option<[u8; 32]>,
    pub verifier: [u8; 32],
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("générateur aléatoire du système");
    b
}

impl Keys {
    pub fn generate() -> Self {
        let seed: [u8; 32] = random();
        Self { secret: random(), signer: Some(seed), verifier: SigningKey::from_bytes(&seed).verifying_key().to_bytes() }
    }
    fn derive(&self, ctx: &str) -> [u8; 32] {
        blake3::derive_key(&format!("creanote 2026-12 {ctx}"), &self.secret)
    }
    pub fn room(&self) -> String {
        B64.encode(&self.derive("room")[..18])
    }
    pub fn read_token(&self) -> String {
        B64.encode(self.derive("read token"))
    }
    pub fn write_token(&self) -> Option<String> {
        self.signer.map(|s| B64.encode(blake3::derive_key("creanote 2026-12 write token", &s)))
    }
    /// Nom d'un fichier sur le relais : ne révèle pas l'empreinte réelle du contenu.
    pub fn file_id(&self, hash: &str) -> String {
        B64.encode(&blake3::keyed_hash(&self.derive("file name"), hash.as_bytes()).as_bytes()[..24])
    }

    pub fn seal(&self, plain: &[u8], aad: &str) -> Result<Vec<u8>> {
        encrypt(self.derive("encryption"), plain, aad)
    }
    pub fn open(&self, data: &[u8], aad: &str) -> Result<Vec<u8>> {
        decrypt(self.derive("encryption"), data, aad)
    }

    pub fn seal_signed(&self, plain: &[u8], aad: &str) -> Result<Vec<u8>> {
        let key = SigningKey::from_bytes(&self.signer.ok_or_else(|| anyhow!("lecture seule"))?);
        let mut out = self.seal(plain, aad)?;
        let sig = key.sign(&out).to_bytes();
        out.extend(sig);
        Ok(out)
    }
    pub fn open_signed(&self, data: &[u8], aad: &str) -> Result<Vec<u8>> {
        let at = data.len().checked_sub(64).ok_or_else(|| anyhow!("message trop court"))?;
        let sig = Signature::from_slice(&data[at..])?;
        VerifyingKey::from_bytes(&self.verifier)?.verify(&data[..at], &sig).map_err(|_| anyhow!("signature invalide"))?;
        self.open(&data[..at], aad)
    }

    /// Lien d'invitation. En lecture seule, il ne contient pas la clé de signature.
    pub fn invite(&self, relay: &str, root: &str, editor: bool) -> Result<String> {
        let (role, key) = match (editor, self.signer) {
            (true, Some(s)) => (1u8, s),
            (true, None) => bail!("seul un éditeur peut inviter un éditeur"),
            (false, _) => (0u8, self.verifier),
        };
        let mut b = vec![1u8, role];
        b.extend(self.secret);
        b.extend(key);
        b.push(root.len() as u8);
        b.extend(root.as_bytes());
        b.extend(relay.as_bytes());
        Ok(format!("creanote://rejoindre/{}", B64.encode(b)))
    }
    /// Lien d'une page montrée sur le web. Un navigateur n'envoie jamais ce qui suit le `#` : le
    /// serveur qui donne la page ne reçoit donc pas la clé. Pour une application plus ancienne,
    /// le même code est une invitation en lecture seule.
    pub fn page_link(&self, relay: &str, root: &str) -> String {
        let mut b = vec![1u8, 2];
        b.extend(self.secret);
        b.extend(self.verifier);
        b.push(root.len() as u8);
        b.extend(root.as_bytes());
        b.extend(relay.as_bytes());
        format!("{relay}/v/#{}", B64.encode(b))
    }
    /// Un lien de page, et non une invitation.
    pub fn is_page_link(link: &str) -> bool {
        B64.decode(Self::code(link)).is_ok_and(|b| b.get(1) == Some(&2))
    }
    /// Identifiant de la copie d'un tableau dans une page : ne révèle pas celui du tableau.
    pub fn page_board(&self, board: &str) -> String {
        B64.encode(&blake3::keyed_hash(&self.derive("page board"), board.as_bytes()).as_bytes()[..12])
    }
    fn code(link: &str) -> &str {
        link.trim().rsplit(['/', '#']).next().unwrap_or("")
    }
    pub fn from_invite(link: &str) -> Result<(Self, String, String)> {
        let b = B64.decode(Self::code(link)).map_err(|_| anyhow!("ce lien d'invitation n'est pas valide"))?;
        if b.len() < 68 || b[0] != 1 || b.len() < 67 + b[66] as usize {
            bail!("ce lien d'invitation est incomplet");
        }
        let secret: [u8; 32] = b[2..34].try_into()?;
        let key: [u8; 32] = b[34..66].try_into()?;
        let end = 67 + b[66] as usize;
        let root = String::from_utf8(b[67..end].to_vec())?;
        let relay = String::from_utf8(b[end..].to_vec())?;
        let keys = if b[1] == 1 {
            Keys { secret, signer: Some(key), verifier: SigningKey::from_bytes(&key).verifying_key().to_bytes() }
        } else {
            Keys { secret, signer: None, verifier: key }
        };
        Ok((keys, relay, root))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boxes_open_only_for_their_device() {
        let (sam, bo) = (Device(random()), Device(random()));
        let b = Device::seal_for(&sam.public(), b"nouvelle cle", "salle").unwrap();
        assert_eq!(sam.open_box(&b, "salle").unwrap(), b"nouvelle cle");
        assert!(bo.open_box(&b, "salle").is_err());
        assert!(sam.open_box(&b, "autre salle").is_err());
        assert!(Device::seal_for(&[0; 32], b"x", "salle").is_err());
        assert_ne!(sam.slot("a"), sam.slot("b"));
        // Une modification signée ne peut pas passer pour une carte de membre.
        let k = Keys::generate();
        assert!(k.open_signed(&k.seal_signed(b"x", "update").unwrap(), "card").is_err());
    }
    #[test]
    fn invite_roles_and_tampering() {
        let k = Keys::generate();
        let msg = k.seal_signed(b"secret", "update").unwrap();
        assert!(!msg.windows(6).any(|w| w == b"secret"));
        let (reader, relay, root) = Keys::from_invite(&k.invite("https://r.dev", "abc", false).unwrap()).unwrap();
        assert_eq!((relay.as_str(), root.as_str()), ("https://r.dev", "abc"));
        assert_eq!(reader.open_signed(&msg, "update").unwrap(), b"secret");
        assert!(reader.seal_signed(b"x", "update").is_err() && reader.write_token().is_none());
        assert_eq!(reader.room(), k.room());
        let (editor, ..) = Keys::from_invite(&k.invite("r", "abc", true).unwrap()).unwrap();
        assert_eq!(editor.write_token(), k.write_token());
        let link = k.page_link("https://r.dev", "abc");
        assert!(link.starts_with("https://r.dev/v/#") && Keys::is_page_link(&link) && !Keys::is_page_link(&k.invite("r", "abc", false).unwrap()));
        let (page, relay, root) = Keys::from_invite(&link).unwrap();
        assert_eq!((relay.as_str(), root.as_str(), page.room()), ("https://r.dev", "abc", k.room()));
        assert!(page.signer.is_none() && page.open_signed(&msg, "update").is_ok());
        let mut bad = msg.clone();
        bad[30] ^= 1;
        assert!(reader.open_signed(&bad, "update").is_err());
        // Un lecteur qui signe avec sa propre clé est rejeté.
        let mut fake = reader.clone();
        fake.signer = Some(random());
        assert!(k.open_signed(&fake.seal_signed(b"x", "update").unwrap(), "update").is_err());
    }
}
