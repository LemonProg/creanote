#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Coquille de bureau : une fenêtre, le cœur Rust, et le strict nécessaire du système.
use creanote_core::{App, capture, langue::{self, t}, read_range};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    http::{Request, Response, StatusCode, header},
    ipc::InvokeBody,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

mod update;

/// Lien d'invitation reçu avant que l'interface soit prête.
#[derive(Default)]
struct Pending(Mutex<Option<String>>);

/// Prévenu quand l'interface a fini d'enregistrer, avant une fermeture.
#[derive(Default)]
struct Closing(Mutex<Option<mpsc::Sender<()>>>);

type Core<'a> = tauri::State<'a, Arc<App>>;
type Reply = Result<Value, String>;

async fn heavy(f: impl FnOnce() -> anyhow::Result<Value> + Send + 'static) -> Reply {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?.map_err(|e| t(&e.to_string()))
}

#[tauri::command]
async fn rpc(core: Core<'_>, cmd: String, args: Value) -> Reply {
    let app = core.inner().clone();
    heavy(move || app.rpc(&cmd, args)).await
}

/// Octets bruts (fichiers ajoutés, exports), sans passer par du JSON.
#[tauri::command]
async fn bytes(core: Core<'_>, request: tauri::ipc::Request<'_>) -> Reply {
    let head = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let InvokeBody::Raw(data) = request.body() else { return Err("données attendues".into()) };
    let (app, data, cmd) = (core.inner().clone(), data.clone(), head("cmd"));
    let name = percent_encoding::percent_decode_str(&head("name")).decode_utf8_lossy().into_owned();
    heavy(move || app.bytes(&cmd, &name, &data)).await
}

/// Confie une cible au système : jamais d'interpréteur de commandes entre les deux.
fn system_open(args: &[&std::ffi::OsStr]) -> Result<(), String> {
    let tool = if cfg!(target_os = "macos") { "/usr/bin/open" } else { "xdg-open" };
    Command::new(tool).args(args).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external(target: String) -> Result<(), String> {
    if !["https://", "http://", "mailto:"].iter().any(|p| target.to_ascii_lowercase().starts_with(p)) {
        return Err("lien refusé".into());
    }
    system_open(&[target.as_ref()])
}

#[tauri::command]
fn reveal(path: String) -> Result<(), String> {
    show_in_folder(Path::new(&path))
}
fn show_in_folder(path: &Path) -> Result<(), String> {
    if cfg!(target_os = "macos") { system_open(&["-R".as_ref(), path.as_os_str()]) } else { system_open(&[path.parent().unwrap_or(path).as_os_str()]) }
}

/// Un fichier reçu d'un collaborateur peut être un programme : seuls les formats de documents
/// et de médias s'ouvrent directement, le reste est seulement montré dans le Finder.
const SAFE: &str = " pdf png jpg jpeg gif webp heic tif tiff bmp svg txt md csv tsv rtf doc docx xls xlsx ppt pptx pages numbers key odt ods odp epub mp3 wav m4a aac flac ogg mp4 mov m4v webm mkv psd ai eps indd fig sketch blend obj stl fbx glb ttf otf zip json xml srt ";

#[tauri::command]
async fn open_file(app: AppHandle, core: Core<'_>, hash: String, name: String) -> Result<(), String> {
    let src = core.file(&hash, None).ok_or_else(|| t("Ce fichier n'est pas encore arrivé sur ce Mac."))?;
    let clean: String = name.chars().map(|c| if c == '/' || c == ':' || c.is_control() { '-' } else { c }).collect();
    let clean = clean.trim_start_matches('.');
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("ouverts").join(&hash);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dst = dir.join(if clean.is_empty() { "fichier" } else { clean });
    std::fs::copy(src, &dst).map_err(|e| e.to_string())?;
    let ext = dst.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !ext.is_empty() && SAFE.split(' ').any(|x| x == ext) { system_open(&[dst.as_os_str()]) } else { show_in_folder(&dst) }
}

/// Chemin durable de l'application : ni l'image disque, ni la copie temporaire de macOS.
fn own_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let p = exe.to_string_lossy();
    if p.starts_with("/Volumes/") || p.contains("/AppTranslocation/") {
        return Err(t("Glisse d'abord CreaNote dans le dossier Applications, puis rouvre-le."));
    }
    Ok(exe)
}
/// Ouvre l'extension CreaNote dans l'application Claude, qui demande confirmation avant de l'installer.
#[tauri::command]
async fn link_claude(app: AppHandle) -> Result<(), String> {
    let exe = own_path()?;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    heavy(move || {
        let file = dir.join("CreaNote.mcpb");
        std::fs::create_dir_all(&dir)?;
        std::fs::write(&file, creanote_core::mcp::extension(&exe, include_bytes!("../icons/128x128@2x.png"))?)?;
        let ok = Command::new("/usr/bin/open").args(["-b", "com.anthropic.claudefordesktop"]).arg(&file).status()?.success();
        if !ok {
            anyhow::bail!("L'application Claude est introuvable sur ce Mac. Installe-la depuis claude.ai/download, puis recommence.");
        }
        Ok(Value::Null)
    })
    .await
    .map(|_| ())
}
/// Commande à coller dans un terminal pour relier Claude Code.
#[tauri::command]
fn claude_command() -> Result<String, String> {
    Ok(format!("claude mcp add --scope user creanote -- '{}' --mcp", own_path()?.to_string_lossy().replace('\'', "'\\''")))
}

