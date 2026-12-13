use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use crate::{
    clean_path_str, collect_library_roots, discover_steam_root, discover_steam_roots,
    game_bypasses, game_runtime, is_ignored_steam_app_id, lua_app_ids, manifest_app_ids,
    storage::{load_all_storage_sync, save_all_storage_sync},
};

const SCHEMA_VERSION: u32 = 1;
const MIN_SNAPSHOTS: usize = 3;
const MAX_SNAPSHOTS: usize = 5;
const DEFAULT_MAX_SNAPSHOTS: usize = 5;
const MAX_SINGLE_SAVE_FILE_BYTES: u64 = 256 * 1024 * 1024;
pub(crate) const MAX_CONFIG_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 25_000;
const SKIP_DIR_NAMES: &[&str] = &["cache", "shadercache", "crashes", "crashdumps", "logs", ".deadstream_backup"];

struct TempCleanupGuard {
    path: PathBuf,
    is_dir: bool,
    armed: bool,
}

impl TempCleanupGuard {
    fn dir(path: PathBuf) -> Self {
        Self { path, is_dir: true, armed: true }
    }

    fn file(path: PathBuf) -> Self {
        Self { path, is_dir: false, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempCleanupGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if self.is_dir {
            let _ = fs::remove_dir_all(&self.path);
        } else {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn read_zip_entry_bounded<R: Read>(entry: &mut R, max_bytes: u64, label: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    entry
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading {label}: {e}"))?;
    if buf.len() as u64 > max_bytes {
        return Err(format!("{label} exceeds maximum allowed size ({max_bytes} bytes)."));
    }
    Ok(buf)
}

fn copy_zip_entry_bounded<R: Read, W: Write>(
    entry: &mut R,
    out: &mut W,
    max_bytes: u64,
    label: &str,
) -> Result<u64, String> {
    let copied = io::copy(&mut entry.take(max_bytes.saturating_add(1)), out)
        .map_err(|e| format!("Failed extracting {label}: {e}"))?;
    if copied > max_bytes {
        return Err(format!("{label} exceeds maximum allowed size ({max_bytes} bytes)."));
    }
    Ok(copied)
}

pub(crate) static BACKUP_SYNC_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub device_id: String,
    pub device_name: String,
}

fn default_true() -> bool {
    true
}

fn default_max_snapshots() -> usize {
    DEFAULT_MAX_SNAPSHOTS
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSettings {
    #[serde(default = "default_max_snapshots")]
    pub max_snapshots: usize,
    #[serde(default = "default_true")]
    pub auto_sync_saves: bool,
    #[serde(default = "default_true")]
    pub auto_sync_profile: bool,
    #[serde(default = "default_true")]
    pub sync_library: bool,
    #[serde(default = "default_true")]
    pub sync_steam_lua: bool,
    #[serde(default = "default_true")]
    pub sync_app_settings: bool,
    #[serde(default = "default_true")]
    pub sync_goldberg_global: bool,
    #[serde(default = "default_true")]
    pub sync_game_saves: bool,
    #[serde(default = "default_true")]
    pub sync_goldberg_game_settings: bool,
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self {
            max_snapshots: DEFAULT_MAX_SNAPSHOTS,
            auto_sync_saves: true,
            auto_sync_profile: true,
            sync_library: true,
            sync_steam_lua: true,
            sync_app_settings: true,
            sync_goldberg_global: true,
            sync_game_saves: true,
            sync_goldberg_game_settings: true,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSyncPolicy {
    #[serde(default = "default_true")]
    pub sync_game: bool,
    #[serde(default = "default_true")]
    pub sync_saves: bool,
    #[serde(default = "default_true")]
    pub sync_goldberg_settings: bool,
    #[serde(default = "default_true")]
    pub pre_launch_check: bool,
    #[serde(default = "default_true")]
    pub post_exit_upload: bool,
    #[serde(default)]
    pub auto_restore_on_install: bool,
}

impl Default for GameSyncPolicy {
    fn default() -> Self {
        Self {
            sync_game: true,
            sync_saves: true,
            sync_goldberg_settings: true,
            pre_launch_check: true,
            post_exit_upload: true,
            auto_restore_on_install: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRootInfo {
    pub token: String,
    pub source_kind: String,
    pub path: String,
    pub exists: bool,
    pub file_count: usize,
    pub total_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSnapshotEntry {
    pub snapshot_id: String,
    pub created_at: u64,
    pub reason: String,
    pub device_id: String,
    pub device_name: String,
    pub files_hash: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub file_name: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotIndex {
    pub(crate) snapshots: Vec<GameSnapshotEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSaveInfo {
    pub app_id: u32,
    pub title: String,
    pub created_at: u64,
    pub file_count: usize,
    pub total_bytes: u64,
    pub reason: String,
    pub unresolved_tokens: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSaveStatus {
    pub app_id: u32,
    pub custom_save_path: String,
    pub detected_roots: Vec<SaveRootInfo>,
    pub current_files_hash: String,
    pub total_files: usize,
    pub total_bytes: u64,
    pub snapshots: Vec<GameSnapshotEntry>,
    pub pending_save: Option<PendingSaveInfo>,
    pub sync_settings: SyncSettings,
    pub game_policy: GameSyncPolicy,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupGameMeta {
    pub app_id: u32,
    pub title: String,
    pub files_hash: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub has_save_snapshot: bool,
    pub has_goldberg_settings: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncMeta {
    pub schema_version: u32,
    pub created_at: u64,
    pub device_id: String,
    pub device_name: String,
    pub profile_hash: String,
    pub profile_count: usize,
    pub library_game_count: usize,
    pub games: Vec<BackupGameMeta>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspection {
    pub zip_path: String,
    pub schema_version: u32,
    pub created_at: u64,
    pub device_name: String,
    pub profile_names: Vec<String>,
    pub library_game_count: usize,
    pub save_game_count: usize,
    pub goldberg_config_count: usize,
    pub total_zip_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBackupResult {
    pub zip_path: String,
    pub game_count: usize,
    pub save_snapshot_count: usize,
    pub total_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreBackupResult {
    pub restored_storage_keys: usize,
    pub restored_save_games: usize,
    pub staged_pending_games: usize,
    pub relink_required_games: usize,
    pub pre_restore_backup_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPendingResult {
    pub applied_files: usize,
    pub remaining_pending: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotRootRecord {
    token: String,
    source_kind: String,
    original_path: String,
    file_count: usize,
    total_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotManifest {
    app_id: u32,
    title: String,
    created_at: u64,
    device_id: String,
    device_name: String,
    files_hash: String,
    roots: Vec<SnapshotRootRecord>,
}

pub(crate) fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn now_unix_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

pub(crate) fn sync_root_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data directory: {e}"))?;
    fs::create_dir_all(&base).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    Ok(base)
}

pub(crate) fn sync_backups_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = sync_root_dir(app)?.join("sync_backups");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create sync backups dir: {e}"))?;
    Ok(dir)
}

pub(crate) fn pending_saves_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = sync_root_dir(app)?.join("pending_saves");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create pending saves dir: {e}"))?;
    Ok(dir)
}

pub(crate) fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
    }
    let tmp_name = format!(
        "{}.tmp.{}.{}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        std::process::id(),
        now_unix_millis()
    );
    let tmp_path = path.with_file_name(tmp_name);
    {
        let mut f = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file '{}': {e}", tmp_path.display()))?;
        f.write_all(bytes)
            .map_err(|e| format!("Failed to write temp file '{}': {e}", tmp_path.display()))?;
        let _ = f.sync_all();
    }
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to finalize '{}': {e}", path.display()));
    }
    Ok(())
}

pub(crate) fn get_or_create_device_identity(root_dir: &Path) -> DeviceIdentity {
    let path = root_dir.join("sync_device.json");
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<DeviceIdentity>(&raw) {
            if !parsed.device_id.trim().is_empty() {
                return parsed;
            }
        }
    }
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Windows-PC".to_string());
    let mut hasher = Sha256::new();
    hasher.update(host.as_bytes());
    hasher.update(std::process::id().to_le_bytes());
    hasher.update(now_unix_millis().to_le_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let identity = DeviceIdentity {
        device_id: digest[..16].to_string(),
        device_name: host,
    };
    if let Ok(json) = serde_json::to_vec_pretty(&identity) {
        let _ = atomic_write_bytes(&path, &json);
    }
    identity
}

pub(crate) fn load_sync_settings_from_root(root_dir: &Path) -> SyncSettings {
    let path = root_dir.join("sync_settings.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<SyncSettings>(&s).ok())
        .map(|mut s| {
            s.max_snapshots = s.max_snapshots.clamp(MIN_SNAPSHOTS, MAX_SNAPSHOTS);
            s
        })
        .unwrap_or_default()
}

pub(crate) fn save_sync_settings_to_root(root_dir: &Path, mut settings: SyncSettings) -> Result<SyncSettings, String> {
    settings.max_snapshots = settings.max_snapshots.clamp(MIN_SNAPSHOTS, MAX_SNAPSHOTS);
    let path = root_dir.join("sync_settings.json");
    let json = serde_json::to_vec_pretty(&settings)
        .map_err(|e| format!("Failed to serialize sync settings: {e}"))?;
    atomic_write_bytes(&path, &json)?;
    Ok(settings)
}

pub(crate) fn load_all_game_policies(root_dir: &Path) -> BTreeMap<u32, GameSyncPolicy> {
    let path = root_dir.join("sync_game_policies.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<BTreeMap<u32, GameSyncPolicy>>(&s).ok())
        .unwrap_or_default()
}

pub(crate) fn get_game_policy_for_app(root_dir: &Path, app_id: u32) -> GameSyncPolicy {
    load_all_game_policies(root_dir)
        .get(&app_id)
        .cloned()
        .unwrap_or_default()
}

pub(crate) fn save_game_policy_for_app(
    root_dir: &Path,
    app_id: u32,
    policy: GameSyncPolicy,
) -> Result<GameSyncPolicy, String> {
    let mut map = load_all_game_policies(root_dir);
    map.insert(app_id, policy.clone());
    let path = root_dir.join("sync_game_policies.json");
    let json = serde_json::to_vec_pretty(&map)
        .map_err(|e| format!("Failed to serialize game sync policies: {e}"))?;
    atomic_write_bytes(&path, &json)?;
    Ok(policy)
}

pub(crate) fn merge_game_policies_from_bytes(root_dir: &Path, bytes: &[u8]) {
    let Ok(incoming) = serde_json::from_slice::<BTreeMap<u32, GameSyncPolicy>>(bytes) else {
        return;
    };
    let mut map = load_all_game_policies(root_dir);
    for (id, policy) in incoming {
        map.insert(id, policy);
    }
    if let Ok(json) = serde_json::to_vec_pretty(&map) {
        let _ = atomic_write_bytes(&root_dir.join("sync_game_policies.json"), &json);
    }
}

fn normalize_rel_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

pub(crate) fn is_safe_archive_rel_path(raw: &str) -> Option<PathBuf> {
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.contains(':') {
        return None;
    }
    let mut out = PathBuf::new();
    for part in Path::new(trimmed).components() {
        match part {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

fn should_skip_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    SKIP_DIR_NAMES.iter().any(|skip| *skip == lower)
}

fn collect_files_recursive(
    base: &Path,
    current: &Path,
    max_file_bytes: u64,
    out: &mut Vec<(String, PathBuf, u64)>,
) -> Result<(), String> {
    let entries = fs::read_dir(current)
        .map_err(|e| format!("Failed to inspect '{}': {e}", current.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if meta.is_dir() {
            if should_skip_dir(&name) {
                continue;
            }
            collect_files_recursive(base, &path, max_file_bytes, out)?;
        } else if meta.is_file() {
            let len = meta.len();
            if len > max_file_bytes {
                continue;
            }
            if let Ok(rel) = path.strip_prefix(base) {
                out.push((normalize_rel_path(rel), path, len));
            }
        }
    }
    Ok(())
}

fn hash_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path)
        .map_err(|e| format!("Failed to open '{}': {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 16 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("Failed reading '{}': {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn hash_file_tree<'a, I>(entries: I) -> Result<String, String>
where
    I: IntoIterator<Item = (&'a str, &'a Path, u64)>,
{
    let mut hasher = Sha256::new();
    let mut count = 0usize;
    for (rel, full_path, len) in entries {
        let fhash = hash_file_sha256(full_path)?;
        hasher.update(rel.as_bytes());
        hasher.update(b":");
        hasher.update(len.to_le_bytes());
        hasher.update(b":");
        hasher.update(fhash.as_bytes());
        hasher.update(b"\n");
        count += 1;
    }
    Ok(if count == 0 {
        String::new()
    } else {
        format!("{:x}", hasher.finalize())
    })
}

pub(crate) fn compute_goldberg_settings_hash(files: &[(String, PathBuf, u64)]) -> Result<String, String> {
    let mut sorted: Vec<(&str, &Path, u64)> = files
        .iter()
        .map(|(rel, p, len)| (rel.as_str(), p.as_path(), *len))
        .collect();
    sorted.sort_by(|a, b| a.0.cmp(b.0));
    hash_file_tree(sorted)
}

fn steam_root_from_storage(storage: &HashMap<String, String>) -> Option<PathBuf> {
    storage
        .get("deadstream:custom-steam-folder")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(discover_steam_root)
}

pub(crate) fn resolve_game_dir_from_storage(
    app_id: u32,
    storage: &HashMap<String, String>,
) -> Option<PathBuf> {
    if let Some(raw_direct) = storage.get("deadstream:direct-games") {
        if let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(raw_direct) {
            for item in items {
                let item_id = item.get("appId").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                if item_id == app_id {
                    for field in ["installPath", "executablePath"] {
                        if let Some(p_str) = item.get(field).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                            let p = PathBuf::from(p_str);
                            if p.is_dir() {
                                return Some(p);
                            }
                            if p.is_file() {
                                if let Some(parent) = p.parent() {
                                    return Some(parent.to_path_buf());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let steam_str = steam_root_from_storage(storage).map(|p| clean_path_str(&p));
    game_runtime::installed_game_directory(app_id, steam_str).ok()
}

fn known_windows_roots() -> Vec<(&'static str, PathBuf)> {
    let mut roots = Vec::new();
    if let Ok(v) = std::env::var("APPDATA") {
        if !v.trim().is_empty() {
            roots.push(("@APPDATA@", PathBuf::from(v)));
        }
    }
    if let Ok(v) = std::env::var("LOCALAPPDATA") {
        if !v.trim().is_empty() {
            roots.push(("@LOCALAPPDATA@", PathBuf::from(v)));
        }
    }
    if let Ok(v) = std::env::var("USERPROFILE") {
        if !v.trim().is_empty() {
            let base = PathBuf::from(v);
            roots.push(("@DOCUMENTS@", base.join("Documents")));
            roots.push(("@SAVEDGAMES@", base.join("Saved Games")));
        }
    }
    if let Ok(v) = std::env::var("PUBLIC") {
        if !v.trim().is_empty() {
            roots.push(("@PUBLIC_DOCS@", PathBuf::from(v).join("Documents")));
        }
    }
    roots
}

fn path_lowercase_norm(path: &Path) -> String {
    clean_path_str(path)
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn strip_path_prefix_ci(full: &Path, prefix: &Path) -> Option<String> {
    let full_norm = clean_path_str(full).replace('/', "\\");
    let prefix_norm = clean_path_str(prefix).replace('/', "\\");
    let full_parts: Vec<&str> = full_norm.split('\\').filter(|s| !s.is_empty()).collect();
    let prefix_parts: Vec<&str> = prefix_norm.split('\\').filter(|s| !s.is_empty()).collect();
    if prefix_parts.is_empty() || full_parts.len() < prefix_parts.len() {
        return None;
    }
    for (a, b) in full_parts.iter().zip(prefix_parts.iter()) {
        if !a.eq_ignore_ascii_case(b) {
            return None;
        }
    }
    Some(full_parts[prefix_parts.len()..].join("/"))
}

fn tokenize_custom_path(custom: &Path, game_dir: Option<&Path>) -> String {
    if let Some(gdir) = game_dir {
        if let Some(rest) = strip_path_prefix_ci(custom, gdir) {
            return if rest.is_empty() {
                "@GAMEROOT@".to_string()
            } else {
                format!("@GAMEROOT@/{rest}")
            };
        }
    }

    for (token, root_path) in known_windows_roots() {
        if let Some(rest) = strip_path_prefix_ci(custom, &root_path) {
            return if rest.is_empty() {
                token.to_string()
            } else {
                format!("{token}/{rest}")
            };
        }
    }

    "@CUSTOM@".to_string()
}

fn collect_userdata_accounts(userdata: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(userdata) else {
        return Vec::new();
    };
    let mut accounts: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|s| s != "0" && s.chars().all(|c| c.is_ascii_digit()))
                .unwrap_or(false)
        })
        .collect();
    accounts.sort();
    accounts
}

fn find_steam_userdata_remote_dirs(
    app_id: u32,
    steam_root: Option<&Path>,
) -> Vec<(String, PathBuf)> {
    let Some(root) = steam_root else {
        return Vec::new();
    };
    let userdata = root.join("userdata");
    let account_dirs = collect_userdata_accounts(&userdata);
    let active_acct = crate::active_steam_account_id(root).map(|id| id.to_string());
    let mut matching_dirs: Vec<PathBuf> = account_dirs
        .into_iter()
        .filter(|acct| acct.join(app_id.to_string()).join("remote").is_dir())
        .collect();

    if matching_dirs.len() > 1 {
        if let Some(ref active) = active_acct {
            matching_dirs.sort_by_key(|p| {
                let is_active = p.file_name().and_then(|n| n.to_str()) == Some(active.as_str());
                !is_active
            });
        }
    }

    let single_or_primary = matching_dirs.len() <= 1;
    let mut found = Vec::new();
    for acct_dir in matching_dirs {
        let remote = acct_dir.join(app_id.to_string()).join("remote");
        let acct_id = acct_dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("default");
        let is_active = active_acct.as_deref() == Some(acct_id);
        let token = if single_or_primary || is_active {
            format!("@STEAM_USERDATA@/{app_id}/remote")
        } else {
            format!("@STEAM_USERDATA@/{acct_id}/{app_id}/remote")
        };
        found.push((token, remote));
    }
    found
}

fn resolve_custom_save_path(
    app_id: u32,
    raw_value: &str,
    storage: &HashMap<String, String>,
) -> PathBuf {
    let trimmed = raw_value.trim();
    if trimmed.starts_with('@') {
        if let Some(resolved) = resolve_token_root_or_path(trimmed, app_id, storage, None) {
            return resolved;
        }
    }
    PathBuf::from(trimmed)
}

pub(crate) fn resolve_save_roots(
    app_id: u32,
    storage: &HashMap<String, String>,
) -> Vec<(String, &'static str, PathBuf)> {
    let mut roots: Vec<(String, &'static str, PathBuf)> = Vec::new();
    let mut seen_paths: BTreeSet<String> = BTreeSet::new();
    let game_dir = resolve_game_dir_from_storage(app_id, storage);
    let steam_root = steam_root_from_storage(storage);

    let custom_key = format!("deadstream:save-path:{app_id}");
    if let Some(custom_str) = storage.get(&custom_key).map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if custom_str.starts_with('@') {
            if let Some(resolved) = resolve_token_root_or_path(custom_str, app_id, storage, None) {
                let key = path_lowercase_norm(&resolved);
                if seen_paths.insert(key) {
                    roots.push((custom_str.replace('\\', "/"), "custom", resolved));
                }
            }
        } else {
            let custom_path = PathBuf::from(custom_str);
            let token = tokenize_custom_path(&custom_path, game_dir.as_deref());
            let key = path_lowercase_norm(&custom_path);
            if seen_paths.insert(key) {
                roots.push((token, "custom", custom_path));
            }
        }
    }

    let goldberg_game_dir = game_bypasses::get_goldberg_saves_dir().join(app_id.to_string());
    if goldberg_game_dir.is_dir() && seen_paths.insert(path_lowercase_norm(&goldberg_game_dir)) {
        roots.push((
            format!("@GOLDBERG@/{app_id}"),
            "goldberg",
            goldberg_game_dir,
        ));
    }

    if let Ok(public_dir) = std::env::var("PUBLIC") {
        let onlinefix_pub = PathBuf::from(public_dir)
            .join("Documents")
            .join("OnlineFix")
            .join(app_id.to_string());
        if onlinefix_pub.is_dir() && seen_paths.insert(path_lowercase_norm(&onlinefix_pub)) {
            roots.push((
                format!("@ONLINEFIX_PUBLIC@/{app_id}"),
                "onlinefix",
                onlinefix_pub,
            ));
        }
    }

    if let Ok(appdata_dir) = std::env::var("APPDATA") {
        let gse_dir = PathBuf::from(&appdata_dir)
            .join("GSE Saves")
            .join(app_id.to_string());
        if gse_dir.is_dir() && seen_paths.insert(path_lowercase_norm(&gse_dir)) {
            roots.push((format!("@GSE@/{app_id}"), "gse", gse_dir));
        }

        let onlinefix_app = PathBuf::from(appdata_dir)
            .join("OnlineFix")
            .join(app_id.to_string());
        if onlinefix_app.is_dir() && seen_paths.insert(path_lowercase_norm(&onlinefix_app)) {
            roots.push((
                format!("@ONLINEFIX_APPDATA@/{app_id}"),
                "onlinefix",
                onlinefix_app,
            ));
        }
    }

    for (token, remote_dir) in find_steam_userdata_remote_dirs(app_id, steam_root.as_deref()) {
        if seen_paths.insert(path_lowercase_norm(&remote_dir)) {
            roots.push((token, "steam_userdata", remote_dir));
        }
    }

    roots
}

pub(crate) fn scan_save_roots(
    roots: &[(String, &'static str, PathBuf)],
) -> Result<(Vec<SaveRootInfo>, Vec<(String, String, PathBuf, u64)>, String), String> {
    let mut infos = Vec::new();
    let mut collected: Vec<(String, String, PathBuf, u64)> = Vec::new();

    for (token, source_kind, root_path) in roots {
        if !root_path.is_dir() {
            infos.push(SaveRootInfo {
                token: token.clone(),
                source_kind: (*source_kind).to_string(),
                path: clean_path_str(root_path),
                exists: false,
                file_count: 0,
                total_bytes: 0,
            });
            continue;
        }
        let mut files = Vec::new();
        collect_files_recursive(root_path, root_path, MAX_SINGLE_SAVE_FILE_BYTES, &mut files)?;
        files.sort_by(|a, b| a.0.cmp(&b.0));

        let mut root_bytes = 0u64;
        for (rel, full_path, len) in &files {
            root_bytes = root_bytes.saturating_add(*len);
            let archive_entry = format!("{}/{}", token.trim_end_matches('/'), rel);
            collected.push((archive_entry, rel.clone(), full_path.clone(), *len));
        }
        infos.push(SaveRootInfo {
            token: token.clone(),
            source_kind: (*source_kind).to_string(),
            path: clean_path_str(root_path),
            exists: true,
            file_count: files.len(),
            total_bytes: root_bytes,
        });
    }

    collected.sort_by(|a, b| a.0.cmp(&b.0));
    let files_hash = hash_file_tree(
        collected
            .iter()
            .map(|(archive_entry, _, full_path, len)| (archive_entry.as_str(), full_path.as_path(), *len)),
    )?;
    Ok((infos, collected, files_hash))
}

fn resolve_token_root_or_path(
    entry_path: &str,
    app_id: u32,
    storage: &HashMap<String, String>,
    manifest: Option<&SnapshotManifest>,
) -> Option<PathBuf> {
    let normalized = entry_path.replace('\\', "/");
    let (token_head, tail) = if let Some(pos) = normalized.find('/') {
        (&normalized[..pos], Some(&normalized[pos + 1..]))
    } else {
        (normalized.as_str(), None)
    };

    let safe_tail = match tail {
        Some(t) if !t.trim_start_matches('/').is_empty() => is_safe_archive_rel_path(t)?,
        _ => PathBuf::new(),
    };

    match token_head {
        "@GOLDBERG@" => Some(game_bypasses::get_goldberg_saves_dir().join(safe_tail)),
        "@GSE@" => {
            let appdata = std::env::var("APPDATA").ok()?;
            Some(PathBuf::from(appdata).join("GSE Saves").join(safe_tail))
        }
        "@ONLINEFIX_PUBLIC@" => {
            let pub_dir = std::env::var("PUBLIC").ok()?;
            Some(PathBuf::from(pub_dir).join("Documents").join("OnlineFix").join(safe_tail))
        }
        "@ONLINEFIX_APPDATA@" => {
            let appdata = std::env::var("APPDATA").ok()?;
            Some(PathBuf::from(appdata).join("OnlineFix").join(safe_tail))
        }
        "@APPDATA@" => Some(PathBuf::from(std::env::var("APPDATA").ok()?).join(safe_tail)),
        "@LOCALAPPDATA@" => Some(PathBuf::from(std::env::var("LOCALAPPDATA").ok()?).join(safe_tail)),
        "@DOCUMENTS@" => Some(PathBuf::from(std::env::var("USERPROFILE").ok()?).join("Documents").join(safe_tail)),
        "@SAVEDGAMES@" => Some(PathBuf::from(std::env::var("USERPROFILE").ok()?).join("Saved Games").join(safe_tail)),
        "@PUBLIC_DOCS@" => Some(PathBuf::from(std::env::var("PUBLIC").ok()?).join("Documents").join(safe_tail)),
        "@GAMEROOT@" => {
            let gdir = resolve_game_dir_from_storage(app_id, storage)?;
            if !gdir.is_dir() {
                return None;
            }
            Some(gdir.join(safe_tail))
        }
        "@STEAM_USERDATA@" => {
            let steam_root = steam_root_from_storage(storage)?;
            let userdata = steam_root.join("userdata");
            let accounts = if userdata.is_dir() {
                collect_userdata_accounts(&userdata)
            } else {
                Vec::new()
            };
            let active_acct_id = crate::active_steam_account_id(&steam_root);
            let active_acct_dir = active_acct_id.map(|id| userdata.join(id.to_string()));
            if !userdata.is_dir() && active_acct_dir.is_none() {
                return None;
            }
            let tail_str = safe_tail.to_string_lossy().replace('\\', "/");
            let mut segs = tail_str.splitn(2, '/');
            let first_seg = segs.next().unwrap_or("");
            let rest_after_first = segs.next().unwrap_or("");

            let pick_account_dir = || {
                accounts
                    .iter()
                    .find(|a| a.join(app_id.to_string()).is_dir())
                    .cloned()
                    .or_else(|| active_acct_dir.as_ref().filter(|p| p.is_dir()).cloned())
                    .or_else(|| accounts.first().cloned())
                    .or_else(|| active_acct_dir.clone())
            };

            if first_seg == app_id.to_string() {
                let acct = pick_account_dir()?;
                Some(acct.join(safe_tail))
            } else if !first_seg.is_empty() && first_seg.chars().all(|c| c.is_ascii_digit()) {
                let direct_acct = userdata.join(first_seg);
                if direct_acct.is_dir() {
                    Some(userdata.join(safe_tail))
                } else {
                    let acct = pick_account_dir()?;
                    let mapped_tail = is_safe_archive_rel_path(rest_after_first).unwrap_or_default();
                    Some(acct.join(mapped_tail))
                }
            } else {
                Some(userdata.join(safe_tail))
            }
        }
        "@CUSTOM@" => {
            let custom_key = format!("deadstream:save-path:{app_id}");
            if let Some(p) = storage.get(&custom_key).map(|s| s.trim()).filter(|s| !s.is_empty()) {
                if p.starts_with('@') {
                    if let Some(resolved_base) = resolve_token_root_or_path(p, app_id, storage, manifest) {
                        return Some(resolved_base.join(safe_tail));
                    }
                } else {
                    return Some(PathBuf::from(p).join(safe_tail));
                }
            }
            if let Some(m) = manifest {
                if let Some(rec) = m.roots.iter().find(|r| r.token == "@CUSTOM@") {
                    let p = PathBuf::from(&rec.original_path);
                    let has_existing_ancestor = p.exists() || p.ancestors().skip(1).any(|a| a.exists());
                    if has_existing_ancestor {
                        return Some(p.join(safe_tail));
                    }
                }
            }
            None
        }
        _ => None,
    }
}

fn resolve_token_target(
    entry_path: &str,
    app_id: u32,
    storage: &HashMap<String, String>,
    manifest: Option<&SnapshotManifest>,
) -> Option<PathBuf> {
    if !entry_path.contains('/') && !entry_path.contains('\\') {
        return None;
    }
    resolve_token_root_or_path(entry_path, app_id, storage, manifest)
}

pub(crate) fn game_snapshots_dir(app: &AppHandle, app_id: u32) -> Result<PathBuf, String> {
    let dir = sync_backups_dir(app)?
        .join(app_id.to_string())
        .join("snapshots");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create snapshots dir: {e}"))?;
    Ok(dir)
}

pub(crate) fn load_snapshot_index(snap_dir: &Path) -> SnapshotIndex {
    let path = snap_dir.join("snapshots.json");
    let mut index = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<SnapshotIndex>(&s).ok())
        .unwrap_or_default();
    index
        .snapshots
        .retain(|entry| snap_dir.join(&entry.file_name).is_file());
    index.snapshots.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    index
}

fn save_snapshot_index(snap_dir: &Path, index: &SnapshotIndex) -> Result<(), String> {
    let path = snap_dir.join("snapshots.json");
    let json = serde_json::to_vec_pretty(index)
        .map_err(|e| format!("Failed to serialize snapshot index: {e}"))?;
    atomic_write_bytes(&path, &json)
}

pub(crate) fn write_save_payload_zip(
    out_zip: &Path,
    app_id: u32,
    title: &str,
    device: &DeviceIdentity,
    infos: &[SaveRootInfo],
    files: &[(String, String, PathBuf, u64)],
    files_hash: &str,
) -> Result<(), String> {
    let tmp_zip = out_zip.with_file_name(format!(
        "{}.tmp.{}.{}",
        out_zip.file_name().and_then(|n| n.to_str()).unwrap_or("snap.zip"),
        std::process::id(),
        now_unix_millis()
    ));
    if let Some(parent) = tmp_zip.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create dir: {e}"))?;
    }

    {
        let file = File::create(&tmp_zip)
            .map_err(|e| format!("Failed to create snapshot zip: {e}"))?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let manifest = SnapshotManifest {
            app_id,
            title: title.to_string(),
            created_at: now_unix_secs(),
            device_id: device.device_id.clone(),
            device_name: device.device_name.clone(),
            files_hash: files_hash.to_string(),
            roots: infos
                .iter()
                .filter(|r| r.exists && r.file_count > 0)
                .map(|r| SnapshotRootRecord {
                    token: r.token.clone(),
                    source_kind: r.source_kind.clone(),
                    original_path: r.path.clone(),
                    file_count: r.file_count,
                    total_bytes: r.total_bytes,
                })
                .collect(),
        };
        let manifest_bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|e| format!("Failed to serialize snapshot manifest: {e}"))?;
        writer
            .start_file("snapshot-manifest.json", options)
            .map_err(|e| format!("Failed writing snapshot manifest: {e}"))?;
        writer
            .write_all(&manifest_bytes)
            .map_err(|e| format!("Failed writing snapshot manifest bytes: {e}"))?;

        for (archive_entry, _, src_path, _) in files {
            let mut src = File::open(src_path).map_err(|e| {
                format!(
                    "Failed opening '{}' while creating save snapshot (close the game if it is still locking save files): {e}",
                    src_path.display()
                )
            })?;
            writer
                .start_file(archive_entry, options)
                .map_err(|e| format!("Failed adding '{archive_entry}' to zip: {e}"))?;
            io::copy(&mut src, &mut writer)
                .map_err(|e| format!("Failed streaming '{}': {e}", src_path.display()))?;
        }
        writer
            .finish()
            .map_err(|e| format!("Failed finishing snapshot zip: {e}"))?;
    }

    if out_zip.exists() {
        let _ = fs::remove_file(out_zip);
    }
    if let Err(e) = fs::rename(&tmp_zip, out_zip) {
        let _ = fs::remove_file(&tmp_zip);
        return Err(format!("Failed storing snapshot zip: {e}"));
    }
    Ok(())
}

pub(crate) fn create_game_snapshot_internal(
    app: &AppHandle,
    app_id: u32,
    title: &str,
    reason: &str,
    force: bool,
    storage: &HashMap<String, String>,
) -> Result<Option<GameSnapshotEntry>, String> {
    let root_dir = sync_root_dir(app)?;
    let device = get_or_create_device_identity(&root_dir);
    let settings = load_sync_settings_from_root(&root_dir);
    let snap_dir = game_snapshots_dir(app, app_id)?;
    let mut index = load_snapshot_index(&snap_dir);

    let roots = resolve_save_roots(app_id, storage);
    let (infos, files, files_hash) = scan_save_roots(&roots)?;
    if files.is_empty() {
        return Ok(None);
    }

    if !force {
        if let Some(latest) = index.snapshots.first() {
            if latest.files_hash == files_hash && !files_hash.is_empty() {
                return Ok(Some(latest.clone()));
            }
        }
    }

    let created_at = now_unix_secs();
    let millis = now_unix_millis();
    let reason_slug: String = reason
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
        .collect();
    let snapshot_id = format!("{millis}_{reason_slug}");
    let file_name = format!("{snapshot_id}_{}.zip", device.device_id);
    let out_zip = snap_dir.join(&file_name);

    write_save_payload_zip(&out_zip, app_id, title, &device, &infos, &files, &files_hash)?;
    let total_bytes: u64 = files.iter().map(|f| f.3).sum();
    let entry = GameSnapshotEntry {
        snapshot_id,
        created_at,
        reason: reason.to_string(),
        device_id: device.device_id,
        device_name: device.device_name,
        files_hash,
        file_count: files.len(),
        total_bytes,
        file_name,
    };

    index.snapshots.insert(0, entry.clone());
    while index.snapshots.len() > settings.max_snapshots {
        if let Some(removed) = index.snapshots.pop() {
            let _ = fs::remove_file(snap_dir.join(&removed.file_name));
        }
    }
    save_snapshot_index(&snap_dir, &index)?;
    Ok(Some(entry))
}

fn read_snapshot_manifest_from_archive(archive: &mut ZipArchive<File>) -> Option<SnapshotManifest> {
    let mut entry = archive.by_name("snapshot-manifest.json").ok()?;
    let buf = read_zip_entry_bounded(&mut entry, MAX_CONFIG_FILE_BYTES, "snapshot-manifest.json").ok()?;
    serde_json::from_slice::<SnapshotManifest>(&buf).ok()
}

pub(crate) fn extract_save_payload_zip(
    zip_path: &Path,
    app_id: u32,
    fallback_title: &str,
    reason: &str,
    storage: &HashMap<String, String>,
    pending_dir: &Path,
) -> Result<(usize, Option<PendingSaveInfo>), String> {
    extract_save_payload_zip_filtered(zip_path, app_id, fallback_title, reason, storage, pending_dir, None)
}

pub(crate) fn extract_save_payload_zip_filtered(
    zip_path: &Path,
    app_id: u32,
    fallback_title: &str,
    reason: &str,
    storage: &HashMap<String, String>,
    pending_dir: &Path,
    only_tokens: Option<&BTreeSet<String>>,
) -> Result<(usize, Option<PendingSaveInfo>), String> {
    let file = File::open(zip_path)
        .map_err(|e| format!("Failed opening snapshot '{}': {e}", zip_path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Invalid save snapshot archive '{}': {e}", zip_path.display()))?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("Save snapshot contains too many entries.".to_string());
    }

    let manifest = read_snapshot_manifest_from_archive(&mut archive);
    let stage_dir = std::env::temp_dir().join(format!(
        "ds_save_extract_{}_{}_{}",
        app_id,
        std::process::id(),
        now_unix_millis()
    ));
    let _stage_guard = TempCleanupGuard::dir(stage_dir.clone());
    fs::create_dir_all(&stage_dir)
        .map_err(|e| format!("Failed creating save extract staging directory: {e}"))?;

    let mut staged_writes: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut unresolved_tokens: BTreeSet<String> = BTreeSet::new();
    let mut unresolved_bytes: u64 = 0;
    let mut unresolved_files: usize = 0;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed reading archive entry: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|e| format!("Invalid snapshot entry name: {e}"))?
            .replace('\\', "/");
        if name == "snapshot-manifest.json" {
            continue;
        }
        let head = name.split('/').next().unwrap_or("@CUSTOM@").to_string();
        if let Some(allowed) = only_tokens {
            if !allowed.contains(&head) {
                continue;
            }
        }

        if let Some(target) = resolve_token_target(&name, app_id, storage, manifest.as_ref()) {
            let staged_file = stage_dir.join(format!("item_{i}.bin"));
            let mut out = File::create(&staged_file)
                .map_err(|e| format!("Failed creating staged save file '{}': {e}", staged_file.display()))?;
            copy_zip_entry_bounded(
                &mut entry,
                &mut out,
                MAX_SINGLE_SAVE_FILE_BYTES,
                &target.display().to_string(),
            )?;
            staged_writes.push((staged_file, target));
        } else {
            unresolved_tokens.insert(head);
            unresolved_files += 1;
            unresolved_bytes = unresolved_bytes.saturating_add(entry.size());
        }
    }

    let mut applied = 0usize;
    for (idx, (staged_file, target)) in staged_writes.into_iter().enumerate() {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating save directory '{}': {e}", parent.display()))?;
        }
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        if fs::rename(&staged_file, &target).is_err() {
            let tmp_name = format!(
                "{}.tmp.{}.{idx}",
                target.file_name().and_then(|n| n.to_str()).unwrap_or("save"),
                std::process::id()
            );
            let tmp_target = target.with_file_name(tmp_name);
            let mut copy_guard = TempCleanupGuard::file(tmp_target.clone());
            fs::copy(&staged_file, &tmp_target)
                .map_err(|e| format!("Failed writing save file '{}': {e}", target.display()))?;
            if target.exists() {
                let _ = fs::remove_file(&target);
            }
            fs::rename(&tmp_target, &target)
                .map_err(|e| format!("Failed finalizing save file '{}': {e}", target.display()))?;
            copy_guard.disarm();
        }
        applied += 1;
    }

    let game_pending_dir = pending_dir.join(app_id.to_string());
    if !unresolved_tokens.is_empty() {
        fs::create_dir_all(&game_pending_dir)
            .map_err(|e| format!("Failed creating pending directory: {e}"))?;
        let pending_zip = game_pending_dir.join("latest.zip");
        if pending_zip != zip_path {
            fs::copy(zip_path, &pending_zip)
                .map_err(|e| format!("Failed staging pending saves: {e}"))?;
        }
        let title = manifest
            .as_ref()
            .map(|m| m.title.clone())
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| fallback_title.to_string());
        let pending_info = PendingSaveInfo {
            app_id,
            title,
            created_at: now_unix_secs(),
            file_count: unresolved_files,
            total_bytes: unresolved_bytes,
            reason: reason.to_string(),
            unresolved_tokens: unresolved_tokens.into_iter().collect(),
        };
        let meta_bytes = serde_json::to_vec_pretty(&pending_info)
            .map_err(|e| format!("Failed serializing pending metadata: {e}"))?;
        atomic_write_bytes(&game_pending_dir.join("pending.json"), &meta_bytes)?;
        Ok((applied, Some(pending_info)))
    } else {
        let _ = fs::remove_file(game_pending_dir.join("latest.zip"));
        let _ = fs::remove_file(game_pending_dir.join("pending.json"));
        let _ = fs::remove_dir(&game_pending_dir);
        Ok((applied, None))
    }
}

pub(crate) fn extract_goldberg_settings_bytes_to_targets(
    gb_bytes: &[u8],
    app_id: u32,
    pending_dir: &Path,
    storage: &HashMap<String, String>,
) -> Result<usize, String> {
    let mut cursor = io::Cursor::new(gb_bytes);
    let mut archive = ZipArchive::new(&mut cursor)
        .map_err(|e| format!("Invalid Goldberg settings archive: {e}"))?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("Goldberg settings archive exceeds entry limit.".to_string());
    }
    let game_dir = resolve_game_dir_from_storage(app_id, storage).filter(|p| p.is_dir());
    let appdata_base = game_bypasses::get_goldberg_saves_dir()
        .join(app_id.to_string())
        .join("settings");
    let pending_base = pending_dir.join(app_id.to_string()).join("goldberg-settings");
    let mut extracted = 0usize;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed reading Goldberg archive entry: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry
            .name()
            .map_err(|e| format!("Invalid Goldberg entry name: {e}"))?
            .replace('\\', "/");
        let dst = if let Some(rel) = raw_name.strip_prefix("appdata/") {
            let Some(safe_rel) = is_safe_archive_rel_path(rel) else {
                continue;
            };
            appdata_base.join(safe_rel)
        } else if let Some(rel) = raw_name.strip_prefix("game/") {
            let Some(safe_rel) = is_safe_archive_rel_path(rel) else {
                continue;
            };
            match &game_dir {
                Some(gd) => gd.join("steam_settings").join(safe_rel),
                None => pending_base.join("game").join(safe_rel),
            }
        } else {
            let Some(safe_rel) = is_safe_archive_rel_path(&raw_name) else {
                continue;
            };
            match &game_dir {
                Some(gd) => gd.join("steam_settings").join(safe_rel),
                None => pending_base.join(safe_rel),
            }
        };

        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating Goldberg directory '{}': {e}", parent.display()))?;
        }
        let bytes = read_zip_entry_bounded(&mut entry, MAX_CONFIG_FILE_BYTES, &dst.display().to_string())?;
        atomic_write_bytes(&dst, &bytes)?;
        extracted += 1;
    }
    Ok(extracted)
}

pub(crate) fn extract_goldberg_settings_if_installed(
    app_id: u32,
    pending_dir: &Path,
    storage: &HashMap<String, String>,
) {
    let game_pending_dir = pending_dir.join(app_id.to_string());
    let staged_dir = game_pending_dir.join("goldberg-settings");
    if !staged_dir.is_dir() {
        return;
    }
    let Some(game_dir) = resolve_game_dir_from_storage(app_id, storage).filter(|p| p.is_dir()) else {
        return;
    };
    let staged_game_dir = staged_dir.join("game");
    let source_root = if staged_game_dir.is_dir() {
        staged_game_dir
    } else {
        staged_dir.clone()
    };
    let target = game_dir.join("steam_settings");
    let mut files = Vec::new();
    if collect_files_recursive(&source_root, &source_root, MAX_CONFIG_FILE_BYTES, &mut files).is_ok() {
        for (rel, src, _) in files {
            let Some(safe_rel) = is_safe_archive_rel_path(&rel) else {
                continue;
            };
            let dst = target.join(safe_rel);
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::copy(src, dst);
        }
        let _ = fs::remove_dir_all(&staged_dir);
        let _ = fs::remove_dir(&game_pending_dir);
    }
}

pub(crate) fn apply_pending_steam_lua_if_available(
    app: &AppHandle,
    storage: &HashMap<String, String>,
) -> usize {
    let Some(steam_root) = steam_root_from_storage(storage) else {
        return 0;
    };
    let Ok(root_dir) = sync_root_dir(app) else {
        return 0;
    };
    let staged = root_dir.join("pending_steam_lua");
    if !staged.is_dir() {
        return 0;
    }
    let mut files = Vec::new();
    if collect_files_recursive(&staged, &staged, MAX_CONFIG_FILE_BYTES, &mut files).is_err() {
        return 0;
    }
    let target_base = steam_root.join("config");
    let mut moved = 0usize;
    for (rel, src, _) in files {
        let Some(safe_rel) = is_safe_archive_rel_path(&rel) else {
            continue;
        };
        let dst = target_base.join(safe_rel);
        if let Some(parent) = dst.parent() {
            if fs::create_dir_all(parent).is_err() {
                continue;
            }
        }
        if fs::copy(&src, &dst).is_ok() {
            let _ = fs::remove_file(&src);
            moved += 1;
        }
    }
    if moved > 0 {
        let _ = fs::remove_dir_all(&staged);
    }
    moved
}

fn load_pending_save_info(pending_dir: &Path, app_id: u32) -> Option<PendingSaveInfo> {
    let path = pending_dir.join(app_id.to_string()).join("pending.json");
    let zip_ok = pending_dir.join(app_id.to_string()).join("latest.zip").is_file();
    if !zip_ok {
        return None;
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<PendingSaveInfo>(&s).ok())
}

pub(crate) fn is_portable_storage_key(key: &str) -> bool {
    if !key.starts_with("deadstream:") {
        return false;
    }
    let transient_prefixes = [
        "deadstream:local-steam-library",
        "deadstream:steam-app-details",
        "deadstream:steam-artwork-links",
        "deadstream:artwork-image-paths",
        "deadstream:discord-rpc-game-icons",
        "deadstream:custom-steam-folder",
    ];
    !transient_prefixes.iter().any(|p| key.starts_with(p))
}

fn sanitize_direct_games_for_export(raw: &str) -> String {
    let Ok(mut items) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
        return raw.to_string();
    };
    for item in &mut items {
        if let Some(obj) = item.as_object_mut() {
            if let Some(ip) = obj.get("installPath").and_then(|v| v.as_str()).map(|s| s.to_string()) {
                if !ip.is_empty() {
                    obj.insert("previousInstallPath".to_string(), serde_json::Value::String(ip));
                }
            }
            if let Some(ep) = obj.get("executablePath").and_then(|v| v.as_str()).map(|s| s.to_string()) {
                if !ep.is_empty() {
                    obj.insert("previousExecutablePath".to_string(), serde_json::Value::String(ep));
                }
            }
        }
    }
    serde_json::to_string(&items).unwrap_or_else(|_| raw.to_string())
}

pub(crate) fn sanitize_direct_games_on_restore(raw: &str) -> (String, usize) {
    let Ok(mut items) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
        return (raw.to_string(), 0);
    };
    let mut needs_relink = 0usize;
    for item in &mut items {
        if let Some(obj) = item.as_object_mut() {
            let install_ok = obj
                .get("installPath")
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty() && Path::new(s).is_dir())
                .unwrap_or(false);
            let exe_ok = obj
                .get("executablePath")
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty() && Path::new(s).is_file())
                .unwrap_or(false);
            if !install_ok {
                obj.insert("installPath".to_string(), serde_json::Value::String(String::new()));
            }
            if !exe_ok {
                obj.insert("executablePath".to_string(), serde_json::Value::String(String::new()));
            }
            if !install_ok && !exe_ok {
                obj.insert("needsRelink".to_string(), serde_json::Value::Bool(true));
                obj.insert("status".to_string(), serde_json::Value::String("needs_relink".to_string()));
                obj.insert("hasExecutable".to_string(), serde_json::Value::Bool(false));
                needs_relink += 1;
            } else {
                obj.insert("needsRelink".to_string(), serde_json::Value::Bool(false));
            }
        }
    }
    let out = serde_json::to_string(&items).unwrap_or_else(|_| raw.to_string());
    (out, needs_relink)
}

fn all_steam_roots_from_storage(storage: &HashMap<String, String>) -> Vec<PathBuf> {
    let mut roots = discover_steam_roots();
    if let Some(custom_root) = steam_root_from_storage(storage) {
        if !roots.iter().any(|r| path_lowercase_norm(r) == path_lowercase_norm(&custom_root)) {
            roots.insert(0, custom_root);
        }
    }
    roots
}

fn parse_json_app_id(v: &serde_json::Value) -> Option<u32> {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        .filter(|&x| x > 0 && x <= u32::MAX as u64)
        .map(|x| x as u32)
}

pub(crate) fn collect_steam_lua_files(storage: &HashMap<String, String>) -> Vec<(String, PathBuf, u64)> {
    let mut hidden: BTreeSet<u32> = BTreeSet::new();
    if let Some(raw) = storage.get("deadstream:hidden-lua-apps") {
        if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            for val in arr {
                if let Some(id) = parse_json_app_id(&val) {
                    hidden.insert(id);
                }
            }
        }
    }

    let steam_roots = all_steam_roots_from_storage(storage);
    if steam_roots.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut seen_rel = BTreeSet::new();
    for steam_root in &steam_roots {
        for (folder_name, dir) in [
            ("lua", steam_root.join("config").join("lua")),
            ("stplug-in", steam_root.join("config").join("stplug-in")),
        ] {
            if !dir.is_dir() {
                continue;
            }
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                    continue;
                };
                if !ext.eq_ignore_ascii_case("lua") {
                    continue;
                }
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    let id_str: String = stem.chars().take_while(|c| c.is_ascii_digit()).collect();
                    if let Ok(app_id) = id_str.parse::<u32>() {
                        if is_ignored_steam_app_id(app_id) || hidden.contains(&app_id) {
                            continue;
                        }
                    }
                }
                if let Ok(meta) = fs::metadata(&path) {
                    if meta.len() <= MAX_CONFIG_FILE_BYTES {
                        let fname = entry.file_name().to_string_lossy().into_owned();
                        let rel = format!("{folder_name}/{fname}");
                        if seen_rel.insert(rel.clone()) {
                            out.push((rel, path, meta.len()));
                        }
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub(crate) fn extract_steam_lua_target_dir(app: &AppHandle, storage: &HashMap<String, String>) -> Result<PathBuf, String> {
    if let Some(steam_root) = steam_root_from_storage(storage) {
        return Ok(steam_root.join("config"));
    }
    let staged = sync_root_dir(app)?.join("pending_steam_lua");
    fs::create_dir_all(&staged).map_err(|e| format!("Failed creating lua staging dir: {e}"))?;
    Ok(staged)
}

fn is_library_storage_key(key: &str) -> bool {
    matches!(
        key,
        "deadstream:profiles-v1"
            | "deadstream:active-profile-v1"
            | "deadstream:library"
            | "deadstream:favorites"
            | "deadstream:hidden-lua-apps"
            | "deadstream:direct-games"
            | "deadstream:last-played"
            | "deadstream:show-installed-games"
    )
}

fn is_launch_or_lua_key(key: &str) -> bool {
    key.starts_with("deadstream:launch-options:")
}

fn is_key_allowed_by_settings(key: &str, settings: &SyncSettings) -> bool {
    if !is_portable_storage_key(key) {
        return false;
    }
    if is_library_storage_key(key) {
        return settings.sync_library;
    }
    if is_launch_or_lua_key(key) {
        return settings.sync_library && settings.sync_steam_lua;
    }
    settings.sync_app_settings
}

pub(crate) fn build_portable_storage_map(
    app: &AppHandle,
    storage: &HashMap<String, String>,
    settings: &SyncSettings,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (k, v) in storage {
        if !is_key_allowed_by_settings(k, settings) {
            continue;
        }
        let val = if k == "deadstream:direct-games" {
            sanitize_direct_games_for_export(v)
        } else if k.starts_with("deadstream:save-path:") {
            let Some(app_id) = k.strip_prefix("deadstream:save-path:").and_then(|s| s.parse::<u32>().ok()) else {
                continue;
            };
            let trimmed = v.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.starts_with('@') {
                trimmed.to_string()
            } else {
                let gdir = resolve_game_dir_from_storage(app_id, storage);
                let tok = tokenize_custom_path(Path::new(trimmed), gdir.as_deref());
                if tok == "@CUSTOM@" {
                    continue;
                }
                tok
            }
        } else {
            v.clone()
        };
        out.insert(k.clone(), val);
    }

    if settings.sync_library {
        let tracked = collect_all_tracked_app_ids(app, storage);
        if !tracked.is_empty() {
            let mut details_subset: BTreeMap<String, serde_json::Value> = BTreeMap::new();
            for (app_id, title) in &tracked {
                if !title.starts_with("App ") && !title.starts_with("Steam game ") && title != "Unknown Game" {
                    details_subset.insert(
                        app_id.to_string(),
                        serde_json::json!({
                            "appId": app_id,
                            "name": title,
                            "lookupSucceeded": true
                        }),
                    );
                }
            }
            if !details_subset.is_empty() {
                if let Ok(serialized) = serde_json::to_string(&details_subset) {
                    out.insert("deadstream:steam-app-details".to_string(), serialized);
                }
            }

            let mut merged_lib: BTreeSet<u32> = tracked.keys().copied().collect();
            if let Some(raw_lib) = out.get("deadstream:library") {
                if let Ok(arr) = serde_json::from_str::<Vec<u64>>(raw_lib) {
                    for id in arr {
                        if id > 0 {
                            merged_lib.insert(id as u32);
                        }
                    }
                }
            }
            let lib_vec: Vec<u32> = merged_lib.into_iter().collect();
            if let Ok(lib_json) = serde_json::to_string(&lib_vec) {
                out.insert("deadstream:library".to_string(), lib_json);
            }

            if let Some(raw_profiles) = out.get("deadstream:profiles-v1").cloned() {
                let active_id = out
                    .get("deadstream:active-profile-v1")
                    .map(String::as_str)
                    .unwrap_or("default");
                if let Ok(mut profiles) = serde_json::from_str::<Vec<serde_json::Value>>(&raw_profiles) {
                    let mut target_idx = profiles
                        .iter()
                        .position(|p| p.get("id").and_then(|v| v.as_str()) == Some(active_id));
                    if target_idx.is_none() && !profiles.is_empty() {
                        target_idx = Some(0);
                    }
                    if let Some(idx) = target_idx {
                        if let Some(obj) = profiles[idx].as_object_mut() {
                            let mut prof_ids: BTreeSet<u32> = lib_vec.iter().copied().collect();
                            if let Some(existing) = obj.get("libraryGameIds").and_then(|v| v.as_array()) {
                                for v in existing {
                                    if let Some(id) = v.as_u64().filter(|x| *x > 0) {
                                        prof_ids.insert(id as u32);
                                    }
                                }
                            }
                            obj.insert(
                                "libraryGameIds".to_string(),
                                serde_json::json!(prof_ids.into_iter().collect::<Vec<u32>>()),
                            );
                        }
                    }
                    if let Ok(updated) = serde_json::to_string(&profiles) {
                        out.insert("deadstream:profiles-v1".to_string(), updated);
                    }
                }
            }
        }
    }

    out
}

pub(crate) fn apply_portable_storage_on_restore(
    app: &AppHandle,
    portable_map: HashMap<String, String>,
) -> Result<(usize, usize, HashMap<String, String>), String> {
    let mut current_storage = load_all_storage_sync(app)?;
    let mut relink_required_games = 0usize;
    let mut restored_keys = 0usize;

    for (key, raw_val) in portable_map {
        if key == "deadstream:steam-app-details" {
            let mut merged: BTreeMap<String, serde_json::Value> = current_storage
                .get(&key)
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default();
            if let Ok(incoming) = serde_json::from_str::<BTreeMap<String, serde_json::Value>>(&raw_val) {
                for (id, entry) in incoming {
                    merged.entry(id).or_insert(entry);
                }
                if let Ok(serialized) = serde_json::to_string(&merged) {
                    current_storage.insert(key, serialized);
                    restored_keys += 1;
                }
            }
            continue;
        }

        if !is_portable_storage_key(&key) {
            continue;
        }
        let val = if key == "deadstream:direct-games" {
            let (sanitized, relinks) = sanitize_direct_games_on_restore(&raw_val);
            relink_required_games = relinks;
            sanitized
        } else if let Some(app_id) = key.strip_prefix("deadstream:save-path:").and_then(|s| s.parse::<u32>().ok()) {
            let trimmed = raw_val.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.starts_with('@') {
                if let Some(resolved) = resolve_token_root_or_path(trimmed, app_id, &current_storage, None) {
                    clean_path_str(&resolved)
                } else {
                    trimmed.to_string()
                }
            } else {
                raw_val
            }
        } else {
            raw_val
        };
        current_storage.insert(key, val);
        restored_keys += 1;
    }

    save_all_storage_sync(app, current_storage.clone())?;
    Ok((restored_keys, relink_required_games, current_storage))
}

pub(crate) fn parse_profiles_summary(storage: &HashMap<String, String>) -> (Vec<String>, usize) {
    let mut names = Vec::new();
    let mut all_ids: BTreeSet<u32> = BTreeSet::new();

    if let Some(raw) = storage.get("deadstream:profiles-v1") {
        if let Ok(profiles) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            for prof in profiles {
                if let Some(name) = prof.get("name").and_then(|v| v.as_str()) {
                    if !name.trim().is_empty() {
                        names.push(name.trim().to_string());
                    }
                }
                for key in ["libraryGameIds", "favoriteGameIds"] {
                    if let Some(arr) = prof.get(key).and_then(|v| v.as_array()) {
                        for id in arr {
                            if let Some(n) = id.as_u64().map(|x| x as u32).filter(|x| *x > 0) {
                                all_ids.insert(n);
                            }
                        }
                    }
                }
            }
        }
    }

    for key in ["deadstream:library", "deadstream:favorites"] {
        if let Some(raw) = storage.get(key) {
            if let Ok(arr) = serde_json::from_str::<Vec<u64>>(raw) {
                for id in arr {
                    if id > 0 {
                        all_ids.insert(id as u32);
                    }
                }
            }
        }
    }

    if let Some(raw) = storage.get("deadstream:direct-games") {
        if let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            for item in items {
                if let Some(id) = item.get("appId").and_then(|v| v.as_u64()).filter(|x| *x > 0) {
                    all_ids.insert(id as u32);
                }
            }
        }
    }

    (names, all_ids.len())
}

pub(crate) fn collect_all_tracked_app_ids(app: &AppHandle, storage: &HashMap<String, String>) -> BTreeMap<u32, String> {
    let mut games: BTreeMap<u32, String> = BTreeMap::new();

    let mut hidden: BTreeSet<u32> = BTreeSet::new();
    if let Some(raw) = storage.get("deadstream:hidden-lua-apps") {
        if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            for v in arr {
                if let Some(id) = parse_json_app_id(&v) {
                    hidden.insert(id);
                }
            }
        }
    }

    let mut cached_details: HashMap<u32, String> = HashMap::new();
    if let Some(raw) = storage.get("deadstream:steam-app-details") {
        if let Ok(map) = serde_json::from_str::<HashMap<String, serde_json::Value>>(raw) {
            for (k, v) in map {
                if let Ok(id) = k.parse::<u32>() {
                    if let Some(name) = v.get("name").and_then(|n| n.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                        cached_details.insert(id, name.to_string());
                    }
                }
            }
        }
    }

    let mut direct_ids: BTreeSet<u32> = BTreeSet::new();
    if let Some(raw) = storage.get("deadstream:direct-games") {
        if let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            for item in items {
                if let Some(app_id) = item.get("appId").and_then(parse_json_app_id) {
                    direct_ids.insert(app_id);
                    let title = item
                        .get("title")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .or_else(|| cached_details.get(&app_id).cloned())
                        .unwrap_or_else(|| "Unknown Game".to_string());
                    games.insert(app_id, title);
                }
            }
        }
    }

    let default_title = |id: u32, details: &HashMap<u32, String>| -> String {
        details
            .get(&id)
            .cloned()
            .unwrap_or_else(|| format!("App {id}"))
    };

    if let Some(raw) = storage.get("deadstream:profiles-v1") {
        if let Ok(profiles) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            for prof in profiles {
                for field in ["libraryGameIds", "favoriteGameIds"] {
                    if let Some(arr) = prof.get(field).and_then(|v| v.as_array()) {
                        for v in arr {
                            if let Some(app_id) = parse_json_app_id(v).filter(|id| !is_ignored_steam_app_id(*id)) {
                                if !hidden.contains(&app_id) || direct_ids.contains(&app_id) {
                                    games.entry(app_id).or_insert_with(|| default_title(app_id, &cached_details));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    for key in ["deadstream:library", "deadstream:favorites"] {
        if let Some(raw) = storage.get(key) {
            if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
                for v in arr {
                    if let Some(app_id) = parse_json_app_id(&v).filter(|id| !is_ignored_steam_app_id(*id)) {
                        if !hidden.contains(&app_id) || direct_ids.contains(&app_id) {
                            games.entry(app_id).or_insert_with(|| default_title(app_id, &cached_details));
                        }
                    }
                }
            }
        }
    }

    let show_installed = storage
        .get("deadstream:show-installed-games")
        .map(|s| s != "false")
        .unwrap_or(true);

    let steam_roots = all_steam_roots_from_storage(storage);
    for steam_root in &steam_roots {
        let (_, lua_ids, lua_titles) = lua_app_ids(steam_root);
        for app_id in lua_ids {
            if is_ignored_steam_app_id(app_id) || hidden.contains(&app_id) {
                continue;
            }
            let title = lua_titles
                .get(&app_id)
                .cloned()
                .or_else(|| cached_details.get(&app_id).cloned())
                .unwrap_or_else(|| format!("App {app_id}"));
            games.entry(app_id).or_insert(title);
        }
    }

    let all_lib_roots = collect_library_roots(&steam_roots);
    let (_, installed_ids, manifest_names) = manifest_app_ids(&all_lib_roots);
    if show_installed {
        for app_id in installed_ids {
            if is_ignored_steam_app_id(app_id) {
                continue;
            }
            let title = manifest_names
                .get(&app_id)
                .cloned()
                .or_else(|| cached_details.get(&app_id).cloned())
                .unwrap_or_else(|| format!("App {app_id}"));
            games.entry(app_id).or_insert(title);
        }
    }

    for (app_id, existing_title) in games.iter_mut() {
        if existing_title.starts_with("App ") {
            if let Some(name) = manifest_names.get(app_id).or_else(|| cached_details.get(app_id)) {
                *existing_title = name.clone();
            }
        }
    }

    for key in storage.keys() {
        if let Some(suffix) = key.strip_prefix("deadstream:save-path:") {
            if let Ok(id) = suffix.parse::<u32>() {
                if id > 0 {
                    games.entry(id).or_insert_with(|| default_title(id, &cached_details));
                }
            }
        }
    }

    let goldberg_root = game_bypasses::get_goldberg_saves_dir();
    if let Ok(entries) = fs::read_dir(goldberg_root) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                if let Some(name) = entry.file_name().to_str() {
                    if let Ok(id) = name.parse::<u32>() {
                        if id > 0 {
                            games.entry(id).or_insert_with(|| default_title(id, &cached_details));
                        }
                    }
                }
            }
        }
    }

    if let Ok(backups_dir) = sync_backups_dir(app) {
        if let Ok(entries) = fs::read_dir(backups_dir) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    if let Some(name) = entry.file_name().to_str() {
                        if let Ok(id) = name.parse::<u32>() {
                            if id > 0 {
                                games.entry(id).or_insert_with(|| default_title(id, &cached_details));
                            }
                        }
                    }
                }
            }
        }
    }

    games
}

pub(crate) fn collect_goldberg_game_settings_files(
    app_id: u32,
    storage: &HashMap<String, String>,
) -> Vec<(String, PathBuf, u64)> {
    let mut roots: Vec<(&'static str, PathBuf)> = Vec::new();
    let mut seen_dirs = BTreeSet::new();
    if let Some(game_dir) = resolve_game_dir_from_storage(app_id, storage) {
        let primary = game_dir.join("steam_settings");
        if primary.is_dir() && seen_dirs.insert(path_lowercase_norm(&primary)) {
            roots.push(("game", primary));
        }
        if let Ok(raw_marker) = fs::read_to_string(game_dir.join(game_bypasses::GOLDBERG_MARKER_JSON)) {
            if let Ok(marker) = serde_json::from_str::<serde_json::Value>(&raw_marker) {
                if let Some(deployed) = marker.get("deployedPaths").and_then(|v| v.as_array()) {
                    for entry in deployed.iter().filter_map(|v| v.as_str()) {
                        let Some(safe_rel) = is_safe_archive_rel_path(entry) else {
                            continue;
                        };
                        let dll_path = game_dir.join(safe_rel);
                        if let Some(parent) = dll_path.parent() {
                            let sub_settings = parent.join("steam_settings");
                            if sub_settings.is_dir() && seen_dirs.insert(path_lowercase_norm(&sub_settings)) {
                                roots.push(("game", sub_settings));
                            }
                        }
                    }
                }
            }
        }
    }
    let appdata_settings = game_bypasses::get_goldberg_saves_dir().join(app_id.to_string()).join("settings");
    if appdata_settings.is_dir() && seen_dirs.insert(path_lowercase_norm(&appdata_settings)) {
        roots.push(("appdata", appdata_settings));
    }

    let mut out = Vec::new();
    let mut seen_rel = BTreeSet::new();
    for (prefix, dir) in roots {
        let mut files = Vec::new();
        if collect_files_recursive(&dir, &dir, MAX_CONFIG_FILE_BYTES, &mut files).is_ok() {
            for (rel, full, len) in files {
                let archive_rel = format!("{prefix}/{rel}");
                if seen_rel.insert(archive_rel.clone()) {
                    out.push((archive_rel, full, len));
                }
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub fn export_full_backup_zip_sync(
    app: &AppHandle,
    destination_zip: &Path,
) -> Result<ExportBackupResult, String> {
    let _guard = BACKUP_SYNC_LOCK
        .lock()
        .map_err(|_| "Backup engine is busy.".to_string())?;

    let root_dir = sync_root_dir(app)?;
    let device = get_or_create_device_identity(&root_dir);
    let settings = load_sync_settings_from_root(&root_dir);
    let policies = load_all_game_policies(&root_dir);
    let storage = load_all_storage_sync(app)?;
    let portable = build_portable_storage_map(app, &storage, &settings);
    let portable_bytes = serde_json::to_vec_pretty(&portable)
        .map_err(|e| format!("Failed serializing portable settings: {e}"))?;
    let policies_bytes = serde_json::to_vec_pretty(&policies)
        .map_err(|e| format!("Failed serializing game policies: {e}"))?;

    let mut prof_hasher = Sha256::new();
    prof_hasher.update(&portable_bytes);
    let profile_hash = format!("{:x}", prof_hasher.finalize());
    let (profile_names, _) = parse_profiles_summary(&storage);

    let tracked_games = if settings.sync_library || settings.sync_game_saves || settings.sync_goldberg_game_settings {
        collect_all_tracked_app_ids(app, &storage)
    } else {
        BTreeMap::new()
    };
    let library_game_count = tracked_games.len();
    let lua_files = if settings.sync_library && settings.sync_steam_lua {
        collect_steam_lua_files(&storage)
    } else {
        Vec::new()
    };
    let tmp_zip = destination_zip.with_file_name(format!(
        "{}.tmp.{}.{}",
        destination_zip.file_name().and_then(|n| n.to_str()).unwrap_or("backup.zip"),
        std::process::id(),
        now_unix_millis()
    ));
    let mut tmp_zip_guard = TempCleanupGuard::file(tmp_zip.clone());
    if let Some(parent) = tmp_zip.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating destination folder: {e}"))?;
    }

    let mut game_metas = Vec::new();
    let mut save_snapshot_count = 0usize;

    {
        let out_file = File::create(&tmp_zip)
            .map_err(|e| format!("Failed creating backup file '{}': {e}", tmp_zip.display()))?;
        let mut writer = ZipWriter::new(out_file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        writer
            .start_file("profile/storage-portable.json", options)
            .map_err(|e| format!("Failed writing portable storage: {e}"))?;
        writer
            .write_all(&portable_bytes)
            .map_err(|e| format!("Failed writing portable storage bytes: {e}"))?;

        writer
            .start_file("profile/sync-policies.json", options)
            .map_err(|e| format!("Failed writing sync policies: {e}"))?;
        writer
            .write_all(&policies_bytes)
            .map_err(|e| format!("Failed writing sync policies bytes: {e}"))?;

        let global_gb_dir = game_bypasses::get_goldberg_saves_dir().join("settings");
        if settings.sync_goldberg_global && global_gb_dir.is_dir() {
            let mut gb_files = Vec::new();
            collect_files_recursive(&global_gb_dir, &global_gb_dir, MAX_CONFIG_FILE_BYTES, &mut gb_files)?;
            for (rel, full, _) in gb_files {
                let mut src = File::open(&full)
                    .map_err(|e| format!("Failed opening Goldberg global config '{}': {e}", full.display()))?;
                writer
                    .start_file(format!("profile/goldberg-global/{rel}"), options)
                    .map_err(|e| format!("Failed adding Goldberg global config: {e}"))?;
                io::copy(&mut src, &mut writer)
                    .map_err(|e| format!("Failed writing Goldberg global config: {e}"))?;
            }
        }

        for (rel, full, _) in &lua_files {
            let mut src = File::open(full)
                .map_err(|e| format!("Failed opening Steam Lua file '{}': {e}", full.display()))?;
            writer
                .start_file(format!("profile/steam-lua/{rel}"), options)
                .map_err(|e| format!("Failed adding Steam Lua file: {e}"))?;
            io::copy(&mut src, &mut writer)
                .map_err(|e| format!("Failed copying Steam Lua file: {e}"))?;
        }

        let staging_dir = std::env::temp_dir().join(format!(
            "ds_backup_stage_{}_{}",
            std::process::id(),
            now_unix_millis()
        ));
        let _staging_guard = TempCleanupGuard::dir(staging_dir.clone());
        let _ = fs::create_dir_all(&staging_dir);

        for (app_id, title) in &tracked_games {
            let policy = policies.get(app_id).cloned().unwrap_or_default();
            let include_saves = settings.sync_game_saves && policy.sync_game && policy.sync_saves;
            let include_gb = settings.sync_goldberg_game_settings && policy.sync_game && policy.sync_goldberg_settings;

            let (infos, files, files_hash) = if include_saves {
                let roots = resolve_save_roots(*app_id, &storage);
                scan_save_roots(&roots)?
            } else {
                (Vec::new(), Vec::new(), String::new())
            };
            let gb_settings = if include_gb {
                collect_goldberg_game_settings_files(*app_id, &storage)
            } else {
                Vec::new()
            };

            let has_live_saves = include_saves && !files.is_empty();
            let snap_dir = game_snapshots_dir(app, *app_id)?;
            let existing_latest = if include_saves {
                load_snapshot_index(&snap_dir).snapshots.into_iter().next()
            } else {
                None
            };

            let mut snap_file_path: Option<PathBuf> = None;
            let mut meta_hash = files_hash.clone();
            let mut meta_count = files.len();
            let mut meta_bytes: u64 = files.iter().map(|f| f.3).sum();

            if has_live_saves {
                let staged_snap = staging_dir.join(format!("{app_id}_latest.zip"));
                write_save_payload_zip(
                    &staged_snap,
                    *app_id,
                    title,
                    &device,
                    &infos,
                    &files,
                    &files_hash,
                )?;
                snap_file_path = Some(staged_snap);
            } else if let Some(latest) = existing_latest {
                let cached = snap_dir.join(&latest.file_name);
                if cached.is_file() {
                    snap_file_path = Some(cached);
                    meta_hash = latest.files_hash;
                    meta_count = latest.file_count;
                    meta_bytes = latest.total_bytes;
                }
            }

            let has_save_snapshot = snap_file_path.is_some();
            if has_save_snapshot {
                save_snapshot_count += 1;
            }

            let game_meta = BackupGameMeta {
                app_id: *app_id,
                title: title.clone(),
                files_hash: meta_hash,
                file_count: meta_count,
                total_bytes: meta_bytes,
                has_save_snapshot,
                has_goldberg_settings: !gb_settings.is_empty(),
            };
            let game_meta_bytes = serde_json::to_vec_pretty(&game_meta)
                .map_err(|e| format!("Failed serializing game metadata: {e}"))?;
            writer
                .start_file(format!("games/{app_id}/game-meta.json"), options)
                .map_err(|e| format!("Failed writing game meta: {e}"))?;
            writer
                .write_all(&game_meta_bytes)
                .map_err(|e| format!("Failed writing game meta bytes: {e}"))?;

            for (rel, full, _) in &gb_settings {
                if let Ok(mut src) = File::open(full) {
                    writer
                        .start_file(format!("games/{app_id}/goldberg-settings/{rel}"), options)
                        .map_err(|e| format!("Failed writing Goldberg game settings: {e}"))?;
                    io::copy(&mut src, &mut writer)
                        .map_err(|e| format!("Failed copying Goldberg game settings: {e}"))?;
                }
            }

            if let Some(snap_path) = snap_file_path {
                if let Ok(mut src) = File::open(&snap_path) {
                    let stored_options = SimpleFileOptions::default()
                        .compression_method(CompressionMethod::Stored);
                    writer
                        .start_file(format!("games/{app_id}/snapshots/latest.zip"), stored_options)
                        .map_err(|e| format!("Failed adding snapshot zip: {e}"))?;
                    io::copy(&mut src, &mut writer)
                        .map_err(|e| format!("Failed copying snapshot zip: {e}"))?;
                }
            }

            game_metas.push(game_meta);
        }
        let _ = fs::remove_dir_all(&staging_dir);

        let sync_meta = SyncMeta {
            schema_version: SCHEMA_VERSION,
            created_at: now_unix_secs(),
            device_id: device.device_id.clone(),
            device_name: device.device_name.clone(),
            profile_hash,
            profile_count: profile_names.len().max(1),
            library_game_count,
            games: game_metas.clone(),
        };
        let meta_bytes = serde_json::to_vec_pretty(&sync_meta)
            .map_err(|e| format!("Failed serializing sync-meta.json: {e}"))?;
        writer
            .start_file("sync-meta.json", options)
            .map_err(|e| format!("Failed writing sync-meta.json: {e}"))?;
        writer
            .write_all(&meta_bytes)
            .map_err(|e| format!("Failed writing sync-meta.json bytes: {e}"))?;

        writer
            .finish()
            .map_err(|e| format!("Failed finalizing backup archive: {e}"))?;
    }

    if destination_zip.exists() {
        let _ = fs::remove_file(destination_zip);
    }
    fs::rename(&tmp_zip, destination_zip)
        .map_err(|e| format!("Failed saving backup to '{}': {e}", destination_zip.display()))?;
    tmp_zip_guard.disarm();

    let total_bytes = fs::metadata(destination_zip).map(|m| m.len()).unwrap_or(0);
    Ok(ExportBackupResult {
        zip_path: clean_path_str(destination_zip),
        game_count: game_metas.len(),
        save_snapshot_count,
        total_bytes,
    })
}

pub fn inspect_backup_zip_sync(zip_path: &Path) -> Result<BackupInspection, String> {
    let total_zip_bytes = fs::metadata(zip_path)
        .map_err(|e| format!("Could not read backup file '{}': {e}", zip_path.display()))?
        .len();
    let file = File::open(zip_path)
        .map_err(|e| format!("Could not open backup file '{}': {e}", zip_path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Invalid backup zip archive: {e}"))?;

    let sync_meta: SyncMeta = {
        let mut entry = archive
            .by_name("sync-meta.json")
            .map_err(|_| "Not a valid DeadStream backup archive (missing sync-meta.json).".to_string())?;
        let buf = read_zip_entry_bounded(&mut entry, MAX_CONFIG_FILE_BYTES * 8, "sync-meta.json")?;
        serde_json::from_slice(&buf)
            .map_err(|e| format!("Corrupt sync-meta.json in backup archive: {e}"))?
    };

    let portable_storage: HashMap<String, String> = {
        let mut entry = archive
            .by_name("profile/storage-portable.json")
            .map_err(|_| "Missing profile/storage-portable.json in backup archive.".to_string())?;
        let buf = read_zip_entry_bounded(&mut entry, MAX_CONFIG_FILE_BYTES * 4, "profile/storage-portable.json")?;
        serde_json::from_slice(&buf)
            .map_err(|e| format!("Corrupt portable storage JSON in backup archive: {e}"))?
    };

    let (profile_names, lib_count) = parse_profiles_summary(&portable_storage);
    let save_game_count = sync_meta.games.iter().filter(|g| g.has_save_snapshot).count();
    let goldberg_config_count = sync_meta.games.iter().filter(|g| g.has_goldberg_settings).count();

    Ok(BackupInspection {
        zip_path: clean_path_str(zip_path),
        schema_version: sync_meta.schema_version,
        created_at: sync_meta.created_at,
        device_name: sync_meta.device_name,
        profile_names,
        library_game_count: lib_count.max(sync_meta.library_game_count),
        save_game_count,
        goldberg_config_count,
        total_zip_bytes,
    })
}

pub fn restore_full_backup_zip_sync(
    app: &AppHandle,
    zip_path: &Path,
    restore_saves: bool,
) -> Result<RestoreBackupResult, String> {
    let _guard = BACKUP_SYNC_LOCK
        .lock()
        .map_err(|_| "Backup engine is busy.".to_string())?;

    let inspection = inspect_backup_zip_sync(zip_path)?;
    let _ = inspection;

    let file = File::open(zip_path)
        .map_err(|e| format!("Could not open backup archive: {e}"))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Invalid backup zip archive: {e}"))?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("Backup archive exceeds safe entry limit.".to_string());
    }

    let sync_meta: SyncMeta = {
        let mut entry = archive.by_name("sync-meta.json").map_err(|e| e.to_string())?;
        let buf = read_zip_entry_bounded(&mut entry, MAX_CONFIG_FILE_BYTES * 8, "sync-meta.json")?;
        serde_json::from_slice(&buf).map_err(|e| e.to_string())?
    };
    let portable_map: HashMap<String, String> = {
        let mut entry = archive.by_name("profile/storage-portable.json").map_err(|e| e.to_string())?;
        let buf = read_zip_entry_bounded(&mut entry, MAX_CONFIG_FILE_BYTES * 4, "profile/storage-portable.json")?;
        serde_json::from_slice(&buf).map_err(|e| e.to_string())?
    };

    if let Ok(mut entry) = archive.by_name("profile/sync-policies.json") {
        if let Ok(buf) = read_zip_entry_bounded(&mut entry, MAX_CONFIG_FILE_BYTES, "profile/sync-policies.json") {
            if let Ok(root_dir) = sync_root_dir(app) {
                merge_game_policies_from_bytes(&root_dir, &buf);
            }
        }
    }

    let (restored_keys, relink_required_games, current_storage) =
        apply_portable_storage_on_restore(app, portable_map)?;

    let global_gb_dir = game_bypasses::get_goldberg_saves_dir().join("settings");
    let steam_lua_target = extract_steam_lua_target_dir(app, &current_storage)?;
    let pending_dir = pending_saves_dir(app)?;
    let stage_dir = std::env::temp_dir().join(format!(
        "ds_restore_stage_{}_{}",
        std::process::id(),
        now_unix_millis()
    ));
    let _stage_guard = TempCleanupGuard::dir(stage_dir.clone());
    let _ = fs::create_dir_all(&stage_dir);

    let mut extracted_snapshots: BTreeMap<u32, PathBuf> = BTreeMap::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|e| format!("Invalid backup entry name: {e}"))?
            .replace('\\', "/");

        if let Some(rel) = name.strip_prefix("profile/goldberg-global/") {
            if let Some(safe_rel) = is_safe_archive_rel_path(rel) {
                let dst = global_gb_dir.join(safe_rel);
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed creating Goldberg config directory '{}': {e}", parent.display()))?;
                }
                let mut out = File::create(&dst)
                    .map_err(|e| format!("Failed creating Goldberg config '{}': {e}", dst.display()))?;
                copy_zip_entry_bounded(&mut entry, &mut out, MAX_CONFIG_FILE_BYTES, &dst.display().to_string())?;
            }
            continue;
        }

        if let Some(rel) = name.strip_prefix("profile/steam-lua/") {
            if let Some(safe_rel) = is_safe_archive_rel_path(rel) {
                let dst = steam_lua_target.join(safe_rel);
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed creating Steam Lua directory '{}': {e}", parent.display()))?;
                }
                let mut out = File::create(&dst)
                    .map_err(|e| format!("Failed creating Steam Lua file '{}': {e}", dst.display()))?;
                copy_zip_entry_bounded(&mut entry, &mut out, MAX_CONFIG_FILE_BYTES, &dst.display().to_string())?;
            }
            continue;
        }

        if let Some(rest) = name.strip_prefix("games/") {
            let mut parts = rest.splitn(2, '/');
            let app_id_str = parts.next().unwrap_or("");
            let sub = parts.next().unwrap_or("");
            let Ok(app_id) = app_id_str.parse::<u32>() else {
                continue;
            };
            if let Some(gb_rel) = sub.strip_prefix("goldberg-settings/") {
                let dst = if let Some(rel) = gb_rel.strip_prefix("appdata/") {
                    let Some(safe_rel) = is_safe_archive_rel_path(rel) else {
                        continue;
                    };
                    game_bypasses::get_goldberg_saves_dir()
                        .join(app_id.to_string())
                        .join("settings")
                        .join(safe_rel)
                } else {
                    let inner_rel = gb_rel.strip_prefix("game/").unwrap_or(gb_rel);
                    let Some(safe_rel) = is_safe_archive_rel_path(inner_rel) else {
                        continue;
                    };
                    let dst_base = resolve_game_dir_from_storage(app_id, &current_storage)
                        .filter(|p| p.is_dir())
                        .map(|p| p.join("steam_settings"))
                        .unwrap_or_else(|| {
                            let staged = pending_dir.join(app_id.to_string()).join("goldberg-settings");
                            if gb_rel.starts_with("game/") {
                                staged.join("game")
                            } else {
                                staged
                            }
                        });
                    dst_base.join(safe_rel)
                };
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed creating Goldberg settings dir '{}': {e}", parent.display()))?;
                }
                let mut out = File::create(&dst)
                    .map_err(|e| format!("Failed creating Goldberg settings file '{}': {e}", dst.display()))?;
                copy_zip_entry_bounded(&mut entry, &mut out, MAX_CONFIG_FILE_BYTES, &dst.display().to_string())?;
            } else if sub == "snapshots/latest.zip" && restore_saves {
                let staged_snap = stage_dir.join(format!("{app_id}.zip"));
                let mut out = File::create(&staged_snap)
                    .map_err(|e| format!("Failed staging snapshot '{}': {e}", staged_snap.display()))?;
                copy_zip_entry_bounded(&mut entry, &mut out, MAX_SINGLE_SAVE_FILE_BYTES * 8, &staged_snap.display().to_string())?;
                extracted_snapshots.insert(app_id, staged_snap);
            }
        }
    }

    let titles: HashMap<u32, String> = sync_meta
        .games
        .iter()
        .map(|g| (g.app_id, g.title.clone()))
        .collect();

    let mut restored_save_games = 0usize;
    let mut staged_pending_games = 0usize;
    let mut pre_restore_backup_count = 0usize;

    for (app_id, snap_zip) in extracted_snapshots {
        let title = titles
            .get(&app_id)
            .cloned()
            .unwrap_or_else(|| format!("App {app_id}"));

        if let Ok(Some(_)) = create_game_snapshot_internal(
            app,
            app_id,
            &title,
            "pre-restore",
            true,
            &current_storage,
        ) {
            pre_restore_backup_count += 1;
        }

        let (applied, pending) = extract_save_payload_zip(
            &snap_zip,
            app_id,
            &title,
            "backup-restore",
            &current_storage,
            &pending_dir,
        )?;
        if applied > 0 {
            restored_save_games += 1;
        }
        if pending.is_some() {
            staged_pending_games += 1;
        }
    }

    let _ = apply_pending_steam_lua_if_available(app, &current_storage);
    let _ = fs::remove_dir_all(&stage_dir);

    Ok(RestoreBackupResult {
        restored_storage_keys: restored_keys,
        restored_save_games,
        staged_pending_games,
        relink_required_games,
        pre_restore_backup_count,
    })
}

pub(crate) fn zip_file_list_to_bytes(files: &[(String, PathBuf, u64)]) -> Result<Vec<u8>, String> {
    let mut cursor = io::Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (rel, full, _) in files {
            let mut src = File::open(full)
                .map_err(|e| format!("Failed opening '{}' while creating archive: {e}", full.display()))?;
            writer
                .start_file(rel, options)
                .map_err(|e| format!("Failed writing archive entry '{rel}': {e}"))?;
            io::copy(&mut src, &mut writer)
                .map_err(|e| format!("Failed copying '{}': {e}", full.display()))?;
        }
        writer
            .finish()
            .map_err(|e| format!("Failed finalizing zip buffer: {e}"))?;
    }
    Ok(cursor.into_inner())
}

pub(crate) fn zip_dir_to_bytes(dir: &Path, max_file_bytes: u64) -> Result<Option<Vec<u8>>, String> {
    if !dir.is_dir() {
        return Ok(None);
    }
    let mut files = Vec::new();
    collect_files_recursive(dir, dir, max_file_bytes, &mut files)?;
    files.sort_by(|a, b| a.0.cmp(&b.0));
    if files.is_empty() {
        return Ok(None);
    }
    Ok(Some(zip_file_list_to_bytes(&files)?))
}

pub(crate) fn extract_zip_bytes_to_dir(bytes: &[u8], target_dir: &Path) -> Result<usize, String> {
    let cursor = io::Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor)
        .map_err(|e| format!("Invalid zip buffer: {e}"))?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("Archive exceeds safe entry limit.".to_string());
    }
    let mut count = 0usize;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|e| format!("Invalid entry name: {e}"))?
            .replace('\\', "/");
        let Some(safe_rel) = is_safe_archive_rel_path(&name) else {
            continue;
        };
        let dst = target_dir.join(safe_rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed creating dir: {e}"))?;
        }
        let mut out = File::create(&dst).map_err(|e| format!("Failed writing file: {e}"))?;
        copy_zip_entry_bounded(&mut entry, &mut out, MAX_SINGLE_SAVE_FILE_BYTES, &dst.display().to_string())?;
        count += 1;
    }
    Ok(count)
}

pub(crate) fn archive_conflict_copy(
    app: &AppHandle,
    app_id: u32,
    title: &str,
    storage: &HashMap<String, String>,
) -> Result<Option<PathBuf>, String> {
    let root_dir = sync_root_dir(app)?;
    let device = get_or_create_device_identity(&root_dir);
    let roots = resolve_save_roots(app_id, storage);
    let (infos, files, files_hash) = scan_save_roots(&roots)?;
    if files.is_empty() {
        return Ok(None);
    }
    let conflicts_dir = sync_backups_dir(app)?
        .join(app_id.to_string())
        .join("conflicts");
    fs::create_dir_all(&conflicts_dir)
        .map_err(|e| format!("Failed creating conflicts folder: {e}"))?;
    let conflict_zip = conflicts_dir.join(format!("{}_{}.zip", now_unix_millis(), device.device_id));
    write_save_payload_zip(&conflict_zip, app_id, title, &device, &infos, &files, &files_hash)?;
    Ok(Some(conflict_zip))
}

pub fn get_game_save_status_sync(app: &AppHandle, app_id: u32) -> Result<GameSaveStatus, String> {
    let root_dir = sync_root_dir(app)?;
    let settings = load_sync_settings_from_root(&root_dir);
    let storage = load_all_storage_sync(app)?;
    let custom_key = format!("deadstream:save-path:{app_id}");
    let custom_save_path = storage
        .get(&custom_key)
        .map(|s| {
            if s.trim().starts_with('@') {
                clean_path_str(&resolve_custom_save_path(app_id, s, &storage))
            } else {
                s.clone()
            }
        })
        .unwrap_or_default();

    let roots = resolve_save_roots(app_id, &storage);
    let (detected_roots, files, current_files_hash) = scan_save_roots(&roots)?;
    let total_bytes = files.iter().map(|f| f.3).sum();
    let snap_dir = game_snapshots_dir(app, app_id)?;
    let snapshots = load_snapshot_index(&snap_dir).snapshots;
    let pending_dir = pending_saves_dir(app)?;
    let pending_save = load_pending_save_info(&pending_dir, app_id);
    let game_policy = get_game_policy_for_app(&root_dir, app_id);

    Ok(GameSaveStatus {
        app_id,
        custom_save_path,
        detected_roots,
        current_files_hash,
        total_files: files.len(),
        total_bytes,
        snapshots,
        pending_save,
        sync_settings: settings,
        game_policy,
    })
}

#[tauri::command]
pub async fn get_game_sync_policy(app: AppHandle, app_id: u32) -> Result<GameSyncPolicy, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_dir = sync_root_dir(&app)?;
        Ok(get_game_policy_for_app(&root_dir, app_id))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_game_sync_policy(
    app: AppHandle,
    app_id: u32,
    policy: GameSyncPolicy,
) -> Result<GameSyncPolicy, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_dir = sync_root_dir(&app)?;
        save_game_policy_for_app(&root_dir, app_id, policy)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_sync_settings(app: AppHandle) -> Result<SyncSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_dir = sync_root_dir(&app)?;
        Ok(load_sync_settings_from_root(&root_dir))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_sync_settings(
    app: AppHandle,
    settings: SyncSettings,
) -> Result<SyncSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_dir = sync_root_dir(&app)?;
        save_sync_settings_to_root(&root_dir, settings)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn pick_export_backup_zip() -> Option<String> {
    let default_name = "DeadStream-Backup.zip";
    rfd::FileDialog::new()
        .set_title("Export DeadStream Backup")
        .set_file_name(default_name)
        .add_filter("DeadStream Backup Archive (*.zip)", &["zip"])
        .save_file()
        .map(|p| clean_path_str(&p))
}

#[tauri::command]
pub fn pick_restore_backup_zip() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("Select DeadStream Backup Archive")
        .add_filter("DeadStream Backup Archive (*.zip)", &["zip"])
        .pick_file()
        .map(|p| clean_path_str(&p))
}

#[tauri::command]
pub fn pick_custom_save_folder(default_path: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new().set_title("Select Game Save Folder");
    if let Some(ref raw) = default_path {
        let p = Path::new(raw);
        if p.is_dir() {
            dialog = dialog.set_directory(p);
        }
    }
    dialog.pick_folder().map(|p| clean_path_str(&p))
}

#[tauri::command]
pub async fn export_full_backup_zip(
    app: AppHandle,
    zip_path: String,
) -> Result<ExportBackupResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        export_full_backup_zip_sync(&app, Path::new(&zip_path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn inspect_backup_zip(zip_path: String) -> Result<BackupInspection, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_backup_zip_sync(Path::new(&zip_path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn restore_full_backup_zip(
    app: AppHandle,
    zip_path: String,
    restore_saves: Option<bool>,
) -> Result<RestoreBackupResult, String> {
    let include_saves = restore_saves.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        restore_full_backup_zip_sync(&app, Path::new(&zip_path), include_saves)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_game_save_status(app: AppHandle, app_id: u32) -> Result<GameSaveStatus, String> {
    tauri::async_runtime::spawn_blocking(move || get_game_save_status_sync(&app, app_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn create_game_backup_snapshot(
    app: AppHandle,
    app_id: u32,
    title: String,
    reason: Option<String>,
    force: Option<bool>,
) -> Result<Option<GameSnapshotEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BACKUP_SYNC_LOCK
            .lock()
            .map_err(|_| "Backup engine is busy.".to_string())?;
        let storage = load_all_storage_sync(&app)?;
        create_game_snapshot_internal(
            &app,
            app_id,
            &title,
            reason.as_deref().unwrap_or("manual"),
            force.unwrap_or(true),
            &storage,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn restore_game_backup_snapshot(
    app: AppHandle,
    app_id: u32,
    title: String,
    snapshot_id: String,
) -> Result<ApplyPendingResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BACKUP_SYNC_LOCK
            .lock()
            .map_err(|_| "Backup engine is busy.".to_string())?;
        let storage = load_all_storage_sync(&app)?;
        let snap_dir = game_snapshots_dir(&app, app_id)?;
        let index = load_snapshot_index(&snap_dir);
        let entry = index
            .snapshots
            .into_iter()
            .find(|s| s.snapshot_id == snapshot_id)
            .ok_or_else(|| "Selected snapshot no longer exists.".to_string())?;

        let _ = create_game_snapshot_internal(&app, app_id, &title, "pre-restore", true, &storage);

        let pending_dir = pending_saves_dir(&app)?;
        let zip_path = snap_dir.join(&entry.file_name);
        let (applied, pending) = extract_save_payload_zip(
            &zip_path,
            app_id,
            &title,
            "snapshot-restore",
            &storage,
            &pending_dir,
        )?;
        Ok(ApplyPendingResult {
            applied_files: applied,
            remaining_pending: pending.is_some(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn apply_pending_game_save(
    app: AppHandle,
    app_id: u32,
    title: String,
) -> Result<ApplyPendingResult, String> {
    let app_handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = BACKUP_SYNC_LOCK
            .lock()
            .map_err(|_| "Backup engine is busy.".to_string())?;
        let storage = load_all_storage_sync(&app)?;
        let _ = apply_pending_steam_lua_if_available(&app, &storage);
        let pending_dir = pending_saves_dir(&app)?;
        let game_pending_zip = pending_dir.join(app_id.to_string()).join("latest.zip");

        extract_goldberg_settings_if_installed(app_id, &pending_dir, &storage);

        if !game_pending_zip.is_file() {
            return Ok::<_, String>((
                ApplyPendingResult {
                    applied_files: 0,
                    remaining_pending: false,
                },
                String::new(),
                String::new(),
            ));
        }

        let _ = create_game_snapshot_internal(&app, app_id, &title, "pre-restore", true, &storage);

        let filter_tokens: Option<BTreeSet<String>> = load_pending_save_info(&pending_dir, app_id)
            .map(|info| info.unresolved_tokens.into_iter().collect())
            .filter(|set: &BTreeSet<String>| !set.is_empty());

        let (applied, pending) = extract_save_payload_zip_filtered(
            &game_pending_zip,
            app_id,
            &title,
            "pending-relink",
            &storage,
            &pending_dir,
            filter_tokens.as_ref(),
        )?;
        let (_, _, files_hash) = scan_save_roots(&resolve_save_roots(app_id, &storage))?;
        let gb_files = collect_goldberg_game_settings_files(app_id, &storage);
        let gb_hash = compute_goldberg_settings_hash(&gb_files).unwrap_or_default();
        Ok((
            ApplyPendingResult {
                applied_files: applied,
                remaining_pending: pending.is_some(),
            },
            files_hash,
            gb_hash,
        ))
    })
    .await
    .map_err(|e| e.to_string())??;

    crate::drive_sync::record_pending_apply_in_ledger(
        &app_handle,
        app_id,
        &result.1,
        &result.2,
        !result.0.remaining_pending && result.0.applied_files > 0,
    );
    Ok(result.0)
}

#[tauri::command]
pub async fn set_game_custom_save_path(
    app: AppHandle,
    app_id: u32,
    save_path: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut storage = load_all_storage_sync(&app)?;
        let key = format!("deadstream:save-path:{app_id}");
        match save_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(path) => {
                storage.insert(key, path.to_string());
            }
            None => {
                storage.remove(&key);
            }
        }
        save_all_storage_sync(&app, storage)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn delete_snapshot_in_dir(snap_dir: &Path, snapshot_id: &str) -> Result<bool, String> {
    let mut index = load_snapshot_index(snap_dir);
    let Some(pos) = index.snapshots.iter().position(|s| s.snapshot_id == snapshot_id) else {
        return Ok(false);
    };
    let removed = index.snapshots.remove(pos);
    let zip_path = snap_dir.join(&removed.file_name);
    if zip_path.is_file() {
        fs::remove_file(&zip_path)
            .map_err(|e| format!("Failed removing snapshot archive '{}': {e}", zip_path.display()))?;
    }
    save_snapshot_index(snap_dir, &index)?;
    Ok(true)
}

fn clear_snapshots_in_dir(snap_dir: &Path) -> Result<usize, String> {
    let index = load_snapshot_index(snap_dir);
    let count = index.snapshots.len();
    for entry in &index.snapshots {
        let p = snap_dir.join(&entry.file_name);
        if p.is_file() {
            let _ = fs::remove_file(p);
        }
    }
    save_snapshot_index(snap_dir, &SnapshotIndex::default())?;
    Ok(count)
}

#[tauri::command]
pub async fn delete_game_backup_snapshot(
    app: AppHandle,
    app_id: u32,
    snapshot_id: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BACKUP_SYNC_LOCK
            .lock()
            .map_err(|_| "Backup engine is busy.".to_string())?;
        let snap_dir = game_snapshots_dir(&app, app_id)?;
        delete_snapshot_in_dir(&snap_dir, &snapshot_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clear_game_backup_snapshots(app: AppHandle, app_id: u32) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BACKUP_SYNC_LOCK
            .lock()
            .map_err(|_| "Backup engine is busy.".to_string())?;
        let snap_dir = game_snapshots_dir(&app, app_id)?;
        clear_snapshots_in_dir(&snap_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_archive_safe_rel_path_blocks_traversal() {
        assert!(is_safe_archive_rel_path("../secret.txt").is_none());
        assert!(is_safe_archive_rel_path("a/../../b.txt").is_none());
        assert!(is_safe_archive_rel_path("C:\\Windows\\win.ini").is_none());
        assert!(is_safe_archive_rel_path("").is_none());
        assert_eq!(
            is_safe_archive_rel_path("/slot1/save.dat").unwrap(),
            PathBuf::from("slot1").join("save.dat")
        );
    }

    #[test]
    fn test_sanitize_direct_games_marks_missing_pc_wipe_relink() {
        let temp_dir = std::env::temp_dir().join(format!("ds_sync_direct_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let payload = serde_json::json!([
            {
                "appId": 990001,
                "title": "Existing Game",
                "installPath": temp_dir.to_string_lossy(),
                "executablePath": ""
            },
            {
                "appId": 990002,
                "title": "Wiped Game",
                "installPath": "Z:\\NonExistent\\WipedGame",
                "executablePath": "Z:\\NonExistent\\WipedGame\\game.exe"
            }
        ])
        .to_string();

        let exported = sanitize_direct_games_for_export(&payload);
        let (restored, relink_count) = sanitize_direct_games_on_restore(&exported);
        assert_eq!(relink_count, 1);

        let parsed: Vec<serde_json::Value> = serde_json::from_str(&restored).unwrap();
        assert_eq!(parsed[0]["needsRelink"], false);
        assert_eq!(parsed[1]["needsRelink"], true);
        assert_eq!(parsed[1]["installPath"], "");
        assert_eq!(parsed[1]["previousInstallPath"], "Z:\\NonExistent\\WipedGame");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_snapshot_roundtrip_and_hash_stability() {
        let base = std::env::temp_dir().join(format!("ds_sync_roundtrip_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let src = base.join("src_save");
        let dst = base.join("dst_save");
        fs::create_dir_all(src.join("slot1")).unwrap();
        fs::write(src.join("slot1").join("progress.sav"), b"save-data-v1").unwrap();

        let roots = vec![("@CUSTOM@".to_string(), "custom", src.clone())];
        let (infos, files, hash1) = scan_save_roots(&roots).unwrap();
        assert_eq!(files.len(), 1);
        assert!(!hash1.is_empty());

        let (_, _, hash2) = scan_save_roots(&roots).unwrap();
        assert_eq!(hash1, hash2);

        let device = DeviceIdentity {
            device_id: "dev123".to_string(),
            device_name: "TestPC".to_string(),
        };
        let zip_path = base.join("snap.zip");
        write_save_payload_zip(&zip_path, 4115450, "Test Game", &device, &infos, &files, &hash1)
            .unwrap();

        let mut storage = HashMap::new();
        storage.insert(
            "deadstream:save-path:4115450".to_string(),
            dst.to_string_lossy().into_owned(),
        );
        let pending_dir = base.join("pending");
        let (applied, pending) =
            extract_save_payload_zip(&zip_path, 4115450, "Test Game", "test", &storage, &pending_dir)
                .unwrap();
        assert_eq!(applied, 1);
        assert!(pending.is_none());
        assert_eq!(
            fs::read(dst.join("slot1").join("progress.sav")).unwrap(),
            b"save-data-v1"
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_pending_save_stages_until_gameroot_relinked() {
        const TEST_APP_ID: u32 = 999_999_991;
        let base = std::env::temp_dir().join(format!("ds_sync_pending_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let src_game = base.join("old_pc_game");
        let dst_game = base.join("new_pc_game");
        let pending_dir = base.join("pending");
        let empty_steam = base.join("empty_steam");
        fs::create_dir_all(src_game.join("saves")).unwrap();
        fs::create_dir_all(&empty_steam).unwrap();
        fs::write(src_game.join("saves").join("slot0.bin"), b"hero-progress").unwrap();

        let mut old_storage = HashMap::new();
        old_storage.insert(
            "deadstream:custom-steam-folder".to_string(),
            empty_steam.to_string_lossy().into_owned(),
        );
        old_storage.insert(
            "deadstream:direct-games".to_string(),
            serde_json::json!([{ "appId": TEST_APP_ID, "installPath": src_game.to_string_lossy() }]).to_string(),
        );
        old_storage.insert(
            format!("deadstream:save-path:{TEST_APP_ID}"),
            src_game.join("saves").to_string_lossy().into_owned(),
        );

        let roots = resolve_save_roots(TEST_APP_ID, &old_storage);
        let (infos, files, hash) = scan_save_roots(&roots).unwrap();
        assert_eq!(infos[0].token, "@GAMEROOT@/saves");

        let device = DeviceIdentity {
            device_id: "oldpc".to_string(),
            device_name: "OldPC".to_string(),
        };
        let snap_zip = base.join("snap.zip");
        write_save_payload_zip(&snap_zip, TEST_APP_ID, "Phantom Blade Zero", &device, &infos, &files, &hash).unwrap();

        // Simulate fresh PC before game folder exists
        let mut empty_storage = HashMap::new();
        empty_storage.insert(
            "deadstream:custom-steam-folder".to_string(),
            empty_steam.to_string_lossy().into_owned(),
        );
        let (applied, pending) =
            extract_save_payload_zip(&snap_zip, TEST_APP_ID, "Phantom Blade Zero", "restore", &empty_storage, &pending_dir)
                .unwrap();
        assert_eq!(applied, 0);
        assert!(pending.is_some());
        assert!(pending_dir.join(TEST_APP_ID.to_string()).join("latest.zip").is_file());

        // Simulate user reinstalling / browsing game folder
        fs::create_dir_all(&dst_game).unwrap();
        let mut relinked_storage = HashMap::new();
        relinked_storage.insert(
            "deadstream:custom-steam-folder".to_string(),
            empty_steam.to_string_lossy().into_owned(),
        );
        relinked_storage.insert(
            "deadstream:direct-games".to_string(),
            serde_json::json!([{ "appId": TEST_APP_ID, "installPath": dst_game.to_string_lossy() }]).to_string(),
        );

        let (applied2, pending2) = extract_save_payload_zip(
            &pending_dir.join(TEST_APP_ID.to_string()).join("latest.zip"),
            TEST_APP_ID,
            "Phantom Blade Zero",
            "relink",
            &relinked_storage,
            &pending_dir,
        )
        .unwrap();
        assert_eq!(applied2, 1);
        assert!(pending2.is_none());
        assert!(!pending_dir.join(TEST_APP_ID.to_string()).exists());
        assert_eq!(
            fs::read(dst_game.join("saves").join("slot0.bin")).unwrap(),
            b"hero-progress"
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_sync_scope_settings_and_game_policy_roundtrip() {
        let base = std::env::temp_dir().join(format!("ds_sync_policy_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let legacy_json = br#"{"maxSnapshots":4,"autoSyncSaves":false,"autoSyncProfile":true}"#;
        atomic_write_bytes(&base.join("sync_settings.json"), legacy_json).unwrap();
        let loaded = load_sync_settings_from_root(&base);
        assert_eq!(loaded.max_snapshots, 4);
        assert!(!loaded.auto_sync_saves);
        assert!(loaded.sync_library);
        assert!(loaded.sync_goldberg_global);
        assert!(loaded.sync_game_saves);

        let mut scoped = loaded.clone();
        scoped.sync_library = false;
        scoped.sync_goldberg_global = true;
        scoped.sync_app_settings = false;
        assert!(!is_key_allowed_by_settings("deadstream:library", &scoped));
        assert!(!is_key_allowed_by_settings("deadstream:frosted-sidebar", &scoped));
        assert!(!is_key_allowed_by_settings("deadstream:launch-options:4115450", &scoped));

        let custom_policy = GameSyncPolicy {
            sync_game: true,
            sync_saves: true,
            sync_goldberg_settings: false,
            pre_launch_check: false,
            post_exit_upload: true,
            auto_restore_on_install: true,
        };
        save_game_policy_for_app(&base, 4115450, custom_policy.clone()).unwrap();
        let read_back = get_game_policy_for_app(&base, 4115450);
        assert_eq!(read_back.sync_game, true);
        assert_eq!(read_back.sync_goldberg_settings, false);
        assert_eq!(read_back.pre_launch_check, false);
        assert_eq!(read_back.auto_restore_on_install, true);
        assert_eq!(GameSyncPolicy::default().auto_restore_on_install, false);
        let legacy_policy: GameSyncPolicy =
            serde_json::from_str(r#"{"syncGame":true,"syncSaves":true}"#).unwrap();
        assert_eq!(legacy_policy.auto_restore_on_install, false);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_delete_and_clear_snapshots() {
        let base = std::env::temp_dir().join(format!("ds_sync_del_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        fs::write(base.join("a.zip"), b"one").unwrap();
        fs::write(base.join("b.zip"), b"two").unwrap();
        let idx = SnapshotIndex {
            snapshots: vec![
                GameSnapshotEntry {
                    snapshot_id: "s1".to_string(),
                    created_at: 20,
                    reason: "manual".to_string(),
                    device_id: "d1".to_string(),
                    device_name: "PC".to_string(),
                    files_hash: "h1".to_string(),
                    file_count: 1,
                    total_bytes: 3,
                    file_name: "a.zip".to_string(),
                },
                GameSnapshotEntry {
                    snapshot_id: "s2".to_string(),
                    created_at: 10,
                    reason: "auto".to_string(),
                    device_id: "d1".to_string(),
                    device_name: "PC".to_string(),
                    files_hash: "h2".to_string(),
                    file_count: 1,
                    total_bytes: 3,
                    file_name: "b.zip".to_string(),
                },
            ],
        };
        save_snapshot_index(&base, &idx).unwrap();

        assert!(delete_snapshot_in_dir(&base, "s1").unwrap());
        assert!(!base.join("a.zip").exists());
        assert_eq!(load_snapshot_index(&base).snapshots.len(), 1);

        let cleared = clear_snapshots_in_dir(&base).unwrap();
        assert_eq!(cleared, 1);
        assert!(!base.join("b.zip").exists());
        assert!(load_snapshot_index(&base).snapshots.is_empty());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_staged_goldberg_survives_resolved_save_extract() {
        const TEST_APP_ID: u32 = 999_999_992;
        let base = std::env::temp_dir().join(format!("ds_sync_gb_stage_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let src_dir = base.join("custom_src");
        let dst_dir = base.join("custom_dst");
        let pending_dir = base.join("pending");
        let gb_staged = pending_dir.join(TEST_APP_ID.to_string()).join("goldberg-settings");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();
        fs::create_dir_all(&gb_staged).unwrap();
        fs::write(src_dir.join("slot.sav"), b"save-bytes").unwrap();
        fs::write(gb_staged.join("account_name.txt"), b"Player1").unwrap();

        let mut old_storage = HashMap::new();
        old_storage.insert(
            format!("deadstream:save-path:{TEST_APP_ID}"),
            src_dir.to_string_lossy().into_owned(),
        );
        let (infos, files, hash) = scan_save_roots(&resolve_save_roots(TEST_APP_ID, &old_storage)).unwrap();
        let snap_zip = base.join("snap.zip");
        let device = DeviceIdentity {
            device_id: "d1".to_string(),
            device_name: "PC".to_string(),
        };
        write_save_payload_zip(&snap_zip, TEST_APP_ID, "Test", &device, &infos, &files, &hash).unwrap();

        let mut new_storage = HashMap::new();
        new_storage.insert(
            format!("deadstream:save-path:{TEST_APP_ID}"),
            dst_dir.to_string_lossy().into_owned(),
        );
        let (applied, pending) =
            extract_save_payload_zip(&snap_zip, TEST_APP_ID, "Test", "restore", &new_storage, &pending_dir).unwrap();
        assert_eq!(applied, 1);
        assert!(pending.is_none());
        assert!(gb_staged.join("account_name.txt").is_file());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_strip_path_prefix_ci_and_tokenize() {
        let gdir = Path::new("D:\\Games\\Bodycam");
        let sub = Path::new("d:/games/bodycam/Saved/SaveGames");
        assert_eq!(tokenize_custom_path(sub, Some(gdir)), "@GAMEROOT@/Saved/SaveGames");
        assert_eq!(tokenize_custom_path(gdir, Some(gdir)), "@GAMEROOT@");
    }

    #[test]
    fn test_prelaunch_nested_folder_creation_for_gameroot_and_custom_after_reinstall() {
        const TEST_APP_ID: u32 = 999_999_991;
        let base = std::env::temp_dir().join(format!("ds_prelaunch_dirs_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);

        // 1. Original install with PBZ-style nested saves under @GAMEROOT@ + nested @CUSTOM@ dir
        let old_game_dir = base.join("GameInstall");
        let old_save_dir = old_game_dir
            .join("ProjectPBZ")
            .join("Saved")
            .join("SaveGames")
            .join("Steam")
            .join("76561197960285355");
        let realtime_dir = old_save_dir.join("1RealTime");
        fs::create_dir_all(&realtime_dir).unwrap();
        fs::write(old_save_dir.join("PBZSaveGame.sav"), b"main-save-v1").unwrap();
        fs::write(realtime_dir.join("auto.sav"), b"auto-save-v1").unwrap();

        let pending_dir = base.join("pending");
        let mut storage = HashMap::new();
        storage.insert(
            format!("deadstream:save-path:{TEST_APP_ID}"),
            old_save_dir.to_string_lossy().into_owned(),
        );
        storage.insert(
            "deadstream:direct-games".to_string(),
            serde_json::json!([{
                "appId": TEST_APP_ID,
                "installPath": old_game_dir.to_string_lossy().into_owned(),
            }])
            .to_string(),
        );

        let (infos, files, hash) =
            scan_save_roots(&resolve_save_roots(TEST_APP_ID, &storage)).unwrap();
        let snap_zip = base.join("cloud_latest.zip");
        let device = DeviceIdentity {
            device_id: "d1".to_string(),
            device_name: "PC".to_string(),
        };
        write_save_payload_zip(&snap_zip, TEST_APP_ID, "PBZ", &device, &infos, &files, &hash).unwrap();

        // 2. Simulate full uninstall: delete GameInstall completely
        fs::remove_dir_all(&old_game_dir).unwrap();
        assert!(!old_game_dir.exists());

        // 3. Edge case A: auto-restore runs while GameInstall doesn't exist yet -> stages to pending
        let (applied_before_dir, pending_before_dir) = extract_save_payload_zip(
            &snap_zip,
            TEST_APP_ID,
            "PBZ",
            "auto-install",
            &storage,
            &pending_dir,
        )
        .unwrap();
        assert_eq!(applied_before_dir, 0);
        assert!(pending_before_dir.is_some());

        // 4. Edge case B: Game finishes reinstalling with EMPTY root folder (game hasn't launched yet,
        //    so ProjectPBZ/Saved/SaveGames/Steam/... does NOT exist yet!)
        fs::create_dir_all(&old_game_dir).unwrap();
        assert!(!old_save_dir.exists());

        let pending_zip = pending_dir.join(TEST_APP_ID.to_string()).join("latest.zip");
        let (applied_after_install, pending_after_install) = extract_save_payload_zip_filtered(
            &pending_zip,
            TEST_APP_ID,
            "PBZ",
            "pending-relink",
            &storage,
            &pending_dir,
            None,
        )
        .unwrap();
        assert_eq!(applied_after_install, 2);
        assert!(pending_after_install.is_none());
        assert_eq!(fs::read(old_save_dir.join("PBZSaveGame.sav")).unwrap(), b"main-save-v1");
        assert_eq!(fs::read(realtime_dir.join("auto.sav")).unwrap(), b"auto-save-v1");

        // 5. Edge case C: Also verify multi-level deleted @CUSTOM@ fallback creates all missing dirs
        let custom_nested = base.join("DeepCustom").join("ProfileA").join("Slot1");
        let resolved_custom = resolve_token_root_or_path(
            "@CUSTOM@/slot.dat",
            TEST_APP_ID + 1,
            &HashMap::new(),
            Some(&SnapshotManifest {
                app_id: TEST_APP_ID + 1,
                title: "CustomGame".to_string(),
                created_at: 1,
                device_id: "d1".to_string(),
                device_name: "PC".to_string(),
                files_hash: "h".to_string(),
                roots: vec![SnapshotRootRecord {
                    token: "@CUSTOM@".to_string(),
                    source_kind: "custom".to_string(),
                    original_path: custom_nested.to_string_lossy().into_owned(),
                    file_count: 1,
                    total_bytes: 10,
                }],
            }),
        );
        assert_eq!(resolved_custom, Some(custom_nested.join("slot.dat")));

        let _ = fs::remove_dir_all(&base);
    }
}
