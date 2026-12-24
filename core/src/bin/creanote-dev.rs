//! Version de développement : la même application, servie à un navigateur local.
//! `creanote-dev <dossier de données> <port> [dossier de l'interface]`
use axum::{
    Router,
    body::Bytes,
    extract::{Path, Query, State, WebSocketUpgrade, ws::Message},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use creanote_core::{App, read_range};
use serde_json::{Value, json};
use std::{collections::HashMap, path::PathBuf, sync::Arc};
use tokio::sync::broadcast;

type S = (Arc<App>, broadcast::Sender<String>, PathBuf);

fn reply(r: anyhow::Result<Value>) -> Response {
    match r {
        Ok(v) => axum::Json(json!({"ok": v})).into_response(),
        Err(e) => axum::Json(json!({"err": creanote_core::langue::t(&e.to_string())})).into_response(),
    }
}

async fn rpc(State((app, ..)): State<S>, Path(cmd): Path<String>, body: Bytes) -> Response {
    let args: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    // Réglé par la coquille Mac dans l'application.
    if cmd == "browser_on" {
        return reply(app.browser_on(args["on"] == true).map(|_| Value::Null));
    }
    reply(tokio::task::spawn_blocking(move || app.rpc(&cmd, args)).await.unwrap())
}

async fn bytes(State((app, ..)): State<S>, Path(cmd): Path<String>, Query(q): Query<HashMap<String, String>>, body: Bytes) -> Response {
    let name = q.get("name").cloned().unwrap_or_default();
    reply(tokio::task::spawn_blocking(move || app.bytes(&cmd, &name, &body)).await.unwrap())
}

async fn file(State((app, ..)): State<S>, Path(hash): Path<String>, Query(q): Query<HashMap<String, String>>, h: HeaderMap) -> Response {
    let w = q.get("w").and_then(|w| w.parse().ok());
    let mime = q.get("t").cloned().unwrap_or_else(|| "image/*".into());
    let range = h.get(header::RANGE).and_then(|v| v.to_str().ok()).map(String::from);
    tokio::task::spawn_blocking(move || {
        let Some(path) = app.file(&hash, w) else { return StatusCode::NOT_FOUND.into_response() };
        match read_range(&path, range.as_deref()) {
            Ok((d, None)) => ([(header::CONTENT_TYPE, mime)], d).into_response(),
            Ok((d, Some((a, b, n)))) => {
                (StatusCode::PARTIAL_CONTENT, [(header::CONTENT_TYPE, mime), (header::CONTENT_RANGE, format!("bytes {a}-{b}/{n}"))], d).into_response()
            }
            Err(_) => StatusCode::RANGE_NOT_SATISFIABLE.into_response(),
        }
    })
    .await
    .unwrap()
}

async fn events(State((_, tx, _)): State<S>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(async move |mut sock| {
        let mut rx = tx.subscribe();
        while let Ok(m) = rx.recv().await {
            if sock.send(Message::text(m)).await.is_err() {
                return;
            }
        }
    })
}

async fn ui(State((_, _, dir)): State<S>, uri: axum::http::Uri) -> Response {
    let name = uri.path().trim_start_matches('/');
    let name = if name.is_empty() { "index.html" } else { name };
    if name.contains("..") {
        return StatusCode::NOT_FOUND.into_response();
    }
    match tokio::fs::read(dir.join(name)).await {
        Ok(d) => ([(header::CONTENT_TYPE, mime_guess::from_path(name).first_or_octet_stream().to_string())], d).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    // `creanote-dev --mcp <dossier de données>` : le relais que lancerait Claude.
    if args.get(1).is_some_and(|a| a == "--mcp") {
        return creanote_core::mcp::bridge(args.get(2).map(PathBuf::from).unwrap_or_default().as_path(), || anyhow::bail!("CreaNote n'est pas ouvert."));
    }
    // Lancé par un navigateur, comme l'application : le dossier de données vient de l'environnement.
    if args.get(1).is_some_and(|a| a.starts_with("chrome-extension://")) {
        let dir = PathBuf::from(std::env::var_os("CREANOTE_DONNEES").unwrap_or_default());
        return creanote_core::capture::bridge(&dir, &args[1], || anyhow::bail!("CreaNote n'est pas ouvert."));
    }
    // `creanote-dev --extension <dossier de l'extension> <données du navigateur>`
    if let [_, flag, folder, data] = &args[..] && flag == "--extension" {
        creanote_core::capture::write_extension(folder.as_ref())?;
        return creanote_core::capture::allow(data.as_ref(), &std::env::current_exe()?);
    }
    let dir = PathBuf::from(args.get(1).map(String::as_str).unwrap_or("./donnees"));
    let port = args.get(2).map(String::as_str).unwrap_or("7700");
    let ui_dir = PathBuf::from(args.get(3).map(String::as_str).unwrap_or("ui/dist"));
    let (tx, _) = broadcast::channel::<String>(4096);
    let out = tx.clone();
    let app = App::start(&dir, dir.join("Telechargements"), Arc::new(move |v: Value| drop(out.send(v.to_string()))))?;
    let state: S = (app, tx, ui_dir);
    let router = Router::new()
        .route("/rpc/{cmd}", post(rpc))
        .route("/bytes/{cmd}", post(bytes))
        .route("/file/{hash}", get(file))
        .route("/events", get(events))
        .fallback(ui)
        .layer(axum::extract::DefaultBodyLimit::disable())
        .with_state(state);
    tokio::runtime::Runtime::new()?.block_on(async {
        // Uniquement sur cette machine, jamais sur le réseau.
        let l = tokio::net::TcpListener::bind(format!("127.0.0.1:{port}")).await?;
        println!("http://{}", l.local_addr()?);
        Ok(axum::serve(l, router).await?)
    })
}
