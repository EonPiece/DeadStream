use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};

use crate::{
    backup_sync::{
        apply_pending_steam_lua_if_available, apply_portable_storage_on_restore,
        archive_conflict_copy, atomic_write_bytes, build_portable_storage_map,
        collect_all_tracked_app_ids, collect_goldberg_game_settings_files, collect_steam_lua_files,
        compute_goldberg_settings_hash, create_game_snapshot_internal,
        extract_goldberg_settings_bytes_to_targets, extract_save_payload_zip,
        extract_steam_lua_target_dir, extract_zip_bytes_to_dir, game_snapshots_dir,
        get_game_policy_for_app, get_or_create_device_identity, load_all_game_policies,
        load_snapshot_index, load_sync_settings_from_root, merge_game_policies_from_bytes,
        now_unix_millis, now_unix_secs, parse_profiles_summary, pending_saves_dir,
        resolve_save_roots, scan_save_roots, sync_backups_dir, sync_root_dir,
        write_save_payload_zip, zip_dir_to_bytes, zip_file_list_to_bytes, BACKUP_SYNC_LOCK,
        MAX_CONFIG_FILE_BYTES,
    },
    game_bypasses,
    storage::load_all_storage_sync,
};

const DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const DRIVE_SYNC_FOLDER_NAME: &str = "DeadStreamSync";
const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const DRIVE_FILES_API: &str = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_API: &str = "https://www.googleapis.com/upload/drive/v3/files";
const DRIVE_ABOUT_API: &str = "https://www.googleapis.com/drive/v3/about";

const DEFAULT_GOOGLE_CLIENT_ID: &str = "";
const DEFAULT_GOOGLE_CLIENT_SECRET: &str = "";
const BUILTIN_GOOGLE_CLIENT_ID: Option<&str> = option_env!("DEADSTREAM_GOOGLE_CLIENT_ID");
const BUILTIN_GOOGLE_CLIENT_SECRET: Option<&str> = option_env!("DEADSTREAM_GOOGLE_CLIENT_SECRET");

fn effective_builtin_client_id() -> &'static str {
    BUILTIN_GOOGLE_CLIENT_ID
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_GOOGLE_CLIENT_ID)
}

fn effective_builtin_client_secret() -> &'static str {
    BUILTIN_GOOGLE_CLIENT_SECRET
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_GOOGLE_CLIENT_SECRET)
}

static OAUTH_CANCELLED: AtomicBool = AtomicBool::new(false);
static OAUTH_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
static TOKEN_REFRESH_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
static DRIVE_FOLDER_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
static DRIVE_FAST_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static DRIVE_TRANSFER_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static SYNC_LEDGER_LOCK: Mutex<()> = Mutex::new(());
static SYNC_OP_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
static FOLDER_CREATE_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
const DRIVE_RESUMABLE_THRESHOLD_BYTES: usize = 4 * 1024 * 1024;
const DRIVE_RESUMABLE_CHUNK_BYTES: usize = 2 * 1024 * 1024;

fn refresh_lock() -> &'static tauri::async_runtime::Mutex<()> {
    TOKEN_REFRESH_LOCK.get_or_init(|| tauri::async_runtime::Mutex::new(()))
}

fn sync_op_lock() -> &'static tauri::async_runtime::Mutex<()> {
    SYNC_OP_LOCK.get_or_init(|| tauri::async_runtime::Mutex::new(()))
}

fn folder_create_lock() -> &'static tauri::async_runtime::Mutex<()> {
    FOLDER_CREATE_LOCK.get_or_init(|| tauri::async_runtime::Mutex::new(()))
}

fn folder_cache() -> &'static Mutex<HashMap<String, String>> {
    DRIVE_FOLDER_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn fast_client() -> &'static reqwest::Client {
    DRIVE_FAST_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn transfer_client() -> &'static reqwest::Client {
    DRIVE_TRANSFER_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredOAuthClientConfig {
    client_id: String,
    #[serde(default)]
    client_secret: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthClientConfigView {
    pub client_id: String,
    pub has_client_secret: bool,
    pub has_builtin_default: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveAuthTokens {
    access_token: String,
    refresh_token: String,
    expires_at: u64,
    email: String,
    display_name: String,
    client_id: String,
    #[serde(default)]
    client_secret: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveAccountStatus {
    pub linked: bool,
    pub linking: bool,
    pub email: String,
    pub display_name: String,
    pub needs_reauth: bool,
    pub last_profile_sync_at: Option<u64>,
    pub configured_client_id: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GameSyncRecord {
    last_synced_hash: String,
    last_synced_at: u64,
    remote_updated_at: u64,
    last_snapshot_id: String,
    #[serde(default)]
    last_synced_goldberg_hash: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncStateLedger {
    profile_last_hash: String,
    profile_last_synced_at: u64,
    #[serde(default)]
    needs_reauth: bool,
    games: HashMap<u32, GameSyncRecord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteGameMeta {
    pub app_id: u32,
    pub title: String,
    pub updated_at: u64,
    pub device_id: String,
    pub device_name: String,
    pub files_hash: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub latest_snapshot_id: String,
    pub has_goldberg_settings: bool,
    #[serde(default)]
    pub goldberg_hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncMeta {
    pub schema_version: u32,
    pub updated_at: u64,
    pub device_id: String,
    pub device_name: String,
    pub profile_hash: String,
    pub profile_count: usize,
    pub library_game_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSnapshotItem {
    pub file_id: String,
    pub name: String,
    pub created_time: String,
    pub size_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameCloudState {
    pub linked: bool,
    pub remote_meta: Option<RemoteGameMeta>,
    pub remote_snapshots: Vec<RemoteSnapshotItem>,
    pub last_synced_hash: String,
    pub last_synced_at: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSyncCheckResult {
    pub outcome: String,
    pub app_id: u32,
    pub title: String,
    pub message: String,
    pub local_hash: String,
    pub local_file_count: usize,
    pub local_total_bytes: u64,
    pub local_updated_at: Option<u64>,
    pub cloud_hash: String,
    pub cloud_file_count: usize,
    pub cloud_total_bytes: u64,
    pub cloud_updated_at: Option<u64>,
    pub cloud_device_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudGameSyncResult {
    pub app_id: u32,
    pub uploaded: bool,
    pub files_hash: String,
    pub snapshot_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncAllResult {
    pub profile_uploaded: bool,
    pub games_uploaded: usize,
    pub games_downloaded: usize,
    pub conflicts: Vec<LaunchSyncCheckResult>,
    #[serde(default)]
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudProfileRestoreResult {
    pub restored_storage_keys: usize,
    pub restored_save_games: usize,
    pub staged_pending_games: usize,
    pub relink_required_games: usize,
    pub pre_restore_backup_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudApplyResult {
    pub applied_files: usize,
    pub remaining_pending: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveFileList {
    files: Vec<DriveFileItem>,
    #[serde(default)]
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveFileItem {
    id: String,
    name: String,
    #[serde(default)]
    mime_type: String,
    #[serde(default)]
    created_time: String,
    #[serde(default)]
    size: Option<String>,
}

#[derive(Deserialize)]
struct TokenExchangeResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveAboutResponse {
    user: Option<DriveAboutUser>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveAboutUser {
    email_address: Option<String>,
    display_name: Option<String>,
}

fn base64url_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity((input.len() * 4).div_ceil(3));
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i];
        let b1 = if i + 1 < input.len() { input[i + 1] } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] } else { 0 };

        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        }
        if i + 2 < input.len() {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        }
        i += 3;
    }
    out
}

fn fill_csprng(buf: &mut [u8]) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Cryptography::{
            BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        };
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                buf.as_mut_ptr(),
                buf.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status == 0 {
            return Ok(());
        }
        return Err(format!("CSPRNG failure (NTSTATUS {status:#x})"));
    }

    #[cfg(not(windows))]
    {
        use std::io::Read;
        let mut f = std::fs::File::open("/dev/urandom")
            .map_err(|e| format!("Failed to open /dev/urandom: {e}"))?;
        f.read_exact(buf)
            .map_err(|e| format!("Failed reading /dev/urandom: {e}"))?;
        Ok(())
    }
}

fn generate_random_urlsafe(len: usize) -> String {
    let byte_len = ((len * 3) / 4).saturating_add(4).max(32);
    let mut raw = vec![0u8; byte_len];
    if fill_csprng(&mut raw).is_err() {
        let mut hasher = Sha256::new();
        hasher.update(now_unix_millis().to_le_bytes());
        hasher.update(std::process::id().to_le_bytes());
        let fallback = hasher.finalize();
        raw[..32.min(byte_len)].copy_from_slice(&fallback[..32.min(byte_len)]);
    }
    let encoded = base64url_encode(&raw);
    encoded[..len.min(encoded.len())].to_string()
}

#[cfg(windows)]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut in_buf = plaintext.to_vec();
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: in_buf.len() as u32,
        pbData: in_buf.as_mut_ptr(),
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &in_blob,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pbData.is_null() {
        return Err("Failed to encrypt Google Drive credentials with Windows DPAPI.".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
    let protected = slice.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Ok(protected)
}

#[cfg(windows)]
fn dpapi_unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut in_buf = ciphertext.to_vec();
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: in_buf.len() as u32,
        pbData: in_buf.as_mut_ptr(),
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &in_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pbData.is_null() {
        return Err("Failed to decrypt saved Google Drive credentials.".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
    let plain = slice.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Ok(plain)
}

#[cfg(not(windows))]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plaintext.to_vec())
}

#[cfg(not(windows))]
fn dpapi_unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    Ok(ciphertext.to_vec())
}

fn load_oauth_client_config(root_dir: &Path) -> StoredOAuthClientConfig {
    let path = root_dir.join("drive_oauth.dat");
    if let Ok(bytes) = fs::read(&path) {
        if let Ok(plain) = dpapi_unprotect(&bytes) {
            if let Ok(parsed) = serde_json::from_slice::<StoredOAuthClientConfig>(&plain) {
                if !parsed.client_id.trim().is_empty() {
                    return parsed;
                }
            }
        }
    }

    let env_id = std::env::var("DEADSTREAM_GOOGLE_CLIENT_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let env_secret = std::env::var("DEADSTREAM_GOOGLE_CLIENT_SECRET")
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    if let Some(id) = env_id {
        return StoredOAuthClientConfig {
            client_id: id,
            client_secret: env_secret,
        };
    }

    StoredOAuthClientConfig {
        client_id: effective_builtin_client_id().to_string(),
        client_secret: effective_builtin_client_secret().to_string(),
    }
}

fn save_oauth_client_config(
    root_dir: &Path,
    client_id: &str,
    client_secret: Option<&str>,
) -> Result<(), String> {
    let path = root_dir.join("drive_oauth.dat");
    let trimmed_id = client_id.trim();
    if trimmed_id.is_empty() {
        if path.exists() {
            let _ = fs::remove_file(path);
        }
        return Ok(());
    }
    let existing = load_oauth_client_config(root_dir);
    let same_client_id = existing.client_id.eq_ignore_ascii_case(trimmed_id);
    let next_secret = match client_secret.map(str::trim) {
        Some(s) if !s.is_empty() => s.to_string(),
        Some("") => String::new(),
        None if same_client_id => existing.client_secret,
        _ => String::new(),
    };
    let payload = serde_json::to_vec(&StoredOAuthClientConfig {
        client_id: trimmed_id.to_string(),
        client_secret: next_secret,
    })
    .map_err(|e| format!("Failed serializing OAuth config: {e}"))?;
    let protected = dpapi_protect(&payload)?;
    atomic_write_bytes(&path, &protected)
}

fn load_drive_tokens(root_dir: &Path) -> Option<DriveAuthTokens> {
    let path = root_dir.join("drive_auth.dat");
    let bytes = fs::read(path).ok()?;
    let plain = dpapi_unprotect(&bytes).ok()?;
    let tokens = serde_json::from_slice::<DriveAuthTokens>(&plain).ok()?;
    if tokens.refresh_token.trim().is_empty() {
        None
    } else {
        Some(tokens)
    }
}

fn save_drive_tokens(root_dir: &Path, tokens: &DriveAuthTokens) -> Result<(), String> {
    let path = root_dir.join("drive_auth.dat");
    let json = serde_json::to_vec(tokens)
        .map_err(|e| format!("Failed serializing Drive tokens: {e}"))?;
    let protected = dpapi_protect(&json)?;
    atomic_write_bytes(&path, &protected)
}

fn load_sync_ledger(root_dir: &Path) -> SyncStateLedger {
    let _guard = SYNC_LEDGER_LOCK.lock();
    load_sync_ledger_unlocked(root_dir)
}

fn load_sync_ledger_unlocked(root_dir: &Path) -> SyncStateLedger {
    let path = root_dir.join("sync_state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<SyncStateLedger>(&s).ok())
        .unwrap_or_default()
}

fn save_sync_ledger_unlocked(root_dir: &Path, ledger: &SyncStateLedger) -> Result<(), String> {
    let path = root_dir.join("sync_state.json");
    let json = serde_json::to_vec_pretty(ledger)
        .map_err(|e| format!("Failed serializing sync ledger: {e}"))?;
    atomic_write_bytes(&path, &json)
}

fn update_sync_ledger<F>(root_dir: &Path, mutate: F) -> Result<(), String>
where
    F: FnOnce(&mut SyncStateLedger),
{
    let _guard = SYNC_LEDGER_LOCK
        .lock()
        .map_err(|_| "Sync ledger lock poisoned.".to_string())?;
    let mut ledger = load_sync_ledger_unlocked(root_dir);
    mutate(&mut ledger);
    save_sync_ledger_unlocked(root_dir, &ledger)
}

fn clear_drive_folder_cache() {
    if let Ok(mut guard) = folder_cache().lock() {
        guard.clear();
    }
}

fn url_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn url_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        if matches!(
            *byte,
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~'
        ) {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn build_form_body(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", url_encode_component(k), url_encode_component(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (url_decode(k), url_decode(v)),
            None => (url_decode(pair), String::new()),
        };
        map.insert(k, v);
    }
    map
}

fn respond_oauth_html(stream: &mut TcpStream, title: &str, subtitle: &str, is_error: bool) {
    let icon_color = if is_error { "#f87171" } else { "#e5e7eb" };
    let icon = if is_error {
        "<svg width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='9'/><line x1='12' y1='8' x2='12' y2='12'/><line x1='12' y1='16' x2='12.01' y2='16'/></svg>"
    } else {
        "<svg width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2.25' stroke-linecap='round' stroke-linejoin='round'><polyline points='20 6 9 17 4 12'/></svg>"
    };
    let body = format!(
        "<!doctype html><html><head><meta charset='utf-8'><meta name='color-scheme' content='dark'><title>DeadStream</title>\
        <style>*{{box-sizing:border-box}}body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;\
        background:#161616;color:#fff;font-family:'Arimo',system-ui,-apple-system,Segoe UI,sans-serif;}}\
        .card{{width:100%;max-width:360px;padding:24px 26px;border-radius:8px;background:#222324;\
        border:1px solid rgba(255,255,255,.07);text-align:center;}}\
        .badge{{width:34px;height:34px;margin:0 auto 14px;border-radius:999px;display:flex;align-items:center;justify-content:center;\
        background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);color:{icon_color};}}\
        h1{{margin:0 0 6px;font-size:15px;font-weight:600;letter-spacing:-0.01em;color:#fff;}}\
        p{{margin:0;font-size:12px;color:#9ca3af;line-height:1.5;}}</style>\
        </head><body><div class='card'><div class='badge'>{icon}</div><h1>{title}</h1><p>{subtitle}</p></div></body></html>"
    );
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn open_system_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op: Vec<u16> = std::ffi::OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = std::ffi::OsStr::new(url).encode_wide().chain(Some(0)).collect();
        let code = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        } as isize;
        if code <= 32 {
            return Err("Failed to open default browser for Google sign-in.".to_string());
        }
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = url;
        Err("Browser OAuth launch is only configured for Windows.".to_string())
    }
}

async fn ensure_valid_access_token(root_dir: &Path) -> Result<DriveAuthTokens, String> {
    ensure_valid_access_token_inner(root_dir, None).await
}

async fn force_refresh_access_token(
    root_dir: &Path,
    failed_token: Option<&str>,
) -> Result<DriveAuthTokens, String> {
    ensure_valid_access_token_inner(root_dir, Some(failed_token.unwrap_or(""))).await
}

async fn ensure_valid_access_token_inner(
    root_dir: &Path,
    failed_access_token: Option<&str>,
) -> Result<DriveAuthTokens, String> {
    let force_refresh = failed_access_token.is_some();
    let mut tokens = load_drive_tokens(root_dir)
        .ok_or_else(|| "Google Drive is not linked.".to_string())?;
    if !force_refresh
        && tokens.expires_at > now_unix_secs().saturating_add(60)
        && !tokens.access_token.is_empty()
    {
        return Ok(tokens);
    }

    let _guard = refresh_lock().lock().await;

    if let Some(reloaded) = load_drive_tokens(root_dir) {
        let already_refreshed_by_peer = failed_access_token
            .map(|bad| !bad.is_empty() && reloaded.access_token != bad)
            .unwrap_or(!force_refresh);
        if already_refreshed_by_peer
            && reloaded.expires_at > now_unix_secs().saturating_add(60)
            && !reloaded.access_token.is_empty()
        {
            return Ok(reloaded);
        }
        tokens = reloaded;
    }

    let mut form_pairs: Vec<(&str, &str)> = vec![
        ("client_id", tokens.client_id.as_str()),
        ("refresh_token", tokens.refresh_token.as_str()),
        ("grant_type", "refresh_token"),
    ];
    if !tokens.client_secret.is_empty() {
        form_pairs.push(("client_secret", tokens.client_secret.as_str()));
    }
    let body = build_form_body(&form_pairs);

    let resp = transfer_client()
        .post(GOOGLE_TOKEN_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Failed refreshing Google token: {e}"))?;

    let status = resp.status();
    let payload: TokenExchangeResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Google token refresh response: {e}"))?;

    if !status.is_success() {
        if matches!(
            payload.error.as_deref(),
            Some("invalid_grant") | Some("unauthorized_client")
        ) {
            let _ = update_sync_ledger(root_dir, |ledger| {
                ledger.needs_reauth = true;
            });
            return Err("Google Drive authorization expired or was revoked. Please re-link in Settings.".to_string());
        }
        return Err(
            payload
                .error_description
                .or(payload.error)
                .unwrap_or_else(|| format!("Token refresh failed ({status})")),
        );
    }

    let access_token = payload
        .access_token
        .ok_or_else(|| "Missing access token in refresh response.".to_string())?;
    tokens.access_token = access_token;
    tokens.expires_at = now_unix_secs().saturating_add(payload.expires_in.unwrap_or(3600));
    if let Some(new_refresh) = payload.refresh_token.filter(|s| !s.is_empty()) {
        tokens.refresh_token = new_refresh;
    }
    save_drive_tokens(root_dir, &tokens)?;
    let _ = update_sync_ledger(root_dir, |ledger| {
        ledger.needs_reauth = false;
    });
    Ok(tokens)
}

async fn drive_send_with_retry<F, Fut>(mut send_fn: F) -> Result<reqwest::Response, String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<reqwest::Response, reqwest::Error>>,
{
    let delays_ms = [300u64, 900, 2100];
    let mut attempt = 0usize;
    loop {
        match send_fn().await {
            Ok(resp) => {
                let code = resp.status().as_u16();
                if (code == 429 || (500..=599).contains(&code)) && attempt < delays_ms.len() {
                    let retry_after_secs = resp
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| s.trim().parse::<u64>().ok())
                        .map(|s| s.clamp(1, 5));
                    let wait_ms = retry_after_secs
                        .map(|s| s * 1000)
                        .unwrap_or(delays_ms[attempt]);
                    drop(resp);
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        thread::sleep(Duration::from_millis(wait_ms));
                    })
                    .await;
                    attempt += 1;
                    continue;
                }
                return Ok(resp);
            }
            Err(err) => {
                if attempt < delays_ms.len() && (err.is_timeout() || err.is_connect() || err.is_request()) {
                    let wait_ms = delays_ms[attempt];
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        thread::sleep(Duration::from_millis(wait_ms));
                    })
                    .await;
                    attempt += 1;
                    continue;
                }
                return Err(format!("Google Drive network error: {err}"));
            }
        }
    }
}

async fn run_authed_drive<T, F, Fut>(
    root_dir: &Path,
    initial_tokens: &mut DriveAuthTokens,
    mut op: F,
) -> Result<T, String>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    match op(initial_tokens.access_token.clone()).await {
        Ok(val) => Ok(val),
        Err(err) if err.contains("(401") => {
            clear_drive_folder_cache();
            *initial_tokens = force_refresh_access_token(root_dir, Some(&initial_tokens.access_token)).await?;
            op(initial_tokens.access_token.clone()).await
        }
        Err(err) => Err(err),
    }
}

fn escape_drive_query_literal(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

async fn drive_find_file_in_folder(
    client: &reqwest::Client,
    token: &str,
    name: &str,
    parent_id: Option<&str>,
    is_folder: Option<bool>,
) -> Result<Option<DriveFileItem>, String> {
    let mut query_parts = vec![
        format!("name = '{}'", escape_drive_query_literal(name)),
        "trashed = false".to_string(),
    ];
    if let Some(pid) = parent_id {
        query_parts.push(format!("'{}' in parents", escape_drive_query_literal(pid)));
    }
    match is_folder {
        Some(true) => query_parts.push("mimeType = 'application/vnd.google-apps.folder'".to_string()),
        Some(false) => query_parts.push("mimeType != 'application/vnd.google-apps.folder'".to_string()),
        None => {}
    }

    let q = query_parts.join(" and ");
    let resp = drive_send_with_retry(|| {
        client
            .get(DRIVE_FILES_API)
            .bearer_auth(token)
            .query(&[
                ("q", q.as_str()),
                ("spaces", "drive"),
                ("fields", "files(id,name,createdTime,size)"),
                ("orderBy", "modifiedTime desc"),
                ("pageSize", "10"),
            ])
            .send()
    })
    .await?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Google Drive query failed ({status}): {text}"));
    }

    let list: DriveFileList = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Google Drive response: {e}"))?;
    Ok(list.files.into_iter().next())
}

async fn drive_list_folder_files(
    client: &reqwest::Client,
    token: &str,
    parent_id: &str,
) -> Result<Vec<DriveFileItem>, String> {
    let q = format!(
        "'{}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'",
        escape_drive_query_literal(parent_id)
    );
    drive_query_all_ordered(
        client,
        token,
        &q,
        "nextPageToken,files(id,name,createdTime,size)",
        "100",
        Some("createdTime desc"),
    )
    .await
}

async fn drive_create_folder(
    client: &reqwest::Client,
    token: &str,
    name: &str,
    parent_id: Option<&str>,
) -> Result<String, String> {
    let mut meta = serde_json::json!({
        "name": name,
        "mimeType": "application/vnd.google-apps.folder"
    });
    if let Some(pid) = parent_id {
        meta["parents"] = serde_json::json!([pid]);
    }

    let resp = drive_send_with_retry(|| {
        client
            .post(DRIVE_FILES_API)
            .bearer_auth(token)
            .json(&meta)
            .send()
    })
    .await?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Create folder '{name}' failed ({status}): {text}"));
    }

    let created: DriveFileItem = resp
        .json()
        .await
        .map_err(|e| format!("Invalid folder response: {e}"))?;
    Ok(created.id)
}

async fn ensure_drive_folder_path(
    client: &reqwest::Client,
    token: &str,
    segments: &[&str],
) -> Result<String, String> {
    let cache_key = segments.join("/");
    if let Ok(guard) = folder_cache().lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return Ok(cached.clone());
        }
    }

    let _folder_guard = folder_create_lock().lock().await;
    if let Ok(guard) = folder_cache().lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return Ok(cached.clone());
        }
    }

    let mut parent_id: Option<String> = None;
    let mut prefix = String::new();
    for seg in segments {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(seg);

        let existing_cached = folder_cache()
            .lock()
            .ok()
            .and_then(|g| g.get(&prefix).cloned());
        if let Some(id) = existing_cached {
            parent_id = Some(id);
            continue;
        }

        let id = match drive_find_file_in_folder(
            client,
            token,
            seg,
            parent_id.as_deref(),
            Some(true),
        )
        .await?
        {
            Some(found) => found.id,
            None => drive_create_folder(client, token, seg, parent_id.as_deref()).await?,
        };

        if let Ok(mut guard) = folder_cache().lock() {
            guard.insert(prefix.clone(), id.clone());
        }
        parent_id = Some(id);
    }

    parent_id.ok_or_else(|| "Empty Drive folder path.".to_string())
}

