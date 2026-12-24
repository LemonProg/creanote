//! Ce qui dépend de l'endroit où tourne le cœur : horloge, tâches de fond et WebSocket. Une
//! version pour le Mac (tokio), une pour le navigateur d'un téléphone.
use anyhow::Result;
use std::time::Duration;

/// Ce que dit la connexion au relais.
pub enum Heard {
    Data(Vec<u8>),
    /// Battement de cœur : la connexion vit.
    Beat,
    /// Fermée par le relais : plus de place dans cette salle.
    Full,
}
/// Code de fermeture que le relais donne alors.
const FULL: u16 = 4013;

pub fn http() -> reqwest::Client {
    let b = reqwest::Client::builder();
    // Le navigateur impose son propre nom et ses propres délais.
    #[cfg(not(target_arch = "wasm32"))]
    let b = b.user_agent("Mozilla/5.0 (Macintosh) CreaNote").timeout(Duration::from_secs(60));
    b.build().expect("client HTTP")
}

#[cfg(not(target_arch = "wasm32"))]
mod here {
    use super::*;
    use futures_util::{SinkExt, StreamExt, stream::{SplitSink, SplitStream}};
    use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, tungstenite::{Message, client::IntoClientRequest, http::HeaderValue}};

    pub use tokio::{spawn, time::{Instant, interval, sleep, sleep_until}};
    type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;
    pub struct Tx(SplitSink<Ws, Message>);
    pub struct Rx(SplitStream<Ws>);

    pub async fn connect(url: &str, token: &str) -> Result<(Tx, Rx)> {
        let mut req = url.into_client_request()?;
        req.headers_mut().insert("authorization", HeaderValue::from_str(&format!("Bearer {token}"))?);
        let (ws, _) = tokio::time::timeout(Duration::from_secs(20), tokio_tungstenite::connect_async(req)).await??;
        let (tx, rx) = ws.split();
        Ok((Tx(tx), Rx(rx)))
    }
    impl Tx {
        pub async fn send(&mut self, m: Vec<u8>) -> Result<()> {
            Ok(self.0.send(Message::binary(m)).await?)
        }
        pub async fn beat(&mut self) -> Result<()> {
            Ok(self.0.send(Message::text("ping")).await?)
        }
    }
    impl Rx {
        /// `None` : connexion fermée.
        pub async fn next(&mut self) -> Result<Option<Heard>> {
            Ok(match self.0.next().await.transpose()? {
                Some(Message::Binary(b)) => Some(Heard::Data(b.into())),
                Some(Message::Close(Some(c))) if u16::from(c.code) == FULL => Some(Heard::Full),
                None | Some(Message::Close(_)) => None,
                _ => Some(Heard::Beat),
            })
        }
    }
    pub fn unix_ms() -> i64 {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
    }
}

#[cfg(target_arch = "wasm32")]
mod here {
    use super::*;
    use anyhow::anyhow;
    use tokio::sync::mpsc;
    use wasm_bindgen::{JsCast, closure::Closure};
    use web_sys::{BinaryType, CloseEvent, MessageEvent, WebSocket};

    pub use wasm_bindgen_futures::spawn_local as spawn;
    pub use wasmtimer::{std::Instant, tokio::{interval, sleep, sleep_until}};

    enum Event {
        Open,
        Heard(Heard),
        Closed,
    }
    /// Ferme la connexion et oublie ses rappels quand plus personne ne s'en sert.
    pub struct Tx {
        ws: WebSocket,
        _on: (Closure<dyn FnMut()>, Closure<dyn FnMut(MessageEvent)>, Closure<dyn FnMut(CloseEvent)>),
    }
    pub struct Rx(mpsc::UnboundedReceiver<Event>);
    impl Drop for Tx {
        fn drop(&mut self) {
            self.ws.set_onopen(None);
            self.ws.set_onmessage(None);
            self.ws.set_onclose(None);
            let _ = self.ws.close();
        }
    }

    pub async fn connect(url: &str, token: &str) -> Result<(Tx, Rx)> {
        let odd = |_| anyhow!("connexion impossible");
        // Un navigateur ne laisse pas choisir les en-têtes d'une WebSocket : le jeton passe par le « protocole ».
        let list = js_sys::Array::of2(&"creanote".into(), &token.into());
        let ws = WebSocket::new_with_str_sequence(url, &list).map_err(odd)?;
        ws.set_binary_type(BinaryType::Arraybuffer);
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (a, b, c) = (tx.clone(), tx.clone(), tx);
        let open = Closure::<dyn FnMut()>::new(move || drop(a.send(Event::Open)));
        let msg = Closure::<dyn FnMut(MessageEvent)>::new(move |e: MessageEvent| {
            let m = match e.data().dyn_into::<js_sys::ArrayBuffer>() {
                Ok(d) => Heard::Data(js_sys::Uint8Array::new(&d).to_vec()),
                Err(_) => Heard::Beat,
            };
            drop(b.send(Event::Heard(m)))
        });
        let close = Closure::<dyn FnMut(CloseEvent)>::new(move |e: CloseEvent| {
            if e.code() == FULL {
                drop(c.send(Event::Heard(Heard::Full)));
            }
            drop(c.send(Event::Closed))
        });
        ws.set_onopen(Some(open.as_ref().unchecked_ref()));
        ws.set_onmessage(Some(msg.as_ref().unchecked_ref()));
        ws.set_onclose(Some(close.as_ref().unchecked_ref()));
        let tx = Tx { ws, _on: (open, msg, close) };
        tokio::select! {
            e = rx.recv() => match e {
                Some(Event::Open) => Ok((tx, Rx(rx))),
                _ => Err(anyhow!("connexion refusée")),
            },
            _ = sleep(Duration::from_secs(20)) => Err(anyhow!("le serveur ne répond pas")),
        }
    }
    impl Tx {
        pub async fn send(&mut self, m: Vec<u8>) -> Result<()> {
            self.ws.send_with_u8_array(&m).map_err(|_| anyhow!("connexion coupée"))
        }
        pub async fn beat(&mut self) -> Result<()> {
            self.ws.send_with_str("ping").map_err(|_| anyhow!("connexion coupée"))
        }
    }
    impl Rx {
        pub async fn next(&mut self) -> Result<Option<Heard>> {
            Ok(match self.0.recv().await {
                Some(Event::Heard(m)) => Some(m),
                Some(Event::Open) => Some(Heard::Beat),
                Some(Event::Closed) | None => None,
            })
        }
    }
    pub fn unix_ms() -> i64 {
        js_sys::Date::now() as i64
    }
}
pub use here::*;
