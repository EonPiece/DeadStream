use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

static STORAGE_CACHE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn resolve_storage_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data directory: {e}"))?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Could not create app data directory: {e}"))?;
    Ok(dir.join("storage.json"))
}

pub fn load_all_storage_sync(app: &AppHandle) -> Result<HashMap<String, String>, String> {
    let mut cache = STORAGE_CACHE.lock().map_err(|e| e.to_string())?;
    if let Some(data) = cache.as_ref() {
        return Ok(data.clone());
    }

    let path = resolve_storage_path(app)?;
    if !path.exists() {
        // Transparent migration from legacy com.deadsteam.client if present
        if let Some(parent) = path.parent().and_then(|p| p.parent()) {
            let legacy_path = parent.join("com.deadsteam.client").join("storage.json");
            if legacy_path.exists() {
                if let Ok(legacy_contents) = fs::read_to_string(&legacy_path) {
                    let sanitized = legacy_contents
                        .replace("deadsteam:", "deadstream:")
                        .replace("deadsteam-backend.unt1tletalks.workers.dev", "deadstream-backend.unt1tletalks.workers.dev");
                    let _ = fs::write(&path, &sanitized);
                }
            }
        }
    }

    if !path.exists() {
        let empty = HashMap::new();
        *cache = Some(empty.clone());
        return Ok(empty);
    }

    let contents = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read storage file: {e}"))?;
    let sanitized = contents
        .replace("deadsteam:", "deadstream:")
        .replace("deadsteam-backend.unt1tletalks.workers.dev", "deadstream-backend.unt1tletalks.workers.dev");
    if sanitized != contents {
        let _ = fs::write(&path, &sanitized);
    }
    let data: HashMap<String, String> = serde_json::from_str(&sanitized).unwrap_or_default();
    *cache = Some(data.clone());
    Ok(data)
}

pub fn save_all_storage_sync(app: &AppHandle, entries: HashMap<String, String>) -> Result<(), String> {
    let path = resolve_storage_path(app)?;
    let serialized = serde_json::to_string_pretty(&entries)
        .map_err(|e| format!("Failed to serialize storage: {e}"))?;
    fs::write(&path, serialized)
        .map_err(|e| format!("Failed to write storage file: {e}"))?;

    let mut cache = STORAGE_CACHE.lock().map_err(|e| e.to_string())?;
    *cache = Some(entries);
    Ok(())
}

#[tauri::command]
pub async fn load_persistent_storage(app: AppHandle) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || load_all_storage_sync(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_persistent_storage(
    app: AppHandle,
    entries: HashMap<String, String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_all_storage_sync(&app, entries))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_persistent_storage_batch(
    app: AppHandle,
    entries: HashMap<String, String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut all = load_all_storage_sync(&app)?;
        for (key, value) in entries {
            all.insert(key, value);
        }
        save_all_storage_sync(&app, all)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_persistent_storage_item(
    app: AppHandle,
    key: String,
    value: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut all = load_all_storage_sync(&app)?;
        all.insert(key, value);
        save_all_storage_sync(&app, all)
    })
    .await
    .map_err(|e| e.to_string())?
}