async fn resolve_drive_folder_readonly(
    client: &reqwest::Client,
    token: &str,
    segments: &[&str],
) -> Result<Option<String>, String> {
    let cache_key = segments.join("/");
    if let Ok(guard) = folder_cache().lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return Ok(Some(cached.clone()));
        }
    }

    let mut parent_id: Option<String> = None;
    let mut prefix = String::new();
    for seg in segments {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(seg);

        let found = drive_find_file_in_folder(
            client,
            token,
            seg,
            parent_id.as_deref(),
            Some(true),
        )
        .await?;
        let Some(item) = found else {
            return Ok(None);
        };
        if let Ok(mut guard) = folder_cache().lock() {
            guard.insert(prefix.clone(), item.id.clone());
        }
        parent_id = Some(item.id);
    }

    Ok(parent_id)
}

async fn drive_download_file_bytes(
    client: &reqwest::Client,
    token: &str,
    file_id: &str,
) -> Result<Vec<u8>, String> {
    let resp = drive_send_with_retry(|| {
        client
            .get(format!("{DRIVE_FILES_API}/{file_id}?alt=media"))
            .bearer_auth(token)
            .send()
    })
    .await?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Drive download failed ({status}): {text}"));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading Drive download stream: {e}"))?;
    Ok(bytes.to_vec())
}

async fn drive_upload_multipart(
    client: &reqwest::Client,
    token: &str,
    parent_id: &str,
    existing_file_id: Option<&str>,
    name: &str,
    content_type: &str,
    data: &[u8],
) -> Result<DriveFileItem, String> {
    if data.len() > DRIVE_RESUMABLE_THRESHOLD_BYTES {
        return drive_upload_resumable(client, token, parent_id, existing_file_id, name, content_type, data).await;
    }

    let boundary = format!("----DeadStreamDrive{}", now_unix_millis());
    let meta = if existing_file_id.is_some() {
        serde_json::json!({ "name": name })
    } else {
        serde_json::json!({ "name": name, "parents": [parent_id] })
    };
    let meta_str = meta.to_string();

    let mut body = Vec::with_capacity(meta_str.len() + data.len() + 256);
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Type: application/json; charset=UTF-8\r\n\r\n");
    body.extend_from_slice(meta_str.as_bytes());
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(format!("Content-Type: {content_type}\r\n\r\n").as_bytes());
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let url = if let Some(fid) = existing_file_id {
        format!("{DRIVE_UPLOAD_API}/{fid}?uploadType=multipart&fields=id,name,createdTime,size")
    } else {
        format!("{DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,createdTime,size")
    };

    let resp = drive_send_with_retry(|| {
        let req = if existing_file_id.is_some() {
            client.patch(&url)
        } else {
            client.post(&url)
        };
        req.bearer_auth(token)
            .header(
                "Content-Type",
                format!("multipart/related; boundary={boundary}"),
            )
            .body(body.clone())
            .send()
    })
    .await?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Drive upload '{name}' failed ({status}): {text}"));
    }

    resp.json::<DriveFileItem>()
        .await
        .map_err(|e| format!("Invalid upload response for '{name}': {e}"))
}