/// Mode relais, lancé par Claude : aucune fenêtre, seulement des messages vers l'application.
fn relay_claude() -> anyhow::Result<()> {
    creanote_core::mcp::bridge(&data_dir(), launch)
}
fn home() -> PathBuf {
    std::env::var_os("HOME").unwrap_or_default().into()
}
/// Dossier de données, trouvé sans démarrer l'application.
fn data_dir() -> PathBuf {
    let data = if cfg!(target_os = "macos") { home().join("Library/Application Support") } else { home().join(".local/share") };
    std::env::var_os("CREANOTE_DONNEES").map(Into::into).unwrap_or_else(|| data.join("app.creanote.bureau"))
}
/// Ouvre l'application en arrière-plan.
fn launch() -> anyhow::Result<()> {
    let exe = std::env::current_exe()?;
    match exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")) {
        Some(bundle) => Command::new("/usr/bin/open").arg("-g").arg(bundle).status()?,
        None => anyhow::bail!("CreaNote n'est pas ouvert."),
    };
    Ok(())
}

// --- Capture depuis le navigateur ---

/// Dossier à glisser dans le navigateur, qui le relit à chaque démarrage.
fn extension_dir() -> PathBuf {
    data_dir().join("Extension CreaNote")
}
/// Range l'extension et autorise les navigateurs de ce Mac à lancer cette application pour elle.
fn write_browser() -> anyhow::Result<()> {
    let exe = own_path().map_err(anyhow::Error::msg)?;
    capture::write_extension(&extension_dir())?;
    for b in capture::browsers(&home()) {
        capture::allow(&capture::data(&home(), b), &exe)?;
    }
    Ok(())
}
#[tauri::command]
async fn browser_link(core: Core<'_>) -> Reply {
    let app = core.inner().clone();
    heavy(move || {
        write_browser()?;
        app.browser_on(true)?;
        let l: Vec<Value> = capture::browsers(&home()).iter().map(|b| json!({"id": b.id, "name": b.name})).collect();
        Ok(json!(l))
    })
    .await
}
#[tauri::command]
async fn browser_unlink(core: Core<'_>) -> Reply {
    let app = core.inner().clone();
    heavy(move || {
        for b in capture::browsers(&home()) {
            capture::forbid(&capture::data(&home(), b));
        }
        app.browser_on(false).map(|_| Value::Null)
    })
    .await
}
/// Page des extensions d'un navigateur de la liste, ou dossier à y glisser.
#[tauri::command]
fn browser_open(id: Option<String>) -> Result<(), String> {
    match id {
        None => show_in_folder(&extension_dir()),
        Some(id) => {
            let b = capture::browsers(&home()).into_iter().find(|b| b.id == id).ok_or("navigateur inconnu")?;
            system_open(&["-b".as_ref(), b.id.as_ref(), "chrome://extensions".as_ref()])
        }
    }
}

