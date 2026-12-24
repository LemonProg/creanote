//! Le cœur de CreaNote dans un navigateur : ce que le « worker » de la page appelle.
#![cfg(target_arch = "wasm32")]
use creanote_core::App;
use serde_json::Value;
use sqlite_wasm_vfs::sahpool::{OpfsSAHPoolCfg, install};
use std::{cell::RefCell, sync::Arc};
use wasm_bindgen::prelude::*;

thread_local!(static APP: RefCell<Option<Arc<App>>> = const { RefCell::new(None) });

fn app() -> Result<Arc<App>, JsError> {
    APP.with_borrow(|a| a.clone()).ok_or_else(|| JsError::new("CreaNote n'est pas ouvert."))
}
fn odd(e: impl std::fmt::Display) -> JsError {
    JsError::new(&creanote_core::langue::t(&e.to_string()))
}

/// À appeler avant tout : l'accueil prend son nom à la création.
#[wasm_bindgen]
pub fn speak(lang: &str) {
    creanote_core::langue::set(lang);
}

/// Ouvre les données de ce téléphone. `sink` reçoit chaque événement, en JSON.
#[wasm_bindgen]
pub async fn start(sink: js_sys::Function) -> Result<(), JsError> {
    console_error_panic_hook::set_once();
    install::<sqlite_wasm_rs::WasmOsCallback>(&OpfsSAHPoolCfg::default(), true).await.map_err(odd)?;
    launch(sink)?;
    Ok(())
}
/// Ouvre une page partagée par son lien. Tout reste en mémoire : rien n'est écrit chez le visiteur.
#[wasm_bindgen]
pub fn show(code: &str, relay: &str, sink: js_sys::Function) -> Result<(), JsError> {
    console_error_panic_hook::set_once();
    launch(sink)?.show_page(code, relay).map_err(odd)
}

fn launch(sink: js_sys::Function) -> Result<Arc<App>, JsError> {
    // Une page web n'a qu'un fil : rien ne quitte jamais celui-ci.
    struct Here(js_sys::Function);
    unsafe impl Send for Here {}
    unsafe impl Sync for Here {}
    let sink = Here(sink);
    let app = App::start(Arc::new(move |v: Value| {
        let Here(f) = &sink;
        let _ = f.call1(&JsValue::NULL, &v.to_string().into());
    }))
    .map_err(odd)?;
    APP.set(Some(app.clone()));
    Ok(app)
}

#[wasm_bindgen]
pub async fn rpc(cmd: String, args: String) -> Result<String, JsError> {
    let args = serde_json::from_str(&args)?;
    Ok(app()?.rpc(&cmd, args).await.map_err(odd)?.to_string())
}

#[wasm_bindgen]
pub fn add_file(name: &str, data: &[u8]) -> Result<String, JsError> {
    Ok(app()?.add_file(data, name).map_err(odd)?.to_string())
}

#[wasm_bindgen]
pub fn file(hash: &str) -> Result<Option<Vec<u8>>, JsError> {
    Ok(app()?.file(hash))
}