async fn drive_upload_resumable(
    client: &reqwest::Client,
    token: &str,
    parent_id: &str,
    existing_file_id: Option<&str>,
    name: &str,
    content_type: &str,
    data: &[u8],
) -> Result<DriveFileItem, String> {
    let meta = if existing_file_id.is_some() {
        serde_json::json!({ "name": name })
    } else {
        serde_json::json!({ "name": name, "parents": [parent_id] })
    };
    let init_url = if let Some(fid) = existing_file_id {
        format!("{DRIVE_UPLOAD_API}/{fid}?uploadType=resumable&fields=id,name,createdTime,size")
    } else {
        format!("{DRIVE_UPLOAD_API}?uploadType=resumable&fields=id,name,createdTime,size")
    };
    let total_len_str = data.len().to_string();

    let init_resp = drive_send_with_retry(|| {
        let req = if existing_file_id.is_some() {
            client.patch(&init_url)
        } else {
            client.post(&init_url)
        };
        req.bearer_auth(token)
            .header("X-Upload-Content-Type", content_type)
            .header("X-Upload-Content-Length", &total_len_str)
            .json(&meta)
            .send()
    })
    .await?;

    if !init_resp.status().is_success() {
        let status = init_resp.status();
        let text = init_resp.text().await.unwrap_or_default();
        return Err(format!("Drive resumable upload init '{name}' failed ({status}): {text}"));
    }

    let session_uri = init_resp
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing Drive upload session Location for '{name}'."))?
        .to_string();

    let total = data.len();
    let mut offset = 0usize;
    while offset < total {
        let end = (offset + DRIVE_RESUMABLE_CHUNK_BYTES).min(total);
        let chunk = data[offset..end].to_vec();
        let range_header = format!("bytes {offset}-{}/{total}", end - 1);
        let resp = drive_send_with_retry(|| {
            client
                .put(&session_uri)
                .header("Content-Type", content_type)
                .header("Content-Range", &range_header)
                .body(chunk.clone())
                .send()
        })
        .await?;

        let code = resp.status().as_u16();
        if code == 308 {
            offset = end;
            continue;
        }
        if resp.status().is_success() {
            return resp
                .json::<DriveFileItem>()
                .await
                .map_err(|e| format!("Invalid resumable upload response for '{name}': {e}"));
        }
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Drive resumable chunk '{name}' failed ({status}): {text}"));
    }

    Err(format!("Drive resumable upload ended unexpectedly for '{name}'."))
}

async fn drive_upsert_file(
    client: &reqwest::Client,
    token: &str,
    parent_id: &str,
    name: &str,
    content_type: &str,
    data: &[u8],
) -> Result<DriveFileItem, String> {
    let existing = drive_find_file_in_folder(client, token, name, Some(parent_id), Some(false)).await?;
    match existing {
        Some(item) => {
            match drive_upload_multipart(client, token, parent_id, Some(&item.id), name, content_type, data).await {
                Ok(updated) => Ok(updated),
                Err(err) if err.contains("(404") => {
                    clear_drive_folder_cache();
                    drive_upload_multipart(client, token, parent_id, None, name, content_type, data).await
                }
                Err(err) => Err(err),
            }
        }
        None => drive_upload_multipart(client, token, parent_id, None, name, content_type, data).await,
    }
}

async fn drive_delete_file(client: &reqwest::Client, token: &str, file_id: &str) -> Result<(), String> {
    let resp = drive_send_with_retry(|| {
        client
            .delete(format!("{DRIVE_FILES_API}/{file_id}"))
            .bearer_auth(token)
            .send()
    })
    .await?;
    if !resp.status().is_success() && resp.status().as_u16() != 404 {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Failed deleting Drive file ({status}): {text}"));
    }
    Ok(())
}

async fn drive_trash_file(client: &reqwest::Client, token: &str, file_id: &str) -> Result<(), String> {
    let payload = serde_json::json!({ "trashed": true });
    let resp = drive_send_with_retry(|| {
        client
            .patch(format!("{DRIVE_FILES_API}/{file_id}"))
            .bearer_auth(token)
            .json(&payload)
            .send()
    })
    .await?;
    if !resp.status().is_success() && resp.status().as_u16() != 404 {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Failed trashing Drive file ({status}): {text}"));
    }
    Ok(())
}

async fn drive_query_all(
    client: &reqwest::Client,
    token: &str,
    q: &str,
    fields: &str,
    page_size: &str,
) -> Result<Vec<DriveFileItem>, String> {
    drive_query_all_ordered(client, token, q, fields, page_size, None).await
}

async fn drive_query_all_ordered(
    client: &reqwest::Client,
    token: &str,
    q: &str,
    fields: &str,
    page_size: &str,
    order_by: Option<&str>,
) -> Result<Vec<DriveFileItem>, String> {
    let mut items = Vec::new();
    let mut page_token: Option<String> = None;
    loop {
        let mut params: Vec<(&str, &str)> = vec![
            ("q", q),
            ("spaces", "drive"),
            ("fields", fields),
            ("pageSize", page_size),
        ];
        if let Some(order) = order_by {
            params.push(("orderBy", order));
        }
        if let Some(ref pt) = page_token {
            params.push(("pageToken", pt.as_str()));
        }
        let resp = drive_send_with_retry(|| {
            client
                .get(DRIVE_FILES_API)
                .bearer_auth(token)
                .query(&params)
                .send()
        })
        .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("Google Drive list failed ({status}): {text}"));
        }

        let list: DriveFileList = resp
            .json()
            .await
            .map_err(|e| format!("Invalid Google Drive list JSON: {e}"))?;
        items.extend(list.files);
        match list.next_page_token.filter(|t| !t.is_empty()) {
            Some(next) => page_token = Some(next),
            None => break,
        }
    }
    Ok(items)
}

async fn drive_find_all_folders_by_name(
    client: &reqwest::Client,
    token: &str,
    name: &str,
    parent_id: Option<&str>,
) -> Result<Vec<DriveFileItem>, String> {
    let mut parts = vec![
        format!("name = '{}'", escape_drive_query_literal(name)),
        "trashed = false".to_string(),
        "mimeType = 'application/vnd.google-apps.folder'".to_string(),
    ];
    if let Some(pid) = parent_id {
        parts.push(format!("'{}' in parents", escape_drive_query_literal(pid)));
    }
    let q = parts.join(" and ");
    drive_query_all(
        client,
        token,
        &q,
        "nextPageToken,files(id,name,mimeType)",
        "100",
    )
    .await
}

fn drive_delete_folder_tree<'a>(
    client: &'a reqwest::Client,
    token: &'a str,
    folder_id: &'a str,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        let direct_err = match drive_delete_file(client, token, folder_id).await {
            Ok(()) => return Ok(()),
            Err(e) => e,
        };

        let child_q = format!(
            "'{}' in parents and trashed = false",
            escape_drive_query_literal(folder_id)
        );
        if let Ok(children) = drive_query_all(
            client,
            token,
            &child_q,
            "nextPageToken,files(id,name,mimeType)",
            "1000",
        )
        .await
        {
            for child in children {
                if child.mime_type == "application/vnd.google-apps.folder" {
                    let _ = drive_delete_folder_tree(client, token, &child.id).await;
                } else {
                    let _ = drive_delete_file(client, token, &child.id).await;
                }
            }
        }

        if drive_delete_file(client, token, folder_id).await.is_ok() {
            return Ok(());
        }

        drive_trash_file(client, token, folder_id)
            .await
            .map_err(|_| direct_err)
    })
}

async fn fetch_remote_game_meta_in_folder(
    client: &reqwest::Client,
    token: &str,
    folder_id: &str,
    app_id: u32,
) -> Result<Option<(String, RemoteGameMeta)>, String> {
    let Some(meta_file) =
        drive_find_file_in_folder(client, token, "game-meta.json", Some(folder_id), Some(false)).await?
    else {
        return Ok(None);
    };

    let bytes = drive_download_file_bytes(client, token, &meta_file.id).await?;
    let meta = serde_json::from_slice::<RemoteGameMeta>(&bytes)
        .map_err(|e| format!("Corrupt remote game-meta.json for {app_id}: {e}"))?;
    Ok(Some((folder_id.to_string(), meta)))
}

async fn fetch_remote_game_meta(
    client: &reqwest::Client,
    token: &str,
    app_id: u32,
) -> Result<Option<(String, RemoteGameMeta)>, String> {
    let app_str = app_id.to_string();
    let Some(folder_id) =
        resolve_drive_folder_readonly(client, token, &[DRIVE_SYNC_FOLDER_NAME, "games", &app_str]).await?
    else {
        return Ok(None);
    };
    fetch_remote_game_meta_in_folder(client, token, &folder_id, app_id).await
}

async fn list_remote_game_folders(
    client: &reqwest::Client,
    token: &str,
) -> Result<HashMap<u32, String>, String> {
    let Some(games_folder_id) =
        resolve_drive_folder_readonly(client, token, &[DRIVE_SYNC_FOLDER_NAME, "games"]).await?
    else {
        return Ok(HashMap::new());
    };

    let q = format!(
        "'{}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'",
        escape_drive_query_literal(&games_folder_id)
    );
    let files = drive_query_all(
        client,
        token,
        &q,
        "nextPageToken,files(id,name)",
        "1000",
    )
    .await?;

    let mut out = HashMap::new();
    if let Ok(mut cache) = folder_cache().lock() {
        for item in files {
            if let Ok(id) = item.name.parse::<u32>() {
                cache.insert(format!("{DRIVE_SYNC_FOLDER_NAME}/games/{id}"), item.id.clone());
                out.insert(id, item.id);
            }
        }
    } else {
        for item in files {
            if let Ok(id) = item.name.parse::<u32>() {
                out.insert(id, item.id);
            }
        }
    }
    Ok(out)
}

fn local_game_save_summary(
    app: &AppHandle,
    app_id: u32,
    storage: &HashMap<String, String>,
) -> Result<(String, usize, u64, Option<u64>), String> {
    let roots = resolve_save_roots(app_id, storage);
    let (_, files, hash) = scan_save_roots(&roots)?;
    let total_bytes: u64 = files.iter().map(|f| f.3).sum();
    let mut latest_mtime: Option<u64> = None;
    for (_, _, full_path, _) in &files {
        if let Ok(meta) = fs::metadata(full_path) {
            if let Ok(modified) = meta.modified() {
                if let Ok(secs) = modified.duration_since(UNIX_EPOCH).map(|d| d.as_secs()) {
                    latest_mtime = Some(latest_mtime.map(|m| m.max(secs)).unwrap_or(secs));
                }
            }
        }
    }
    if latest_mtime.is_none() {
        if let Ok(snap_dir) = game_snapshots_dir(app, app_id) {
            if let Some(latest) = load_snapshot_index(&snap_dir).snapshots.first() {
                latest_mtime = Some(latest.created_at);
            }
        }
    }
    Ok((hash, files.len(), total_bytes, latest_mtime))
}

async fn upload_game_payload_internal(
    app: &AppHandle,
    app_id: u32,
    title: &str,
    reason: &str,
    force: bool,
) -> Result<CloudGameSyncResult, String> {
    upload_game_payload_selective(app, app_id, title, reason, force, true, true, None).await
}

