//! Mises à jour : CreaNote lit un petit fichier sur le serveur, sans rien lui envoyer d'autre que cette
//! demande, puis n'installe qu'une archive signée par la clé rangée dans le Trousseau du Mac qui publie.
use serde_json::{Value, json};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use creanote_core::langue::t;
use tauri_plugin_updater::{Error, Update, UpdaterExt};

async fn latest(app: &AppHandle) -> Result<Option<Update>, String> {
    let unreachable = |e: Error| {
        eprintln!("recherche de mise à jour : {e}");
        t("Impossible de vérifier les mises à jour. Réessaie quand tu auras internet.")
    };
    app.updater_builder().timeout(Duration::from_secs(15)).build().map_err(unreachable)?.check().await.map_err(unreachable)
}

/// Ouverte depuis l'image disque, ou mise à l'écart par macOS, l'app est en lecture seule : rien ne s'y remplace.
fn misplaced() -> bool {
    std::env::current_exe().is_ok_and(|p| p.starts_with("/Volumes/CreaNote") || p.to_string_lossy().contains("/AppTranslocation/"))
}

#[tauri::command]
pub fn version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<Value>, String> {
    Ok(latest(&app).await?.map(|u| json!({"version": u.version, "notes": u.body, "misplaced": misplaced()})))
}

/// Télécharge, vérifie la signature, remplace l'application puis la relance.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let update = latest(&app).await?.ok_or_else(|| t("CreaNote est déjà à jour."))?;
    let (mut done, mut shown) = (0u64, 0);
    let progress = |n: usize, total: Option<u64>| {
        done += n as u64;
        let pct = total.filter(|t| *t > 0).map_or(0, |t| (done * 100 / t).min(100));
        if pct > shown {
            shown = pct;
            let _ = app.emit("core", json!({"t": "update", "pct": pct}));
        }
    };
    update.download_and_install(progress, || {}).await.map_err(|e| {
        eprintln!("mise à jour refusée : {e}");
        t(match e {
            Error::Minisign(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => "Mise à jour refusée : sa signature n'est pas la bonne. Rien n'a été changé.",
            _ => "La mise à jour n'a pas pu s'installer. Tu peux réessayer, ou la télécharger depuis le site.",
        })
    })?;
    let last = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || crate::settle(&last)).await;
    // Passe par la fermeture normale, qui range les données avant de relancer.
    app.request_restart();
    Ok(())
}