/// Choisi dans la fenêtre du système : c'est aussi ce qui autorise CreaNote à y écrire.
#[tauri::command]
async fn pick_folder(app: AppHandle, window: WebviewWindow) -> Result<Option<String>, String> {
    let ask = app.dialog().file().set_parent(&window).set_title(t("Où est ta sauvegarde, ou où la mettre ?"));
    let dir = tauri::async_runtime::spawn_blocking(move || ask.blocking_pick_folder()).await.map_err(|e| e.to_string())?;
    dir.map(|d| d.into_path().map(|p| p.to_string_lossy().into_owned()).map_err(|e| e.to_string())).transpose()
}
#[tauri::command]
async fn restart(app: AppHandle) {
    let last = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || settle(&last)).await;
    app.request_restart();
}

#[tauri::command]
fn print(window: WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}
#[tauri::command]
fn zoom(window: WebviewWindow, factor: f64) -> Result<(), String> {
    window.set_zoom(factor.clamp(0.5, 2.0)).map_err(|e| e.to_string())
}
#[tauri::command]
fn pending(p: tauri::State<'_, Pending>) -> Option<String> {
    p.0.lock().unwrap().take()
}

#[tauri::command]
fn settled(c: tauri::State<'_, Closing>) {
    if let Some(tx) = c.0.lock().unwrap().take() {
        let _ = tx.send(());
    }
}
/// Laisse l'interface enregistrer la saisie ou le dessin en cours. Bloquée, elle ne retient pas plus de deux secondes.
fn settle(app: &AppHandle) {
    let (tx, rx) = mpsc::channel();
    *app.state::<Closing>().0.lock().unwrap() = Some(tx);
    let _ = app.emit("core", json!({"t": "closing"}));
    let _ = rx.recv_timeout(Duration::from_secs(2));
}
fn quit(app: &AppHandle) {
    // Déjà en train de se fermer : un second ⌘Q n'y change rien.
    if app.state::<Closing>().0.lock().unwrap().is_some() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        settle(&app);
        app.exit(0);
    });
}
fn front(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// `creafile://localhost/<empreinte>?w=<largeur>&t=<type>` : images et médias, lus par morceaux.
fn serve(core: &Arc<App>, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let mut out = Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*").header("X-Content-Type-Options", "nosniff");
    let hash = req.uri().path().trim_matches('/');
    let query = |k: &str| {
        let q = req.uri().query()?.split('&').find_map(|p| p.strip_prefix(k)?.strip_prefix('='))?;
        Some(percent_encoding::percent_decode_str(q).decode_utf8_lossy().into_owned())
    };
    let width = query("w").and_then(|w| w.parse().ok());
    // Un média n'est jamais servi comme une page.
    let mime = query("t").filter(|t| ["image/", "video/", "audio/"].iter().any(|p| t.starts_with(p)));
    let Some(path) = core.file(hash, width) else { return out.status(StatusCode::NOT_FOUND).body(vec![]).unwrap() };
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    out = out.header(header::ACCEPT_RANGES, "bytes");
    match read_range(&path, range) {
        Ok((data, part)) => {
            let sniff = || match &data[..data.len().min(12)] {
                [0x89, b'P', b'N', b'G', ..] => "image/png",
                [0xff, 0xd8, ..] => "image/jpeg",
                [b'G', b'I', b'F', ..] => "image/gif",
                [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P'] => "image/webp",
                [b'<', ..] => "image/svg+xml",
                _ => "application/octet-stream",
            };
            out = out.header(header::CONTENT_TYPE, mime.unwrap_or_else(|| sniff().into()));
            if let Some((a, b, n)) = part {
                out = out.status(StatusCode::PARTIAL_CONTENT).header(header::CONTENT_RANGE, format!("bytes {a}-{b}/{n}"));
            }
            out.body(data).unwrap()
        }
        Err(_) => out.status(StatusCode::RANGE_NOT_SATISFIABLE).body(vec![]).unwrap(),
    }
}

fn invited(app: &AppHandle, link: &str) {
    if !link.starts_with("creanote://rejoindre/") {
        return;
    }
    *app.state::<Pending>().0.lock().unwrap() = Some(link.into());
    let _ = app.emit("core", json!({"t": "link"}));
    front(app);
}

fn main() {
    // Celle du Mac, jusqu'à ce que les réglages en décident autrement.
    langue::set(&sys_locale::get_locale().unwrap_or_else(|| "en".into()));
    if std::env::args().any(|a| a == "--mcp") {
        if let Err(e) = relay_claude() {
            eprintln!("{e}");
        }
        return;
    }
    // Le navigateur lance l'application ainsi quand l'extension CreaNote a quelque chose à remettre.
    if let Some(origin) = std::env::args().nth(1).filter(|a| a.starts_with("chrome-extension://")) {
        if let Err(e) = capture::bridge(&data_dir(), &origin, launch) {
            eprintln!("{e}");
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| front(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(Pending::default())
        .manage(Closing::default())
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                quit(w.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![rpc, bytes, open_external, open_file, reveal, pick_folder, restart, print, zoom, pending, settled, link_claude, claude_command, browser_link, browser_unlink, browser_open, update::version, update::update_check, update::update_install])
        .register_asynchronous_uri_scheme_protocol("creafile", |ctx, req, res| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                res.respond(match app.try_state::<Arc<App>>() {
                    Some(core) => serve(&core, req),
                    None => Response::builder().status(503).body(vec![]).unwrap(),
                })
            });
        })
        .setup(|app| {
            let h = app.handle().clone();
            // CREANOTE_DONNEES sert aux essais, pour ne jamais toucher aux vraies données.
            let dir = std::env::var_os("CREANOTE_DONNEES").map(Into::into).map_or_else(|| app.path().app_data_dir(), Ok)?;
            let downloads = app.path().download_dir().unwrap_or_else(|_| dir.clone());
            let sink = {
                let h = h.clone();
                move |v: Value| {
                    if v["t"] == "notice" && !h.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false)) {
                        let _ = h.notification().builder().title("CreaNote").body(v["body"].as_str().unwrap_or_default()).show();
                    }
                    if v["t"] == "show" {
                        front(&h);
                    }
                    let _ = h.emit("core", v);
                }
            };
            let core = App::start(&dir, downloads, Arc::new(sink))?;
            // Après une mise à jour, l'extension suit la version de l'application.
            if core.browser_state()["on"] == true {
                std::thread::spawn(|| {
                    if let Err(e) = write_browser() {
                        eprintln!("extension du navigateur non mise à jour : {e}");
                    }
                });
            }
            app.manage(core);

            let links = h.clone();
            app.deep_link().on_open_url(move |e| e.urls().iter().for_each(|u| invited(&links, u.as_str())));
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                urls.iter().for_each(|u| invited(&h, u.as_str()));
            }

            #[cfg(target_os = "macos")]
            menu(app)?;

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("CreaNote")
                .inner_size(1360.0, 860.0)
                .min_inner_size(760.0, 520.0)
                .initialization_script(format!("var CREANOTE_LANG = \"{}\"", langue::code()))
                // Les fichiers déposés arrivent à la page comme dans un navigateur.
                .disable_drag_drop_handler()
                // La fenêtre ne quitte jamais l'application ; les liens passent par le navigateur du système.
                .on_navigation(|u| {
                    u.scheme() == "tauri" || matches!(u.host_str(), Some("tauri.localhost" | "www.openstreetmap.org" | "www.youtube-nocookie.com" | "player.vimeo.com")) || u.as_str() == "about:blank"
                });
            #[cfg(target_os = "macos")]
            let window = window.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(16.0, 24.0));
            window.build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("CreaNote n'a pas pu démarrer")
        .run(|app, e| {
            if let RunEvent::Exit = e {
                if let Some(core) = app.try_state::<Arc<App>>() {
                    core.stop();
                }
            }
        });
}

/// Pas d'entrée « Annuler » du système : ⌘Z appartient à l'historique des tableaux.
#[cfg(target_os = "macos")]
fn menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    // L'entrée « Quitter » du système ferme l'application sans prévenir l'interface.
    let leave = MenuItemBuilder::with_id("quit", t("Quitter CreaNote")).accelerator("Cmd+Q").build(app)?;
    let own = SubmenuBuilder::new(app, "CreaNote").about(None).separator().services().separator().hide().hide_others().show_all().separator().item(&leave).build()?;
    let edit = SubmenuBuilder::new(app, t("Édition")).cut().copy().paste().select_all().build()?;
    let win = SubmenuBuilder::new(app, t("Fenêtre")).minimize().maximize().fullscreen().separator().close_window().build()?;
    app.set_menu(MenuBuilder::new(app).items(&[&own, &edit, &win]).build()?)?;
    app.on_menu_event(|app, e| {
        if e.id() == "quit" {
            quit(app);
        }
    });
    Ok(())
}