async fn upload_game_payload_selective(
    app: &AppHandle,
    app_id: u32,
    title: &str,
    reason: &str,
    force: bool,
    sync_saves: bool,
    sync_gb: bool,
    existing_remote: Option<&RemoteGameMeta>,
) -> Result<CloudGameSyncResult, String> {
    let root_dir = sync_root_dir(app)?;
    let tokens = ensure_valid_access_token(&root_dir).await?;
    let settings = load_sync_settings_from_root(&root_dir);
    let device = get_or_create_device_identity(&root_dir);
    let policy = get_game_policy_for_app(&root_dir, app_id);

    let include_saves = sync_saves && policy.sync_game && policy.sync_saves && (force || settings.sync_game_saves);
    let include_gb = sync_gb && policy.sync_game && policy.sync_goldberg_settings && (force || settings.sync_goldberg_game_settings);

    if !policy.sync_game || (!include_saves && !include_gb) {
        return Ok(CloudGameSyncResult {
            app_id,
            uploaded: false,
            files_hash: String::new(),
            snapshot_id: String::new(),
        });
    }

    enum PrepUpload {
        Skip(CloudGameSyncResult),
        Ready {
            files_hash: String,
            file_count: usize,
            total_bytes: u64,
            snapshot_id: String,
            snapshot_zip_bytes: Option<Vec<u8>>,
            gb_bytes: Option<Vec<u8>>,
            gb_hash: String,
            snap_file_name: String,
        },
    }

    let app_c = app.clone();
    let root_c = root_dir.clone();
    let title_c = title.to_string();
    let reason_c = reason.to_string();
    let device_c = device.clone();
    let prep = tauri::async_runtime::spawn_blocking(move || -> Result<PrepUpload, String> {
        let _guard = BACKUP_SYNC_LOCK
            .lock()
            .map_err(|_| "Backup engine is busy.".to_string())?;
        let storage = load_all_storage_sync(&app_c)?;
        let (infos, files, files_hash) = if include_saves {
            let roots = resolve_save_roots(app_id, &storage);
            scan_save_roots(&roots)?
        } else {
            (Vec::new(), Vec::new(), String::new())
        };
        let gb_files = if include_gb {
            collect_goldberg_game_settings_files(app_id, &storage)
        } else {
            Vec::new()
        };
        let gb_hash = if gb_files.is_empty() {
            String::new()
        } else {
            compute_goldberg_settings_hash(&gb_files)?
        };
        let gb_bytes = if gb_files.is_empty() {
            None
        } else {
            Some(zip_file_list_to_bytes(&gb_files)?)
        };

        let ledger = load_sync_ledger(&root_c);
        let rec = ledger.games.get(&app_id);
        let saves_synced = !include_saves
            || files.is_empty()
            || rec
                .map(|r| r.last_synced_hash == files_hash && !files_hash.is_empty())
                .unwrap_or(false);
        let gb_synced = !include_gb
            || gb_hash.is_empty()
            || rec
                .map(|r| r.last_synced_goldberg_hash == gb_hash && !gb_hash.is_empty())
                .unwrap_or(false);

        if !force && saves_synced && gb_synced {
            return Ok(PrepUpload::Skip(CloudGameSyncResult {
                app_id,
                uploaded: false,
                files_hash,
                snapshot_id: rec.map(|r| r.last_snapshot_id.clone()).unwrap_or_default(),
            }));
        }

        if files.is_empty() && gb_bytes.is_none() {
            return Ok(PrepUpload::Skip(CloudGameSyncResult {
                app_id,
                uploaded: false,
                files_hash: String::new(),
                snapshot_id: String::new(),
            }));
        }

        let (snapshot_id, snap_bytes, snap_file_name) = if !files.is_empty() {
            let snap_entry = create_game_snapshot_internal(&app_c, app_id, &title_c, &reason_c, force, &storage)?;
            if let Some(ref entry) = snap_entry {
                let snap_dir = game_snapshots_dir(&app_c, app_id)?;
                let bytes = fs::read(snap_dir.join(&entry.file_name))
                    .map_err(|e| format!("Failed reading local snapshot: {e}"))?;
                (entry.snapshot_id.clone(), Some(bytes), entry.file_name.clone())
            } else {
                let ts = now_unix_millis();
                let tmp = std::env::temp_dir().join(format!("ds_cloud_snap_{}_{}.zip", app_id, ts));
                write_save_payload_zip(&tmp, app_id, &title_c, &device_c, &infos, &files, &files_hash)?;
                let bytes = fs::read(&tmp).map_err(|e| format!("Failed reading temp snapshot: {e}"));
                let _ = fs::remove_file(&tmp);
                (
                    format!("{ts}_upload"),
                    Some(bytes?),
                    format!("{ts}_upload_{}.zip", device_c.device_id),
                )
            }
        } else {
            (String::new(), None, String::new())
        };

        let total_bytes: u64 = files.iter().map(|f| f.3).sum();
        Ok(PrepUpload::Ready {
            files_hash,
            file_count: files.len(),
            total_bytes,
            snapshot_id,
            snapshot_zip_bytes: snap_bytes,
            gb_bytes,
            gb_hash,
            snap_file_name,
        })
    })
    .await
    .map_err(|e| format!("Backup packaging task failed: {e}"))??;

    let (
        files_hash,
        file_count,
        total_bytes,
        snapshot_id,
        snapshot_zip_bytes,
        gb_bytes,
        gb_hash,
        snap_file_name,
    ) = match prep {
        PrepUpload::Skip(res) => return Ok(res),
        PrepUpload::Ready {
            files_hash,
            file_count,
            total_bytes,
            snapshot_id,
            snapshot_zip_bytes,
            gb_bytes,
            gb_hash,
            snap_file_name,
        } => (
            files_hash,
            file_count,
            total_bytes,
            snapshot_id,
            snapshot_zip_bytes,
            gb_bytes,
            gb_hash,
            snap_file_name,
        ),
    };

    let mut tokens = tokens;
    let app_str = app_id.to_string();
    let client = transfer_client();
    let snap_bytes_opt = snapshot_zip_bytes;
    let gb_bytes_opt = gb_bytes;
    let snap_file_name_c = snap_file_name.clone();
    let game_folder_id = run_authed_drive(&root_dir, &mut tokens, |tok| {
        let app_str = app_str.clone();
        async move {
            ensure_drive_folder_path(
                client,
                &tok,
                &[DRIVE_SYNC_FOLDER_NAME, "games", &app_str],
            )
            .await
        }
    })
    .await?;

    if let Some(ref snap_bytes) = snap_bytes_opt {
        run_authed_drive(&root_dir, &mut tokens, |tok| {
            let game_folder_id = game_folder_id.clone();
            async move {
                drive_upsert_file(
                    client,
                    &tok,
                    &game_folder_id,
                    "latest.zip",
                    "application/zip",
                    snap_bytes,
                )
                .await
            }
        })
        .await?;

        let history_folder_id = run_authed_drive(&root_dir, &mut tokens, |tok| {
            let app_str = app_str.clone();
            async move {
                ensure_drive_folder_path(
                    client,
                    &tok,
                    &[DRIVE_SYNC_FOLDER_NAME, "games", &app_str, "history"],
                )
                .await
            }
        })
        .await?;
        run_authed_drive(&root_dir, &mut tokens, |tok| {
            let history_folder_id = history_folder_id.clone();
            let snap_file_name_c = snap_file_name_c.clone();
            async move {
                drive_upload_multipart(
                    client,
                    &tok,
                    &history_folder_id,
                    None,
                    &snap_file_name_c,
                    "application/zip",
                    snap_bytes,
                )
                .await
            }
        })
        .await?;

        if let Ok(mut remote_history) = run_authed_drive(&root_dir, &mut tokens, |tok| {
            let history_folder_id = history_folder_id.clone();
            async move { drive_list_folder_files(client, &tok, &history_folder_id).await }
        })
        .await
        {
            while remote_history.len() > settings.max_snapshots {
                if let Some(oldest) = remote_history.pop() {
                    let oid = oldest.id;
                    let _ = run_authed_drive(&root_dir, &mut tokens, |tok| {
                        let oid = oid.clone();
                        async move { drive_delete_file(client, &tok, &oid).await }
                    })
                    .await;
                }
            }
        }
    }

    if let Some(ref gb) = gb_bytes_opt {
        run_authed_drive(&root_dir, &mut tokens, |tok| {
            let game_folder_id = game_folder_id.clone();
            async move {
                drive_upsert_file(
                    client,
                    &tok,
                    &game_folder_id,
                    "goldberg-settings.zip",
                    "application/zip",
                    gb,
                )
                .await
            }
        })
        .await?;
    }

    let updated_at = now_unix_secs();
    let prev_rec = load_sync_ledger(&root_dir).games.get(&app_id).cloned();

    let (meta_hash, meta_count, meta_bytes, meta_snap_id) = if include_saves {
        (files_hash.clone(), file_count, total_bytes, snapshot_id.clone())
    } else if let Some(prev) = existing_remote {
        (
            prev.files_hash.clone(),
            prev.file_count,
            prev.total_bytes,
            prev.latest_snapshot_id.clone(),
        )
    } else {
        (
            prev_rec.as_ref().map(|r| r.last_synced_hash.clone()).unwrap_or_default(),
            0,
            0,
            prev_rec.as_ref().map(|r| r.last_snapshot_id.clone()).unwrap_or_default(),
        )
    };

    let (meta_has_gb, meta_gb_hash) = if include_gb {
        (gb_bytes_opt.is_some(), gb_hash.clone())
    } else if let Some(prev) = existing_remote {
        (prev.has_goldberg_settings, prev.goldberg_hash.clone())
    } else {
        (
            prev_rec
                .as_ref()
                .map(|r| !r.last_synced_goldberg_hash.is_empty())
                .unwrap_or(false),
            prev_rec
                .as_ref()
                .map(|r| r.last_synced_goldberg_hash.clone())
                .unwrap_or_default(),
        )
    };

    let remote_meta = RemoteGameMeta {
        app_id,
        title: title.to_string(),
        updated_at,
        device_id: device.device_id,
        device_name: device.device_name,
        files_hash: meta_hash.clone(),
        file_count: meta_count,
        total_bytes: meta_bytes,
        latest_snapshot_id: meta_snap_id.clone(),
        has_goldberg_settings: meta_has_gb,
        goldberg_hash: meta_gb_hash.clone(),
    };
    let meta_bytes = serde_json::to_vec_pretty(&remote_meta)
        .map_err(|e| format!("Failed serializing game-meta.json: {e}"))?;
    run_authed_drive(&root_dir, &mut tokens, |tok| {
        let game_folder_id = game_folder_id.clone();
        let meta_bytes = meta_bytes.clone();
        async move {
            drive_upsert_file(
                client,
                &tok,
                &game_folder_id,
                "game-meta.json",
                "application/json",
                &meta_bytes,
            )
            .await
        }
    })
    .await?;

    let meta_hash_saved = meta_hash.clone();
    let meta_snap_saved = meta_snap_id.clone();
    let _ = update_sync_ledger(&root_dir, move |ledger| {
        ledger.games.insert(
            app_id,
            GameSyncRecord {
                last_synced_hash: meta_hash_saved,
                last_synced_at: updated_at,
                remote_updated_at: updated_at,
                last_snapshot_id: meta_snap_saved,
                last_synced_goldberg_hash: meta_gb_hash,
            },
        );
    });

    Ok(CloudGameSyncResult {
        app_id,
        uploaded: true,
        files_hash: meta_hash,
        snapshot_id: meta_snap_id,
    })
}

async fn download_and_apply_game_from_drive(
    app: &AppHandle,
    app_id: u32,
    title: &str,
    specific_file_id: Option<&str>,
) -> Result<CloudApplyResult, String> {
    download_and_apply_game_selective(app, app_id, title, specific_file_id, true, true).await
}

async fn download_and_apply_game_selective(
    app: &AppHandle,
    app_id: u32,
    title: &str,
    specific_file_id: Option<&str>,
    apply_saves: bool,
    apply_gb: bool,
) -> Result<CloudApplyResult, String> {
    let root_dir = sync_root_dir(app)?;
    let mut tokens = ensure_valid_access_token(&root_dir).await?;
    let client = transfer_client();
    let app_str = app_id.to_string();

    let game_folder_id = run_authed_drive(&root_dir, &mut tokens, |tok| {
        let app_str = app_str.clone();
        async move {
            resolve_drive_folder_readonly(
                client,
                &tok,
                &[DRIVE_SYNC_FOLDER_NAME, "games", &app_str],
            )
            .await
        }
    })
    .await?
    .ok_or_else(|| format!("No cloud backup folder found on Google Drive for game {app_id}."))?;

    let remote_meta = run_authed_drive(&root_dir, &mut tokens, |tok| {
        let game_folder_id = game_folder_id.clone();
        async move { fetch_remote_game_meta_in_folder(client, &tok, &game_folder_id, app_id).await }
    })
    .await?
    .map(|(_, m)| m);

    let target_zip_id = match specific_file_id {
        Some(id) if !id.trim().is_empty() => Some(id.to_string()),
        _ if apply_saves => run_authed_drive(&root_dir, &mut tokens, |tok| {
            let game_folder_id = game_folder_id.clone();
            async move {
                drive_find_file_in_folder(
                    client,
                    &tok,
                    "latest.zip",
                    Some(&game_folder_id),
                    Some(false),
                )
                .await
            }
        })
        .await?
        .map(|f| f.id),
        _ => None,
    };

    if let Some(id) = specific_file_id {
        if !id.trim().is_empty() && target_zip_id.is_none() {
            return Err("Selected snapshot file was not found.".to_string());
        }
    }

    let snap_bytes = match target_zip_id {
        Some(ref fid) => Some(
            run_authed_drive(&root_dir, &mut tokens, |tok| {
                let fid = fid.clone();
                async move { drive_download_file_bytes(client, &tok, &fid).await }
            })
            .await?,
        ),
        None => None,
    };

    let gb_bytes = if apply_gb {
        match run_authed_drive(&root_dir, &mut tokens, |tok| {
            let game_folder_id = game_folder_id.clone();
            async move {
                drive_find_file_in_folder(
                    client,
                    &tok,
                    "goldberg-settings.zip",
                    Some(&game_folder_id),
                    Some(false),
                )
                .await
            }
        })
        .await?
        {
            Some(f) => {
                let fid = f.id;
                Some(
                    run_authed_drive(&root_dir, &mut tokens, |tok| {
                        let fid = fid.clone();
                        async move { drive_download_file_bytes(client, &tok, &fid).await }
                    })
                    .await?,
                )
            }
            None => None,
        }
    } else {
        None
    };

    if snap_bytes.is_none() && gb_bytes.is_none() {
        return Err("No cloud save snapshot (latest.zip) or Goldberg settings exist for this game.".to_string());
    }

    let has_snap_bytes = snap_bytes.is_some();
    let app_c = app.clone();
    let title_c = title.to_string();
    let snap_bytes_c = snap_bytes;
    let gb_bytes_c = gb_bytes;
    let (applied_files, remaining_pending, new_local_hash, new_local_gb_hash) =
        tauri::async_runtime::spawn_blocking(move || -> Result<(usize, bool, String, String), String> {
            let _guard = BACKUP_SYNC_LOCK
                .lock()
                .map_err(|_| "Backup engine is busy.".to_string())?;
            let storage = load_all_storage_sync(&app_c)?;
            let pending_dir = pending_saves_dir(&app_c)?;
            let mut applied_total = 0usize;

            if let Some(gb) = gb_bytes_c {
                applied_total += extract_goldberg_settings_bytes_to_targets(&gb, app_id, &pending_dir, &storage)?;
            }

            let remaining_pending = if let Some(ref sbytes) = snap_bytes_c {
                let _ = create_game_snapshot_internal(&app_c, app_id, &title_c, "pre-restore", true, &storage);
                let tmp_zip = std::env::temp_dir().join(format!("ds_cloud_dl_{}_{}.zip", app_id, now_unix_millis()));
                atomic_write_bytes(&tmp_zip, sbytes)?;
                let res = extract_save_payload_zip(
                    &tmp_zip,
                    app_id,
                    &title_c,
                    "cloud-restore",
                    &storage,
                    &pending_dir,
                );
                let _ = fs::remove_file(&tmp_zip);
                let (applied, pending) = res?;
                applied_total += applied;
                pending.is_some()
            } else {
                false
            };

            let (hash, _, _, _) = local_game_save_summary(&app_c, app_id, &storage)?;
            let gb_files = collect_goldberg_game_settings_files(app_id, &storage);
            let gb_hash = compute_goldberg_settings_hash(&gb_files).unwrap_or_default();
            Ok((applied_total, remaining_pending, hash, gb_hash))
        })
        .await
        .map_err(|e| format!("Save restore task failed: {e}"))??;

    if specific_file_id.is_none() && !remaining_pending {
        let _ = update_sync_ledger(&root_dir, move |ledger| {
            let existing = ledger.games.get(&app_id).cloned();
            let meta_hash = if has_snap_bytes {
                new_local_hash.clone()
            } else {
                existing.as_ref().map(|r| r.last_synced_hash.clone()).unwrap_or(new_local_hash)
            };
            let meta_gb_hash = if apply_gb {
                if !new_local_gb_hash.is_empty() {
                    new_local_gb_hash
                } else {
                    remote_meta
                        .as_ref()
                        .map(|m| m.goldberg_hash.clone())
                        .unwrap_or_default()
                }
            } else {
                existing.as_ref().map(|r| r.last_synced_goldberg_hash.clone()).unwrap_or_default()
            };
            ledger.games.insert(
                app_id,
                GameSyncRecord {
                    last_synced_hash: meta_hash,
                    last_synced_at: now_unix_secs(),
                    remote_updated_at: remote_meta.as_ref().map(|m| m.updated_at).unwrap_or(now_unix_secs()),
                    last_snapshot_id: remote_meta
                        .map(|m| m.latest_snapshot_id)
                        .or_else(|| existing.map(|r| r.last_snapshot_id))
                        .unwrap_or_default(),
                    last_synced_goldberg_hash: meta_gb_hash,
                },
            );
        });
    }

    Ok(CloudApplyResult {
        applied_files,
        remaining_pending,
    })
}

