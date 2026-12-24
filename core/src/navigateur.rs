//! Le cœur dans le navigateur d'un téléphone. Une page web n'a ni dossier Téléchargements, ni accès
//! aux autres sites, ni Claude : ces commandes restent sur le Mac.
use crate::{App, core::Sink};
use anyhow::{Result, bail};
use serde_json::Value;
use std::{path::Path, sync::Arc};

impl crate::core::Core {
    pub fn claude_here(&self, _: &str) -> Result<u8> {
        Ok(0)
    }
}

impl App {
    pub fn start(sink: Sink) -> Result<Arc<Self>> {
        Self::open(Path::new(""), sink, |core, sink| App {
            core: core.into(),
            sink,
            links: Default::default(),
            transfers: Default::default(),
            show: Default::default(),
            copy: Default::default(),
        })
    }
    /// Ouvre une seule page, pour quelqu'un qui n'a pas l'application. Rien n'est gardé après l'onglet.
    pub fn show_page(self: &Arc<Self>, code: &str, relay: &str) -> Result<()> {
        let id = self.core.lock().unwrap().enter_page(code, relay)?;
        self.connect(&id);
        Ok(())
    }
    pub(crate) fn spawn(&self, f: impl Future<Output = ()> + 'static) {
        crate::net::spawn(f);
    }

    pub async fn rpc(self: &Arc<Self>, cmd: &str, a: Value) -> Result<Value> {
        match cmd {
            "people" | "join" => self.online(cmd, a).await,
            "share" | "revoke" | "sync_start" | "device_drop" | "page_on" | "page_off" | "unshare" => bail!("Cela se fait depuis ton Mac."),
            "claude" | "claude_set" | "claude_undo" | "palette" | "cover" | "archive" | "preview" | "fetch_image" | "geocode" | "export" => {
                bail!("Cette fonction n'existe que sur ton Mac.")
            }
            _ => self.local(cmd, a),
        }
    }

    /// Fichier affiché. S'il n'est pas encore ici, il est demandé au relais : `t: "file"` annoncera son arrivée.
    pub fn file(&self, hash: &str) -> Option<Vec<u8>> {
        let core = self.core.lock().unwrap();
        if let Some(d) = core.store.read_file(hash) {
            return Some(d);
        }
        let projects = core.projects().unwrap_or_default();
        drop(core);
        if self.transfers.wanted.lock().unwrap().insert(hash.into()) {
            for p in projects {
                let _ = self.kick(&p.id, crate::sync::Cmd::Fetch);
            }
        }
        None
    }
}