async fn upload_profile_to_drive_internal(app: &AppHandle, force: bool) -> Result<bool, String> {
    let root_dir = sync_root_dir(app)?;
    let tokens = ensure_valid_access_token(&root_dir).await?;
    let settings = load_sync_settings_from_root(&root_dir);
    let device = get_or_create_device_identity(&root_dir);

    let app_c = app.clone();
    let root_c = root_dir.clone();
    let settings_c = settings.clone();
    let (portable_bytes, policies_bytes, profile_hash, profile_count, lib_count, gb_global_bytes, lua_zip_bytes) =
        tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let _guard = BACKUP_SYNC_LOCK
                .lock()
                .map_err(|_| "Backup engine is busy.".to_string())?;
            let storage = load_all_storage_sync(&app_c)?;
            let portable = build_portable_storage_map(&app_c, &storage, &settings_c);
            let portable_bytes = serde_json::to_vec_pretty(&portable)
                .map_err(|e| format!("Failed serializing portable storage: {e}"))?;
            let policies = load_all_game_policies(&root_c);
            let policies_bytes = serde_json::to_vec_pretty(&policies)
                .map_err(|e| format!("Failed serializing game sync policies: {e}"))?;

            let global_gb_dir = game_bypasses::get_goldberg_saves_dir().join("settings");
            let gb_global_bytes = if settings_c.sync_goldberg_global {
                zip_dir_to_bytes(&global_gb_dir, MAX_CONFIG_FILE_BYTES)?
            } else {
                None
            };
            let lua_files = if settings_c.sync_library && settings_c.sync_steam_lua {
                collect_steam_lua_files(&storage)
            } else {
                Vec::new()
            };
            let lua_zip_bytes = if lua_files.is_empty() {
                None
            } else {
                Some(zip_file_list_to_bytes(&lua_files)?)
            };

            let mut hasher = Sha256::new();
            hasher.update(&portable_bytes);
            hasher.update(&policies_bytes);
            if let Some(ref gb) = gb_global_bytes {
                hasher.update(gb);
            }
            if let Some(ref lua) = lua_zip_bytes {
                hasher.update(lua);
            }
            let profile_hash = format!("{:x}", hasher.finalize());
            let (names, _) = parse_profiles_summary(&storage);
            let tracked = collect_all_tracked_app_ids(&app_c, &storage);
            Ok((portable_bytes, policies_bytes, profile_hash, names.len().max(1), tracked.len(), gb_global_bytes, lua_zip_bytes))
        })
        .await
        .map_err(|e| format!("Profile packaging task failed: {e}"))??;

    let mut tokens = tokens;
    let client = transfer_client();
    let root_folder_id = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
        ensure_drive_folder_path(client, &tok, &[DRIVE_SYNC_FOLDER_NAME]).await
    })
    .await?;

    let ledger = load_sync_ledger(&root_dir);
    if !force && ledger.profile_last_hash == profile_hash && !profile_hash.is_empty() {
        let remote_profile_exists = matches!(
            run_authed_drive(&root_dir, &mut tokens, |tok| async move {
                resolve_drive_folder_readonly(
                    fast_client(),
                    &tok,
                    &[DRIVE_SYNC_FOLDER_NAME, "profile"],
                )
                .await
            })
            .await,
            Ok(Some(_))
        );
        if remote_profile_exists {
            return Ok(false);
        }
        clear_drive_folder_cache();
    }
    let profile_folder_id = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
        ensure_drive_folder_path(client, &tok, &[DRIVE_SYNC_FOLDER_NAME, "profile"]).await
    })
    .await?;

    run_authed_drive(&root_dir, &mut tokens, |tok| {
        let profile_folder_id = profile_folder_id.clone();
        let portable_bytes = portable_bytes.clone();
        async move {
            drive_upsert_file(
                client,
                &tok,
                &profile_folder_id,
                "storage-portable.json",
                "application/json",
                &portable_bytes,
            )
            .await
        }
    })
    .await?;

    run_authed_drive(&root_dir, &mut tokens, |tok| {
        let profile_folder_id = profile_folder_id.clone();
        let policies_bytes = policies_bytes.clone();
        async move {
            drive_upsert_file(
                client,
                &tok,
                &profile_folder_id,
                "sync-policies.json",
                "application/json",
                &policies_bytes,
            )
            .await
        }
    })
    .await?;

    if let Some(ref gb_bytes) = gb_global_bytes {
        run_authed_drive(&root_dir, &mut tokens, |tok| {
            let profile_folder_id = profile_folder_id.clone();
            async move {
                drive_upsert_file(
                    client,
                    &tok,
                    &profile_folder_id,
                    "goldberg-global.zip",
                    "application/zip",
                    gb_bytes,
                )
                .await
            }
        })
        .await?;
    }

    if let Some(ref lua_bytes) = lua_zip_bytes {
        run_authed_drive(&root_dir, &mut tokens, |tok| {
            let profile_folder_id = profile_folder_id.clone();
            async move {
                drive_upsert_file(
                    client,
                    &tok,
                    &profile_folder_id,
                    "steam-lua.zip",
                    "application/zip",
                    lua_bytes,
                )
                .await
            }
        })
        .await?;
    }

    let updated_at = now_unix_secs();
    let sync_meta = CloudSyncMeta {
        schema_version: 1,
        updated_at,
        device_id: device.device_id,
        device_name: device.device_name,
        profile_hash: profile_hash.clone(),
        profile_count,
        library_game_count: lib_count,
    };
    let meta_bytes = serde_json::to_vec_pretty(&sync_meta)
        .map_err(|e| format!("Failed serializing sync-meta.json: {e}"))?;
    run_authed_drive(&root_dir, &mut tokens, |tok| {
        let root_folder_id = root_folder_id.clone();
        let meta_bytes = meta_bytes.clone();
        async move {
            drive_upsert_file(
                client,
                &tok,
                &root_folder_id,
                "sync-meta.json",
                "application/json",
                &meta_bytes,
            )
            .await
        }
    })
    .await?;

    let _ = update_sync_ledger(&root_dir, move |next_ledger| {
        next_ledger.profile_last_hash = profile_hash;
        next_ledger.profile_last_synced_at = updated_at;
    });

    Ok(true)
}

#[tauri::command]
pub async fn get_drive_oauth_config(app: AppHandle) -> Result<OAuthClientConfigView, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_dir = sync_root_dir(&app)?;
        let cfg = load_oauth_client_config(&root_dir);
        Ok(OAuthClientConfigView {
            client_id: cfg.client_id,
            has_client_secret: !cfg.client_secret.is_empty(),
            has_builtin_default: !effective_builtin_client_id().is_empty(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_drive_oauth_config(
    app: AppHandle,
    client_id: String,
    client_secret: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_dir = sync_root_dir(&app)?;
        save_oauth_client_config(&root_dir, &client_id, client_secret.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_google_drive_status(app: AppHandle) -> Result<DriveAccountStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_dir = sync_root_dir(&app)?;
        let tokens = load_drive_tokens(&root_dir);
        let ledger = load_sync_ledger(&root_dir);
        let oauth_cfg = load_oauth_client_config(&root_dir);
        let linking = OAUTH_IN_PROGRESS.load(Ordering::SeqCst);

        match tokens {
            Some(t) => Ok(DriveAccountStatus {
                linked: true,
                linking,
                email: t.email,
                display_name: t.display_name,
                needs_reauth: ledger.needs_reauth,
                last_profile_sync_at: (ledger.profile_last_synced_at > 0)
                    .then_some(ledger.profile_last_synced_at),
                configured_client_id: !oauth_cfg.client_id.is_empty() || !t.client_id.is_empty(),
            }),
            None => Ok(DriveAccountStatus {
                linked: false,
                linking,
                email: String::new(),
                display_name: String::new(),
                needs_reauth: false,
                last_profile_sync_at: None,
                configured_client_id: !oauth_cfg.client_id.is_empty(),
            }),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cancel_google_drive_link() {
    OAUTH_CANCELLED.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn link_google_drive(app: AppHandle) -> Result<DriveAccountStatus, String> {
    let root_dir = sync_root_dir(&app)?;
    let oauth_cfg = load_oauth_client_config(&root_dir);
    if oauth_cfg.client_id.trim().is_empty() {
        return Err("Google OAuth Client ID is not configured yet. Open Google OAuth Settings under Backups & Sync to enter your Desktop Client ID.".to_string());
    }
    if OAUTH_IN_PROGRESS.swap(true, Ordering::SeqCst) {
        return Err("A Google sign-in window is already waiting in your browser.".to_string());
    }
    OAUTH_CANCELLED.store(false, Ordering::SeqCst);

    struct ResetGuard;
    impl Drop for ResetGuard {
        fn drop(&mut self) {
            OAUTH_IN_PROGRESS.store(false, Ordering::SeqCst);
        }
    }
    let _reset = ResetGuard;

    let verifier = generate_random_urlsafe(64);
    let mut challenge_hasher = Sha256::new();
    challenge_hasher.update(verifier.as_bytes());
    let challenge = base64url_encode(&challenge_hasher.finalize());
    let expected_state = generate_random_urlsafe(24);

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not open local sign-in callback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Could not read local callback port: {e}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed configuring loopback listener: {e}"))?;

    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let auth_url = format!(
        "{GOOGLE_AUTH_URL}?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&access_type=offline&prompt=consent&state={}",
        url_encode_component(&oauth_cfg.client_id),
        url_encode_component(&redirect_uri),
        url_encode_component(DRIVE_SCOPE),
        url_encode_component(&challenge),
        url_encode_component(&expected_state),
    );

    open_system_browser(&auth_url)?;

    let code_result = tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + Duration::from_secs(180);
        while Instant::now() < deadline {
            if OAUTH_CANCELLED.load(Ordering::SeqCst) {
                return Err("Google Drive sign-in was cancelled.".to_string());
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut raw_buf = Vec::with_capacity(2048);
                    let mut tmp = [0u8; 2048];
                    loop {
                        match stream.read(&mut tmp) {
                            Ok(0) => break,
                            Ok(n) => {
                                raw_buf.extend_from_slice(&tmp[..n]);
                                if raw_buf.windows(4).any(|w| w == b"\r\n\r\n") || raw_buf.len() >= 16384 {
                                    break;
                                }
                            }
                            Err(_) => break,
                        }
                    }
                    let req = String::from_utf8_lossy(&raw_buf);
                    let first_line = req.lines().next().unwrap_or("");
                    let path_part = first_line.split_whitespace().nth(1).unwrap_or("");
                    if !path_part.starts_with("/callback") {
                        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
                        continue;
                    }
                    let query = path_part.split_once('?').map(|x| x.1).unwrap_or("");
                    let params = parse_query_params(query);
                    if let Some(err) = params.get("error") {
                        respond_oauth_html(
                            &mut stream,
                            "Sign-in cancelled",
                            "Google authorization was declined. You can close this tab.",
                            true,
                        );
                        return Err(format!("Google sign-in denied: {err}"));
                    }
                    if params.get("state").map(String::as_str) != Some(expected_state.as_str()) {
                        respond_oauth_html(
                            &mut stream,
                            "Verification failed",
                            "OAuth state mismatch. Please retry from DeadStream.",
                            true,
                        );
                        return Err("Google OAuth state verification failed.".to_string());
                    }
                    let Some(code) = params.get("code").cloned().filter(|c| !c.is_empty()) else {
                        respond_oauth_html(
                            &mut stream,
                            "Missing code",
                            "No authorization code returned from Google.",
                            true,
                        );
                        return Err("Google OAuth callback did not include a code.".to_string());
                    };
                    respond_oauth_html(
                        &mut stream,
                        "Google Drive Connected",
                        "DeadStream is now linked to your Google Drive. You can close this tab.",
                        false,
                    );
                    return Ok(code);
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(150));
                }
                Err(e) => {
                    return Err(format!("Loopback listener failed: {e}"));
                }
            }
        }
        Err("Timed out waiting for Google sign-in in your browser.".to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    let mut pairs: Vec<(&str, &str)> = vec![
        ("code", code_result.as_str()),
        ("client_id", oauth_cfg.client_id.as_str()),
        ("redirect_uri", redirect_uri.as_str()),
        ("grant_type", "authorization_code"),
        ("code_verifier", verifier.as_str()),
    ];
    if !oauth_cfg.client_secret.is_empty() {
        pairs.push(("client_secret", oauth_cfg.client_secret.as_str()));
    }
    let body = build_form_body(&pairs);

    let resp = transfer_client()
        .post(GOOGLE_TOKEN_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Failed exchanging authorization code: {e}"))?;

    let status = resp.status();
    let token_payload: TokenExchangeResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid token exchange response: {e}"))?;
    if !status.is_success() {
        return Err(token_payload
            .error_description
            .or(token_payload.error)
            .unwrap_or_else(|| format!("Google token exchange failed ({status})")));
    }

    let access_token = token_payload
        .access_token
        .ok_or_else(|| "Missing access token from Google.".to_string())?;
    let refresh_token = token_payload
        .refresh_token
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Google did not return a refresh token. Revoke DeadStream in Google Account security and re-link.".to_string())?;

    let mut email = String::new();
    let mut display_name = String::new();
    if let Ok(about_resp) = transfer_client()
        .get(format!("{DRIVE_ABOUT_API}?fields=user(emailAddress,displayName)"))
        .bearer_auth(&access_token)
        .send()
        .await
    {
        if about_resp.status().is_success() {
            if let Ok(about) = about_resp.json::<DriveAboutResponse>().await {
                if let Some(u) = about.user {
                    email = u.email_address.unwrap_or_default();
                    display_name = u.display_name.unwrap_or_default();
                }
            }
        }
    }

    let stored = DriveAuthTokens {
        access_token,
        refresh_token,
        expires_at: now_unix_secs().saturating_add(token_payload.expires_in.unwrap_or(3600)),
        email: email.clone(),
        display_name: display_name.clone(),
        client_id: oauth_cfg.client_id,
        client_secret: oauth_cfg.client_secret,
    };
    save_drive_tokens(&root_dir, &stored)?;
    clear_drive_folder_cache();

    Ok(DriveAccountStatus {
        linked: true,
        linking: false,
        email,
        display_name,
        needs_reauth: false,
        last_profile_sync_at: None,
        configured_client_id: true,
    })
}

#[tauri::command]
pub async fn unlink_google_drive(app: AppHandle, delete_cloud_folder: Option<bool>) -> Result<u32, String> {
    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let mut deleted_count = 0u32;
    let mut cloud_cleanup_err: Option<String> = None;

    if let Some(tokens) = load_drive_tokens(&root_dir) {
        if delete_cloud_folder.unwrap_or(false) {
            clear_drive_folder_cache();
            let client = transfer_client();
            match ensure_valid_access_token(&root_dir).await {
                Ok(mut active) => {
                    let res = async {
                        let folders = run_authed_drive(&root_dir, &mut active, |tok| async move {
                            drive_find_all_folders_by_name(client, &tok, DRIVE_SYNC_FOLDER_NAME, None).await
                        })
                        .await?;
                        for folder in folders {
                            let fid = folder.id;
                            run_authed_drive(&root_dir, &mut active, |tok| {
                                let fid = fid.clone();
                                async move { drive_delete_folder_tree(client, &tok, &fid).await }
                            })
                            .await?;
                            deleted_count += 1;
                        }
                        let remaining = run_authed_drive(&root_dir, &mut active, |tok| async move {
                            drive_find_all_folders_by_name(client, &tok, DRIVE_SYNC_FOLDER_NAME, None).await
                        })
                        .await?;
                        if !remaining.is_empty() {
                            return Err(format!(
                                "Could not remove {} DeadStreamSync folder(s) from Google Drive.",
                                remaining.len()
                            ));
                        }
                        Ok::<(), String>(())
                    }
                    .await;
                    if let Err(err) = res {
                        cloud_cleanup_err = Some(err);
                    }
                }
                Err(err) => {
                    cloud_cleanup_err = Some(err);
                }
            }
        }

        let revoke_body = build_form_body(&[("token", tokens.refresh_token.as_str())]);
        let _ = transfer_client()
            .post(GOOGLE_REVOKE_URL)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(revoke_body)
            .send()
            .await;
    }

    let auth_path = root_dir.join("drive_auth.dat");
    if auth_path.exists() {
        let _ = fs::remove_file(auth_path);
    }
    let ledger_path = root_dir.join("sync_state.json");
    if ledger_path.exists() {
        let _ = fs::remove_file(ledger_path);
    }
    clear_drive_folder_cache();
    if let Some(err) = cloud_cleanup_err {
        return Err(format!("Google Drive unlinked locally, but cloud folder cleanup failed: {err}"));
    }
    Ok(deleted_count)
}

#[tauri::command]
pub async fn check_game_cloud_sync_before_launch(
    app: AppHandle,
    app_id: u32,
    title: String,
) -> Result<LaunchSyncCheckResult, String> {
    let root_dir = sync_root_dir(&app)?;
    let settings = load_sync_settings_from_root(&root_dir);
    let policy = get_game_policy_for_app(&root_dir, app_id);
    if policy.sync_game && policy.sync_saves {
        let _ = crate::backup_sync::apply_pending_game_save(app.clone(), app_id, title.clone()).await;
    }
    let storage = load_all_storage_sync(&app)?;
    let (local_hash, local_file_count, local_total_bytes, local_updated_at) =
        local_game_save_summary(&app, app_id, &storage)?;

    let want_prelaunch_prompt =
        settings.auto_sync_saves && settings.sync_game_saves && policy.sync_game && policy.sync_saves && policy.pre_launch_check;
    let want_auto_restore_first_launch =
        settings.sync_game_saves && policy.sync_game && policy.sync_saves && policy.auto_restore_on_install && local_hash.is_empty();

    if (!want_prelaunch_prompt && !want_auto_restore_first_launch)
        || load_drive_tokens(&root_dir).is_none()
    {
        return Ok(LaunchSyncCheckResult {
            outcome: "proceed".to_string(),
            app_id,
            title,
            message: String::new(),
            local_hash,
            local_file_count,
            local_total_bytes,
            local_updated_at,
            cloud_hash: String::new(),
            cloud_file_count: 0,
            cloud_total_bytes: 0,
            cloud_updated_at: None,
            cloud_device_name: String::new(),
        });
    }

    let mut tokens = match ensure_valid_access_token(&root_dir).await {
        Ok(t) => t,
        Err(err) => {
            return Ok(LaunchSyncCheckResult {
                outcome: "proceed".to_string(),
                app_id,
                title,
                message: err,
                local_hash,
                local_file_count,
                local_total_bytes,
                local_updated_at,
                cloud_hash: String::new(),
                cloud_file_count: 0,
                cloud_total_bytes: 0,
                cloud_updated_at: None,
                cloud_device_name: String::new(),
            });
        }
    };

    let remote_meta = match run_authed_drive(&root_dir, &mut tokens, |tok| async move {
        fetch_remote_game_meta(fast_client(), &tok, app_id).await
    })
    .await
    {
        Ok(Some((_, m))) => m,
        Ok(None) | Err(_) => {
            return Ok(LaunchSyncCheckResult {
                outcome: "proceed".to_string(),
                app_id,
                title,
                message: String::new(),
                local_hash,
                local_file_count,
                local_total_bytes,
                local_updated_at,
                cloud_hash: String::new(),
                cloud_file_count: 0,
                cloud_total_bytes: 0,
                cloud_updated_at: None,
                cloud_device_name: String::new(),
            });
        }
    };

    if remote_meta.files_hash.is_empty() || remote_meta.files_hash == local_hash {
        return Ok(LaunchSyncCheckResult {
            outcome: "proceed".to_string(),
            app_id,
            title,
            message: String::new(),
            local_hash,
            local_file_count,
            local_total_bytes,
            local_updated_at,
            cloud_hash: remote_meta.files_hash,
            cloud_file_count: remote_meta.file_count,
            cloud_total_bytes: remote_meta.total_bytes,
            cloud_updated_at: Some(remote_meta.updated_at),
            cloud_device_name: remote_meta.device_name,
        });
    }

    let ledger = load_sync_ledger(&root_dir);
    let last_synced = ledger
        .games
        .get(&app_id)
        .map(|g| g.last_synced_hash.as_str())
        .unwrap_or("");

    let local_dirty = !local_hash.is_empty() && local_hash != last_synced;
    let outcome = if local_hash.is_empty() || !local_dirty {
        "cloud_newer"
    } else {
        "conflict"
    };

    if policy.auto_restore_on_install && local_hash.is_empty() {
        let _op_guard = sync_op_lock().lock().await;
        if let Ok(apply_res) = download_and_apply_game_selective(
            &app,
            app_id,
            &title,
            None,
            true,
            policy.sync_goldberg_settings && settings.sync_goldberg_game_settings,
        )
        .await
        {
            if apply_res.applied_files > 0 && !apply_res.remaining_pending {
                let _ = app.emit("cloud-sync-status", serde_json::json!({
                    "appId": app_id,
                    "uploaded": false,
                    "autoRestored": true,
                    "appliedFiles": apply_res.applied_files,
                }));
                let refreshed = load_all_storage_sync(&app)
                    .ok()
                    .and_then(|st| local_game_save_summary(&app, app_id, &st).ok());
                let (h, cnt, bytes, upd) = refreshed.unwrap_or((
                    remote_meta.files_hash.clone(),
                    apply_res.applied_files,
                    remote_meta.total_bytes,
                    Some(now_unix_secs()),
                ));
                return Ok(LaunchSyncCheckResult {
                    outcome: "proceed".to_string(),
                    app_id,
                    title,
                    message: String::new(),
                    local_hash: h,
                    local_file_count: cnt,
                    local_total_bytes: bytes,
                    local_updated_at: upd,
                    cloud_hash: remote_meta.files_hash,
                    cloud_file_count: remote_meta.file_count,
                    cloud_total_bytes: remote_meta.total_bytes,
                    cloud_updated_at: Some(remote_meta.updated_at),
                    cloud_device_name: remote_meta.device_name,
                });
            }
        }
    }

    if !want_prelaunch_prompt {
        return Ok(LaunchSyncCheckResult {
            outcome: "proceed".to_string(),
            app_id,
            title,
            message: String::new(),
            local_hash,
            local_file_count,
            local_total_bytes,
            local_updated_at,
            cloud_hash: remote_meta.files_hash,
            cloud_file_count: remote_meta.file_count,
            cloud_total_bytes: remote_meta.total_bytes,
            cloud_updated_at: Some(remote_meta.updated_at),
            cloud_device_name: remote_meta.device_name,
        });
    }

    Ok(LaunchSyncCheckResult {
        outcome: outcome.to_string(),
        app_id,
        title,
        message: String::new(),
        local_hash,
        local_file_count,
        local_total_bytes,
        local_updated_at,
        cloud_hash: remote_meta.files_hash,
        cloud_file_count: remote_meta.file_count,
        cloud_total_bytes: remote_meta.total_bytes,
        cloud_updated_at: Some(remote_meta.updated_at),
        cloud_device_name: remote_meta.device_name,
    })
}

#[tauri::command]
pub async fn resolve_game_launch_conflict(
    app: AppHandle,
    app_id: u32,
    title: String,
    resolution: String,
) -> Result<CloudApplyResult, String> {
    let _op_guard = sync_op_lock().lock().await;
    match resolution.as_str() {
        "keep_cloud" => download_and_apply_game_from_drive(&app, app_id, &title, None).await,
        "keep_both" => {
            let app_c = app.clone();
            let title_c = title.clone();
            tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
                let _guard = BACKUP_SYNC_LOCK
                    .lock()
                    .map_err(|_| "Backup engine is busy.".to_string())?;
                let storage = load_all_storage_sync(&app_c)?;
                let _ = archive_conflict_copy(&app_c, app_id, &title_c, &storage)?;
                Ok(())
            })
            .await
            .map_err(|e| format!("Conflict archive task failed: {e}"))??;
            download_and_apply_game_from_drive(&app, app_id, &title, None).await
        }
        "keep_local" => Ok(CloudApplyResult {
            applied_files: 0,
            remaining_pending: false,
        }),
        other => Err(format!("Unknown conflict resolution '{other}'.")),
    }
}

#[tauri::command]
pub async fn sync_game_on_exit(
    app: AppHandle,
    app_id: u32,
    title: String,
) -> Result<CloudGameSyncResult, String> {
    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let settings = load_sync_settings_from_root(&root_dir);
    let policy = get_game_policy_for_app(&root_dir, app_id);

    if !policy.sync_game || !policy.sync_saves {
        return Ok(CloudGameSyncResult {
            app_id,
            uploaded: false,
            files_hash: String::new(),
            snapshot_id: String::new(),
        });
    }

    if load_drive_tokens(&root_dir).is_none()
        || !settings.auto_sync_saves
        || !settings.sync_game_saves
        || !policy.post_exit_upload
    {
        let app_c = app.clone();
        let title_c = title.clone();
        let snap = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let _guard = BACKUP_SYNC_LOCK
                .lock()
                .map_err(|_| "Backup engine is busy.".to_string())?;
            let storage = load_all_storage_sync(&app_c)?;
            create_game_snapshot_internal(&app_c, app_id, &title_c, "auto-exit", false, &storage)
        })
        .await
        .map_err(|e| format!("Exit snapshot task failed: {e}"))??;
        return Ok(CloudGameSyncResult {
            app_id,
            uploaded: false,
            files_hash: snap.as_ref().map(|s| s.files_hash.clone()).unwrap_or_default(),
            snapshot_id: snap.map(|s| s.snapshot_id).unwrap_or_default(),
        });
    }

    let app_c = app.clone();
    let local_hash = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let storage = load_all_storage_sync(&app_c)?;
        let (h, _, _, _) = local_game_save_summary(&app_c, app_id, &storage)?;
        Ok(h)
    })
    .await
    .map_err(|e| format!("Exit hash scan failed: {e}"))??;

    let mut existing_remote_meta: Option<RemoteGameMeta> = None;
    if let Ok(mut tokens) = ensure_valid_access_token(&root_dir).await {
        if let Ok(Some((_, rmeta))) = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
            fetch_remote_game_meta(fast_client(), &tok, app_id).await
        })
        .await
        {
            let ledger = load_sync_ledger(&root_dir);
            let last_synced = ledger
                .games
                .get(&app_id)
                .map(|g| g.last_synced_hash.as_str())
                .unwrap_or("");
            if !rmeta.files_hash.is_empty()
                && !local_hash.is_empty()
                && rmeta.files_hash != local_hash
                && rmeta.files_hash != last_synced
            {
                let app_s = app.clone();
                let title_s = title.clone();
                let snap = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
                    let _guard = BACKUP_SYNC_LOCK
                        .lock()
                        .map_err(|_| "Backup engine is busy.".to_string())?;
                    let storage = load_all_storage_sync(&app_s)?;
                    create_game_snapshot_internal(&app_s, app_id, &title_s, "auto-exit-conflict", false, &storage)
                })
                .await
                .map_err(|e| format!("Exit conflict snapshot failed: {e}"))??;
                return Err(format!(
                    "Cloud save on '{}' changed remotely; local saves were preserved as snapshot '{}' instead of overwriting cloud.",
                    title,
                    snap.map(|s| s.snapshot_id).unwrap_or_else(|| "local".to_string())
                ));
            }
            existing_remote_meta = Some(rmeta);
        }
    }

    let result = upload_game_payload_selective(
        &app,
        app_id,
        &title,
        "auto-exit",
        false,
        true,
        policy.sync_goldberg_settings && settings.sync_goldberg_game_settings,
        existing_remote_meta.as_ref(),
    )
    .await?;
    let _ = app.emit("cloud-sync-status", &result);
    Ok(result)
}

#[tauri::command]
pub async fn upload_game_to_drive(
    app: AppHandle,
    app_id: u32,
    title: String,
    force: Option<bool>,
) -> Result<CloudGameSyncResult, String> {
    let _op_guard = sync_op_lock().lock().await;
    upload_game_payload_internal(&app, app_id, &title, "manual-cloud", force.unwrap_or(true)).await
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoRestoreInstallResult {
    pub status: String,
    pub applied_files: usize,
    pub remaining_pending: bool,
}

#[tauri::command]
pub async fn auto_restore_game_save_on_install(
    app: AppHandle,
    app_id: u32,
    title: String,
) -> Result<AutoRestoreInstallResult, String> {
    if app_id == 0 {
        return Ok(AutoRestoreInstallResult {
            status: "skipped".to_string(),
            applied_files: 0,
            remaining_pending: false,
        });
    }

    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let settings = load_sync_settings_from_root(&root_dir);
    let policy = get_game_policy_for_app(&root_dir, app_id);

    if !policy.sync_game
        || !policy.sync_saves
        || !policy.auto_restore_on_install
        || !settings.sync_game_saves
        || load_drive_tokens(&root_dir).is_none()
    {
        return Ok(AutoRestoreInstallResult {
            status: "skipped".to_string(),
            applied_files: 0,
            remaining_pending: false,
        });
    }

    let storage = load_all_storage_sync(&app)?;
    let _ = crate::backup_sync::apply_pending_game_save(app.clone(), app_id, title.clone()).await;
    let (local_hash, _, _, _) = local_game_save_summary(&app, app_id, &storage)?;

    let mut tokens = ensure_valid_access_token(&root_dir).await?;
    let remote_meta = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
        fetch_remote_game_meta(fast_client(), &tok, app_id).await
    })
    .await?;

    let Some((_, rmeta)) = remote_meta else {
        return Ok(AutoRestoreInstallResult {
            status: "no_cloud_save".to_string(),
            applied_files: 0,
            remaining_pending: false,
        });
    };

    if rmeta.files_hash.is_empty() {
        return Ok(AutoRestoreInstallResult {
            status: "no_cloud_save".to_string(),
            applied_files: 0,
            remaining_pending: false,
        });
    }

    if !local_hash.is_empty() && local_hash == rmeta.files_hash {
        return Ok(AutoRestoreInstallResult {
            status: "up_to_date".to_string(),
            applied_files: 0,
            remaining_pending: false,
        });
    }

    let apply_res = download_and_apply_game_selective(
        &app,
        app_id,
        &title,
        None,
        true,
        policy.sync_goldberg_settings && settings.sync_goldberg_game_settings,
    )
    .await?;

    let _ = app.emit(
        "cloud-sync-status",
        serde_json::json!({
            "appId": app_id,
            "uploaded": false,
            "autoRestored": true,
            "appliedFiles": apply_res.applied_files,
            "remainingPending": apply_res.remaining_pending,
        }),
    );

    Ok(AutoRestoreInstallResult {
        status: if apply_res.remaining_pending {
            "staged_until_folder_ready".to_string()
        } else {
            "restored".to_string()
        },
        applied_files: apply_res.applied_files,
        remaining_pending: apply_res.remaining_pending,
    })
}

#[tauri::command]
pub async fn download_game_from_drive(
    app: AppHandle,
    app_id: u32,
    title: String,
    snapshot_file_id: Option<String>,
) -> Result<CloudApplyResult, String> {
    let _op_guard = sync_op_lock().lock().await;
    download_and_apply_game_from_drive(&app, app_id, &title, snapshot_file_id.as_deref()).await
}

#[tauri::command]
pub async fn delete_game_cloud_snapshot(app: AppHandle, file_id: String) -> Result<(), String> {
    if file_id.trim().is_empty() {
        return Err("Missing snapshot file ID.".to_string());
    }
    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let client = transfer_client();
    let mut tokens = ensure_valid_access_token(&root_dir).await?;
    let fid = file_id.trim().to_string();
    run_authed_drive(&root_dir, &mut tokens, |tok| {
        let fid = fid.clone();
        async move { drive_delete_file(client, &tok, &fid).await }
    })
    .await
}

#[tauri::command]
pub async fn delete_game_cloud_data(app: AppHandle, app_id: u32) -> Result<bool, String> {
    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let app_str = app_id.to_string();
    let client = transfer_client();

    clear_drive_folder_cache();
    let mut active = ensure_valid_access_token(&root_dir).await?;
    let root_folders = run_authed_drive(&root_dir, &mut active, |tok| async move {
        drive_find_all_folders_by_name(client, &tok, DRIVE_SYNC_FOLDER_NAME, None).await
    })
    .await?;

    let mut deleted = false;
    for sync_root in root_folders {
        let sroot = sync_root.id;
        let games_dirs = run_authed_drive(&root_dir, &mut active, |tok| {
            let sroot = sroot.clone();
            async move {
                drive_find_all_folders_by_name(client, &tok, "games", Some(&sroot)).await
            }
        })
        .await?;
        for gdir in games_dirs {
            let gid = gdir.id;
            let app_dirs = run_authed_drive(&root_dir, &mut active, |tok| {
                let gid = gid.clone();
                let app_str = app_str.clone();
                async move {
                    drive_find_all_folders_by_name(client, &tok, &app_str, Some(&gid)).await
                }
            })
            .await?;
            for folder in app_dirs {
                let fid = folder.id;
                run_authed_drive(&root_dir, &mut active, |tok| {
                    let fid = fid.clone();
                    async move { drive_delete_folder_tree(client, &tok, &fid).await }
                })
                .await?;
                deleted = true;
            }
        }
    }

    clear_drive_folder_cache();
    let _ = update_sync_ledger(&root_dir, |ledger| {
        ledger.games.remove(&app_id);
    });
    Ok(deleted)
}

#[tauri::command]
pub async fn get_game_cloud_state(app: AppHandle, app_id: u32) -> Result<GameCloudState, String> {
    let root_dir = sync_root_dir(&app)?;
    if load_drive_tokens(&root_dir).is_none() {
        return Ok(GameCloudState {
            linked: false,
            remote_meta: None,
            remote_snapshots: Vec::new(),
            last_synced_hash: String::new(),
            last_synced_at: None,
        });
    }

    let mut tokens = ensure_valid_access_token(&root_dir).await?;
    let ledger = load_sync_ledger(&root_dir);
    let game_rec = ledger.games.get(&app_id);

    let client = transfer_client();
    let app_str = app_id.to_string();
    let remote = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
        fetch_remote_game_meta(client, &tok, app_id).await
    })
    .await?;
    let remote_meta = remote.as_ref().map(|(_, m)| m.clone());

    let mut remote_snapshots = Vec::new();
    if let Some(history_id) = run_authed_drive(&root_dir, &mut tokens, |tok| {
        let app_str = app_str.clone();
        async move {
            resolve_drive_folder_readonly(
                client,
                &tok,
                &[DRIVE_SYNC_FOLDER_NAME, "games", &app_str, "history"],
            )
            .await
        }
    })
    .await?
    {
        if let Ok(items) = run_authed_drive(&root_dir, &mut tokens, |tok| {
            let history_id = history_id.clone();
            async move { drive_list_folder_files(client, &tok, &history_id).await }
        })
        .await
        {
            remote_snapshots = items
                .into_iter()
                .map(|f| RemoteSnapshotItem {
                    file_id: f.id,
                    name: f.name,
                    created_time: f.created_time,
                    size_bytes: f.size.and_then(|s| s.parse().ok()).unwrap_or(0),
                })
                .collect();
        }
    }

    Ok(GameCloudState {
        linked: true,
        remote_meta,
        remote_snapshots,
        last_synced_hash: game_rec.map(|r| r.last_synced_hash.clone()).unwrap_or_default(),
        last_synced_at: game_rec.map(|r| r.last_synced_at).filter(|t| *t > 0),
    })
}

pub(crate) fn record_pending_apply_in_ledger(
    app: &AppHandle,
    app_id: u32,
    files_hash: &str,
    gb_hash: &str,
    clear_pending: bool,
) {
    if !clear_pending || files_hash.is_empty() {
        return;
    }
    if let Ok(root_dir) = sync_root_dir(app) {
        let fh = files_hash.to_string();
        let gh = gb_hash.to_string();
        let _ = update_sync_ledger(&root_dir, move |ledger| {
            let entry = ledger.games.entry(app_id).or_default();
            entry.last_synced_hash = fh;
            entry.last_synced_at = now_unix_secs();
            if !gh.is_empty() {
                entry.last_synced_goldberg_hash = gh;
            }
        });
    }
}

#[tauri::command]
pub async fn sync_profile_to_drive(app: AppHandle, force: Option<bool>) -> Result<bool, String> {
    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let settings = load_sync_settings_from_root(&root_dir);
    if load_drive_tokens(&root_dir).is_none() {
        return Ok(false);
    }
    if !force.unwrap_or(false) && !settings.auto_sync_profile {
        return Ok(false);
    }
    upload_profile_to_drive_internal(&app, force.unwrap_or(false)).await
}

#[tauri::command]
pub async fn sync_all_with_drive(app: AppHandle) -> Result<CloudSyncAllResult, String> {
    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let mut tokens = ensure_valid_access_token(&root_dir).await?;
    let settings = load_sync_settings_from_root(&root_dir);
    let policies = load_all_game_policies(&root_dir);

    let _ = app.emit("cloud-sync-progress", "Syncing profile & Goldberg settings…");
    let profile_uploaded = upload_profile_to_drive_internal(&app, false).await?;

    if !settings.sync_game_saves && !settings.sync_goldberg_game_settings {
        return Ok(CloudSyncAllResult {
            profile_uploaded,
            games_uploaded: 0,
            games_downloaded: 0,
            conflicts: Vec::new(),
            errors: Vec::new(),
        });
    }

    let _ = app.emit("cloud-sync-progress", "Scanning library & Google Drive save index…");
    let running_ids: std::collections::BTreeSet<u32> = crate::game_runtime::running_game_ids_sync(None, None)
        .unwrap_or_default()
        .into_iter()
        .collect();

    let (remote_folders, tracked, local_summaries) = {
        let app_clone = app.clone();
        let scan_task = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let storage = load_all_storage_sync(&app_clone)?;
            let _ = apply_pending_steam_lua_if_available(&app_clone, &storage);
            let tracked = collect_all_tracked_app_ids(&app_clone, &storage);
            let mut summaries: HashMap<u32, (String, usize, u64, Option<u64>, String)> = HashMap::new();
            for &app_id in tracked.keys() {
                let (h, cnt, bytes, mtime) = local_game_save_summary(&app_clone, app_id, &storage)?;
                let gb_files = collect_goldberg_game_settings_files(app_id, &storage);
                let gb_hash = compute_goldberg_settings_hash(&gb_files).unwrap_or_default();
                summaries.insert(app_id, (h, cnt, bytes, mtime, gb_hash));
            }
            Ok((tracked, summaries))
        });
        let folders = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
            list_remote_game_folders(fast_client(), &tok).await
        })
        .await?;
        let (mut tracked, mut summaries) = scan_task.await.map_err(|e| e.to_string())??;
        let storage_for_extra = load_all_storage_sync(&app)?;
        for &remote_id in folders.keys() {
            if !tracked.contains_key(&remote_id) {
                tracked.insert(remote_id, format!("App {remote_id}"));
                let (h, cnt, bytes, mtime) = local_game_save_summary(&app, remote_id, &storage_for_extra)?;
                let gb_files = collect_goldberg_game_settings_files(remote_id, &storage_for_extra);
                let gb_hash = compute_goldberg_settings_hash(&gb_files).unwrap_or_default();
                summaries.insert(remote_id, (h, cnt, bytes, mtime, gb_hash));
            }
        }
        (folders, tracked, summaries)
    };

    let ledger = load_sync_ledger(&root_dir);
    let mut remote_metas: HashMap<u32, (String, RemoteGameMeta)> = HashMap::new();
    let mut fetch_errors: HashMap<u32, String> = HashMap::new();
    let remote_entries: Vec<(u32, String)> = remote_folders.into_iter().collect();

    if !remote_entries.is_empty() {
        let _ = app.emit(
            "cloud-sync-progress",
            format!("Checking {} backed-up game(s)…", remote_entries.len()),
        );
        for chunk in remote_entries.chunks(4) {
            let mut handles = Vec::with_capacity(chunk.len());
            for (app_id, folder_id) in chunk {
                let id = *app_id;
                let fid = folder_id.clone();
                let tok = tokens.access_token.clone();
                handles.push(tauri::async_runtime::spawn(async move {
                    let meta = fetch_remote_game_meta_in_folder(fast_client(), &tok, &fid, id).await;
                    (id, meta)
                }));
            }
            let mut hit_401 = false;
            for handle in handles {
                if let Ok((id, res)) = handle.await {
                    match res {
                        Ok(Some(meta)) => {
                            remote_metas.insert(id, meta);
                        }
                        Ok(None) => {}
                        Err(err) if err.contains("(401") => {
                            hit_401 = true;
                            fetch_errors.insert(id, err);
                        }
                        Err(err) => {
                            fetch_errors.insert(id, err);
                        }
                    }
                }
            }
            if hit_401 {
                tokens = force_refresh_access_token(&root_dir, Some(&tokens.access_token)).await?;
                for (app_id, folder_id) in chunk {
                    if fetch_errors.get(app_id).is_some_and(|e| e.contains("(401")) {
                        match fetch_remote_game_meta_in_folder(fast_client(), &tokens.access_token, folder_id, *app_id).await {
                            Ok(Some(meta)) => {
                                fetch_errors.remove(app_id);
                                remote_metas.insert(*app_id, meta);
                            }
                            Ok(None) => {
                                fetch_errors.remove(app_id);
                            }
                            Err(err) => {
                                fetch_errors.insert(*app_id, err);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut games_uploaded = 0usize;
    let mut games_downloaded = 0usize;
    let mut conflicts = Vec::new();
    let mut errors = Vec::new();
    let total_games = tracked.len();

    for (idx, (app_id, title)) in tracked.into_iter().enumerate() {
        if running_ids.contains(&app_id) {
            continue;
        }
        if let Some(fetch_err) = fetch_errors.get(&app_id) {
            errors.push(format!("{title}: {fetch_err}"));
            continue;
        }

        let policy = policies.get(&app_id).cloned().unwrap_or_default();
        if !policy.sync_game {
            continue;
        }
        let allow_saves = settings.sync_game_saves && policy.sync_saves;
        let allow_gb = settings.sync_goldberg_game_settings && policy.sync_goldberg_settings;
        if !allow_saves && !allow_gb {
            continue;
        }

        let Some((local_hash, local_file_count, local_total_bytes, local_updated_at, local_gb_hash)) =
            local_summaries.get(&app_id).cloned()
        else {
            continue;
        };

        let remote = remote_metas.get(&app_id).map(|(_, m)| m);
        let rec = ledger.games.get(&app_id).cloned();
        let last_synced = rec.as_ref().map(|g| g.last_synced_hash.as_str()).unwrap_or("");
        let last_synced_gb = rec
            .as_ref()
            .map(|g| g.last_synced_goldberg_hash.as_str())
            .unwrap_or("");

        match remote {
            None => {
                let up_saves = allow_saves && !local_hash.is_empty();
                let up_gb = allow_gb && !local_gb_hash.is_empty();
                if up_saves || up_gb {
                    let _ = app.emit(
                        "cloud-sync-progress",
                        format!("Uploading ({}/{total_games}): {title}…", idx + 1),
                    );
                    match upload_game_payload_selective(
                        &app, app_id, &title, "sync-all", true, up_saves, up_gb, None,
                    )
                    .await
                    {
                        Ok(res) if res.uploaded => games_uploaded += 1,
                        Ok(_) => {}
                        Err(err) => errors.push(format!("{title}: {err}")),
                    }
                }
            }
            Some(rmeta) => {
                let mut did_upload = false;
                let mut did_download = false;

                let mut up_saves = false;
                let mut dl_saves = false;
                if allow_saves && rmeta.files_hash != local_hash {
                    let local_dirty = !local_hash.is_empty() && local_hash != last_synced;
                    let cloud_dirty = !rmeta.files_hash.is_empty() && rmeta.files_hash != last_synced;

                    if cloud_dirty && !local_dirty {
                        dl_saves = true;
                    } else if local_dirty && !cloud_dirty {
                        up_saves = true;
                    } else if local_dirty && cloud_dirty {
                        conflicts.push(LaunchSyncCheckResult {
                            outcome: "conflict".to_string(),
                            app_id,
                            title: title.clone(),
                            message: String::new(),
                            local_hash: local_hash.clone(),
                            local_file_count,
                            local_total_bytes,
                            local_updated_at,
                            cloud_hash: rmeta.files_hash.clone(),
                            cloud_file_count: rmeta.file_count,
                            cloud_total_bytes: rmeta.total_bytes,
                            cloud_updated_at: Some(rmeta.updated_at),
                            cloud_device_name: rmeta.device_name.clone(),
                        });
                    }
                } else if allow_saves
                    && !local_hash.is_empty()
                    && rmeta.files_hash == local_hash
                    && last_synced != local_hash
                {
                    let snap_id_fallback = rmeta.latest_snapshot_id.clone();
                    let synced_hash = local_hash.clone();
                    let remote_updated = rmeta.updated_at;
                    let _ = update_sync_ledger(&root_dir, move |disk_ledger| {
                        let entry = disk_ledger.games.entry(app_id).or_default();
                        entry.last_synced_hash = synced_hash;
                        entry.remote_updated_at = remote_updated;
                        if entry.last_snapshot_id.is_empty() {
                            entry.last_snapshot_id = snap_id_fallback;
                        }
                    });
                }

                let mut up_gb = false;
                let mut dl_gb = false;
                if allow_gb {
                    let remote_gb = if !rmeta.goldberg_hash.is_empty() {
                        rmeta.goldberg_hash.as_str()
                    } else if rmeta.has_goldberg_settings {
                        "__legacy__"
                    } else {
                        ""
                    };
                    if remote_gb != local_gb_hash {
                        let local_gb_dirty = !local_gb_hash.is_empty() && local_gb_hash != last_synced_gb;
                        let cloud_gb_dirty = !remote_gb.is_empty() && remote_gb != last_synced_gb;
                        if local_gb_hash.is_empty() && !remote_gb.is_empty() {
                            dl_gb = true;
                        } else if !local_gb_hash.is_empty() && remote_gb.is_empty() {
                            up_gb = true;
                        } else if cloud_gb_dirty && !local_gb_dirty && remote_gb != "__legacy__" {
                            dl_gb = true;
                        } else if local_gb_dirty && !cloud_gb_dirty {
                            up_gb = true;
                        }
                    } else if !local_gb_hash.is_empty() && last_synced_gb != local_gb_hash {
                        let gb_saved = local_gb_hash.clone();
                        let _ = update_sync_ledger(&root_dir, move |disk_ledger| {
                            let entry = disk_ledger.games.entry(app_id).or_default();
                            entry.last_synced_goldberg_hash = gb_saved;
                        });
                    }
                }

                if dl_saves || dl_gb {
                    let _ = app.emit(
                        "cloud-sync-progress",
                        format!("Downloading ({}/{total_games}): {title}…", idx + 1),
                    );
                    match download_and_apply_game_selective(&app, app_id, &title, None, dl_saves, dl_gb).await {
                        Ok(dl) if dl.applied_files > 0 || dl.remaining_pending => did_download = true,
                        Ok(_) => {}
                        Err(err) => errors.push(format!("{title}: {err}")),
                    }
                }

                if up_saves || up_gb {
                    let _ = app.emit(
                        "cloud-sync-progress",
                        format!("Uploading ({}/{total_games}): {title}…", idx + 1),
                    );
                    match upload_game_payload_selective(
                        &app,
                        app_id,
                        &title,
                        "sync-all",
                        true,
                        up_saves,
                        up_gb,
                        Some(rmeta),
                    )
                    .await
                    {
                        Ok(up) if up.uploaded => did_upload = true,
                        Ok(_) => {}
                        Err(err) => errors.push(format!("{title}: {err}")),
                    }
                }

                if did_upload {
                    games_uploaded += 1;
                }
                if did_download {
                    games_downloaded += 1;
                }
            }
        }
    }

    Ok(CloudSyncAllResult {
        profile_uploaded,
        games_uploaded,
        games_downloaded,
        conflicts,
        errors,
    })
}

#[tauri::command]
pub async fn restore_profile_from_drive(
    app: AppHandle,
    restore_saves: Option<bool>,
) -> Result<CloudProfileRestoreResult, String> {
    let _op_guard = sync_op_lock().lock().await;
    let root_dir = sync_root_dir(&app)?;
    let mut tokens = ensure_valid_access_token(&root_dir).await?;
    let client = transfer_client();

    let profile_folder_id = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
        resolve_drive_folder_readonly(
            client,
            &tok,
            &[DRIVE_SYNC_FOLDER_NAME, "profile"],
        )
        .await
    })
    .await?
    .ok_or_else(|| "No DeadStreamSync/profile folder found on your Google Drive.".to_string())?;

    let portable_file = run_authed_drive(&root_dir, &mut tokens, |tok| {
        let profile_folder_id = profile_folder_id.clone();
        async move {
            drive_find_file_in_folder(
                client,
                &tok,
                "storage-portable.json",
                Some(&profile_folder_id),
                Some(false),
            )
            .await
        }
    })
    .await?
    .ok_or_else(|| "No cloud profile (storage-portable.json) found on your Google Drive.".to_string())?;

    let pid = portable_file.id;
    let portable_bytes = run_authed_drive(&root_dir, &mut tokens, |tok| {
        let pid = pid.clone();
        async move { drive_download_file_bytes(client, &tok, &pid).await }
    })
    .await?;
    let portable_map: HashMap<String, String> = serde_json::from_slice(&portable_bytes)
        .map_err(|e| format!("Corrupt cloud storage-portable.json: {e}"))?;

    let gb_global_bytes = match run_authed_drive(&root_dir, &mut tokens, |tok| {
        let profile_folder_id = profile_folder_id.clone();
        async move {
            drive_find_file_in_folder(
                client,
                &tok,
                "goldberg-global.zip",
                Some(&profile_folder_id),
                Some(false),
            )
            .await
        }
    })
    .await?
    {
        Some(f) => {
            let fid = f.id;
            run_authed_drive(&root_dir, &mut tokens, |tok| {
                let fid = fid.clone();
                async move { drive_download_file_bytes(client, &tok, &fid).await }
            })
            .await
            .ok()
        }
        None => None,
    };

    let lua_zip_bytes = match run_authed_drive(&root_dir, &mut tokens, |tok| {
        let profile_folder_id = profile_folder_id.clone();
        async move {
            drive_find_file_in_folder(
                client,
                &tok,
                "steam-lua.zip",
                Some(&profile_folder_id),
                Some(false),
            )
            .await
        }
    })
    .await?
    {
        Some(f) => {
            let fid = f.id;
            run_authed_drive(&root_dir, &mut tokens, |tok| {
                let fid = fid.clone();
                async move { drive_download_file_bytes(client, &tok, &fid).await }
            })
            .await
            .ok()
        }
        None => None,
    };

    let policies_bytes = match run_authed_drive(&root_dir, &mut tokens, |tok| {
        let profile_folder_id = profile_folder_id.clone();
        async move {
            drive_find_file_in_folder(
                client,
                &tok,
                "sync-policies.json",
                Some(&profile_folder_id),
                Some(false),
            )
            .await
        }
    })
    .await?
    {
        Some(f) => {
            let fid = f.id;
            run_authed_drive(&root_dir, &mut tokens, |tok| {
                let fid = fid.clone();
                async move { drive_download_file_bytes(client, &tok, &fid).await }
            })
            .await
            .ok()
        }
        None => None,
    };

    let app_c = app.clone();
    let root_c = root_dir.clone();
    let (restored_keys, relink_required_games, updated_storage) =
        tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let _guard = BACKUP_SYNC_LOCK
                .lock()
                .map_err(|_| "Backup engine is busy.".to_string())?;
            if let Some(ref pbytes) = policies_bytes {
                merge_game_policies_from_bytes(&root_c, pbytes);
            }
            let (count, relinks, current) = apply_portable_storage_on_restore(&app_c, portable_map)?;

            if let Some(gb_bytes) = gb_global_bytes {
                let global_gb_dir = game_bypasses::get_goldberg_saves_dir().join("settings");
                extract_zip_bytes_to_dir(&gb_bytes, &global_gb_dir)?;
            }

            if let Some(lua_bytes) = lua_zip_bytes {
                if let Ok(lua_target) = extract_steam_lua_target_dir(&app_c, &current) {
                    extract_zip_bytes_to_dir(&lua_bytes, &lua_target)?;
                }
            }

            Ok((count, relinks, current))
        })
        .await
        .map_err(|e| format!("Profile restore task failed: {e}"))??;

    let mut restored_save_games = 0usize;
    let mut staged_pending_games = 0usize;
    let mut pre_restore_backup_count = 0usize;

    if restore_saves.unwrap_or(true) {
        if let Ok(remote_folders) = run_authed_drive(&root_dir, &mut tokens, |tok| async move {
            list_remote_game_folders(client, &tok).await
        })
        .await
        {
            let tracked_titles = collect_all_tracked_app_ids(&app, &updated_storage);
            for (app_id, _) in remote_folders {
                let title = tracked_titles
                    .get(&app_id)
                    .cloned()
                    .unwrap_or_else(|| format!("App {app_id}"));
                let app_c = app.clone();
                let title_c = title.clone();
                let storage_snap = updated_storage.clone();
                let pre_snap = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
                    let _guard = BACKUP_SYNC_LOCK
                        .lock()
                        .map_err(|_| "Backup engine is busy.".to_string())?;
                    create_game_snapshot_internal(&app_c, app_id, &title_c, "pre-restore", true, &storage_snap)
                })
                .await
                .map_err(|e| format!("Pre-restore snapshot task failed: {e}"))?;
                if matches!(pre_snap, Ok(Some(_))) {
                    pre_restore_backup_count += 1;
                }
                if let Ok(applied) = download_and_apply_game_from_drive(&app, app_id, &title, None).await {
                    if applied.applied_files > 0 {
                        restored_save_games += 1;
                    }
                    if applied.remaining_pending {
                        staged_pending_games += 1;
                    }
                }
            }
        }
    }

    let _ = sync_backups_dir(&app);

    Ok(CloudProfileRestoreResult {
        restored_storage_keys: restored_keys,
        restored_save_games,
        staged_pending_games,
        relink_required_games,
        pre_restore_backup_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_base64url_and_form_encoding() {
        assert_eq!(base64url_encode(b"deadstream"), "ZGVhZHN0cmVhbQ");
        assert_eq!(
            build_form_body(&[("a", "hello world"), ("b", "x+y=z")]),
            "a=hello%20world&b=x%2By%3Dz"
        );
        let parsed = parse_query_params("state=abc&code=4%2F0Af&scope=drive.file");
        assert_eq!(parsed.get("state").unwrap(), "abc");
        assert_eq!(parsed.get("code").unwrap(), "4/0Af");
    }

    #[test]
    fn test_dpapi_roundtrip() {
        let secret = br#"{"refreshToken":"1//test-token","email":"user@example.com"}"#;
        let encrypted = dpapi_protect(secret).unwrap();
        let decrypted = dpapi_unprotect(&encrypted).unwrap();
        assert_eq!(decrypted, secret);
    }

    #[test]
    fn test_legacy_remote_meta_and_ledger_deserialize() {
        let legacy_meta = br#"{
            "appId": 2406770,
            "title": "Test Game",
            "updatedAt": 1700000000,
            "deviceId": "dev-1",
            "deviceName": "PC",
            "filesHash": "abc123",
            "fileCount": 2,
            "totalBytes": 1024,
            "latestSnapshotId": "snap-1",
            "hasGoldbergSettings": true
        }"#;
        let parsed: RemoteGameMeta = serde_json::from_slice(legacy_meta).unwrap();
        assert_eq!(parsed.app_id, 2406770);
        assert!(parsed.has_goldberg_settings);
        assert_eq!(parsed.goldberg_hash, "");

        let legacy_ledger = r#"{"profileLastHash":"p1","profileLastSyncedAt":10,"games":{"2406770":{"lastSyncedHash":"abc","lastSyncedAt":10,"remoteUpdatedAt":10,"lastSnapshotId":"s1"}}}"#;
        let ledger: SyncStateLedger = serde_json::from_str(legacy_ledger).unwrap();
        assert_eq!(ledger.games.get(&2406770).unwrap().last_synced_goldberg_hash, "");
    }

    #[test]
    fn test_oauth_config_does_not_leak_secret_across_client_ids() {
        let base = std::env::temp_dir().join(format!("ds_oauth_cfg_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        save_oauth_client_config(&base, "client-a", Some("secret-a")).unwrap();
        let cfg_a = load_oauth_client_config(&base);
        assert_eq!(cfg_a.client_id, "client-a");
        assert_eq!(cfg_a.client_secret, "secret-a");

        save_oauth_client_config(&base, "client-a", None).unwrap();
        assert_eq!(load_oauth_client_config(&base).client_secret, "secret-a");

        save_oauth_client_config(&base, "client-b", None).unwrap();
        let cfg_b = load_oauth_client_config(&base);
        assert_eq!(cfg_b.client_id, "client-b");
        assert_eq!(cfg_b.client_secret, "");

        let _ = fs::remove_dir_all(&base);
    }
}
