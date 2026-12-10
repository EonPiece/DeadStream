use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use zip::ZipArchive;

use crate::{discover_steam_root, library_roots, steam_library_cover_url};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);
static CONFIGURED_REPOSITORIES: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
static BACKEND_API_URL: OnceLock<Mutex<String>> = OnceLock::new();
static GAME_DETAILS_CACHE: OnceLock<Mutex<HashMap<u32, CachedGameDetails>>> = OnceLock::new();
static SHARED_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static BST_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

pub fn shared_http_client() -> &'static reqwest::Client {
    SHARED_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent("DeadStream/0.1")
            .pool_idle_timeout(Some(Duration::from_secs(60)))
            .tcp_keepalive(Some(Duration::from_secs(30)))
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn bst_download_client() -> Result<&'static reqwest::Client, String> {
    if let Some(client) = BST_HTTP_CLIENT.get() {
        return Ok(client);
    }
    let mut default_headers = reqwest::header::HeaderMap::new();
    default_headers.insert(
        reqwest::header::REFERER,
        reqwest::header::HeaderValue::from_static("https://gofile.io/"),
    );
    default_headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static("*/*"),
    );
    let built = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
        .default_headers(default_headers)
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;
    Ok(BST_HTTP_CLIENT.get_or_init(|| built))
}

pub const DEFAULT_BACKEND_API_URL: &str = "https://deadstream-backend.unt1tletalks.workers.dev";
pub const MAX_ARCHIVE_DOWNLOAD_BYTES: u64 = 150 * 1024 * 1024; // 150 MB max download
pub const MAX_EXTRACT_ENTRIES: usize = 2000; // Max 2,000 files in ZIP
pub const MAX_SINGLE_FILE_BYTES: u64 = 50 * 1024 * 1024; // 50 MB max uncompressed per file
pub const MAX_TOTAL_EXTRACT_BYTES: u64 = 300 * 1024 * 1024; // 300 MB max total uncompressed
pub const GAME_DETAILS_CACHE_TTL_SECS: u64 = 60 * 60; // 1 hour cache for Steam details
const GAME_DETAILS_CACHE_LIMIT: usize = 512;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamInstallReceipt {
    pub success: bool,
    pub app_id: u32,
    pub repository_used: Option<String>,
    pub lua_files_copied: usize,
    pub manifest_files_copied: usize,
    pub backup_directory: Option<String>,
    pub message: String,
    #[serde(default)]
    pub is_placeholder: bool,
    #[serde(default)]
    pub placeholder_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFileInput {
    pub name: String,
    pub path: Option<String>,
    pub bytes: Option<Vec<u8>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportGameReceipt {
    pub success: bool,
    pub app_id: Option<u32>,
    pub game_title: Option<String>,
    pub lua_files_copied: usize,
    pub manifest_files_copied: usize,
    pub message: String,
    pub details: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportConflictInfo {
    pub has_conflict: bool,
    pub app_id: Option<u32>,
    pub game_title: Option<String>,
    pub conflicting_files: Vec<String>,
    pub is_game_installed: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BetterSteamToolsReceipt {
    pub success: bool,
    pub steam_root: String,
    pub files_copied: usize,
    pub stplugin_synced_to_lua: usize,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BetterSteamToolsMarker {
    pub version: Option<String>,
    pub remote_zip_sha: Option<String>,
    pub archive_sha256: Option<String>,
    pub open_steam_tool_sha256: Option<String>,
    pub dwmapi_sha256: Option<String>,
    pub xinput_sha256: Option<String>,
    pub installed_at_secs: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BetterSteamToolsStatus {
    pub steam_found: bool,
    pub is_installed: bool,
    pub needs_install: bool,
    pub update_available: bool,
    pub is_manual_install: bool,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub release_name: Option<String>,
    pub commit_message: Option<String>,
    pub remote_zip_sha: Option<String>,
    pub archive_sha256: Option<String>,
    pub size: Option<u64>,
    pub download_url: Option<String>,
    pub remote_reachable: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearSteamDownloadCacheReceipt {
    pub success: bool,
    pub items_cleared: usize,
    pub bytes_cleared: u64,
    pub libraries_cleared: usize,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamRepairReceipt {
    pub success: bool,
    pub app_id: u32,
    pub staging_cleared: bool,
    pub manifests_synced: usize,
    pub lua_synced: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LuaGameCardItem {
    pub app_id: u32,
    pub name: Option<String>,
    pub cover_art: Option<String>,
    pub header_art: Option<String>,
    pub is_local_art: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamGameDetails {
    pub app_id: u32,
    pub name: Option<String>,
    pub cover_art: Option<String>,
    pub header_art: Option<String>,
    pub is_local_cover: bool,
}

#[derive(Clone, Debug)]
struct CachedGameDetails {
    details: SteamGameDetails,
    cached_at: u64,
}

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn get_backend_api_url() -> String {
    let url_lock = BACKEND_API_URL.get_or_init(|| Mutex::new(DEFAULT_BACKEND_API_URL.to_string()));
    url_lock
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_else(|_| DEFAULT_BACKEND_API_URL.to_string())
}

pub fn set_backend_api_url(url: String) -> Result<String, String> {
    let url_lock = BACKEND_API_URL.get_or_init(|| Mutex::new(DEFAULT_BACKEND_API_URL.to_string()));
    let sanitized = url
        .trim()
        .trim_end_matches('/')
        .replace("deadsteam-backend.unt1tletalks.workers.dev", "deadstream-backend.unt1tletalks.workers.dev");
    let final_url = if sanitized.is_empty() {
        DEFAULT_BACKEND_API_URL.to_string()
    } else {
        if sanitized.chars().any(|c| c.is_control() || c == '"' || c == '\'' || c == '\\' || c.is_whitespace()) {
            return Err("Backend API URL contains invalid characters.".to_owned());
        }
        let parsed = reqwest::Url::parse(&sanitized)
            .map_err(|e| format!("Invalid backend API URL: {e}"))?;
        if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
            return Err("Backend API URL must be a valid http:// or https:// URL.".to_owned());
        }
        sanitized
    };
    let mut guard = url_lock
        .lock()
        .map_err(|e| format!("Failed to lock backend URL: {e}"))?;
    *guard = final_url;
    Ok(guard.clone())
}

static BETTER_STEAM_TOOLS_URL: OnceLock<Mutex<String>> = OnceLock::new();
pub const DEFAULT_BETTER_STEAM_TOOLS_URL: &str =
    "https://deadstream-backend.unt1tletalks.workers.dev/api/bettersteamtools";
pub const FALLBACK_BETTER_STEAM_TOOLS_URL: &str =
    "https://deadstream-backend.unt1tletalks.workers.dev/api/bettersteamtools";

pub fn get_better_steam_tools_url() -> String {
    let url_lock = BETTER_STEAM_TOOLS_URL.get_or_init(|| {
        Mutex::new(
            std::env::var("BETTER_STEAM_TOOLS_URL")
                .unwrap_or_else(|_| DEFAULT_BETTER_STEAM_TOOLS_URL.to_string()),
        )
    });
    url_lock
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_else(|_| DEFAULT_BETTER_STEAM_TOOLS_URL.to_string())
}

pub fn set_better_steam_tools_url(url: String) -> Result<String, String> {
    let trimmed = url.trim().to_string();
    let url_lock = BETTER_STEAM_TOOLS_URL
        .get_or_init(|| Mutex::new(DEFAULT_BETTER_STEAM_TOOLS_URL.to_string()));
    let mut guard = url_lock
        .lock()
        .map_err(|e| format!("Failed to lock BetterSteamTools URL: {e}"))?;
    *guard = trimmed.clone();
    Ok(trimmed)
}

pub fn get_configured_repositories_list() -> Vec<String> {
    let repo_lock = CONFIGURED_REPOSITORIES.get_or_init(|| {
        Mutex::new(vec![
            format!("{}/api/generate?id={{app_id}}", DEFAULT_BACKEND_API_URL),
            "https://steamtoolsapp.com/api/files/{app_id}/zip".to_string(),
            "steamtoolsapp/ManifestHub".to_string(),
        ])
    });
    repo_lock
        .lock()
        .map(|repos| repos.clone())
        .unwrap_or_else(|_| {
            vec![
                format!("{}/api/generate?id={{app_id}}", DEFAULT_BACKEND_API_URL),
                "https://steamtoolsapp.com/api/files/{app_id}/zip".to_string(),
                "steamtoolsapp/ManifestHub".to_string(),
            ]
        })
}

pub fn set_configured_repositories_list(repositories: Vec<String>) -> Result<Vec<String>, String> {
    let repo_lock = CONFIGURED_REPOSITORIES.get_or_init(|| Mutex::new(Vec::new()));
    let mut guard = repo_lock
        .lock()
        .map_err(|e| format!("Failed to lock repository configuration: {e}"))?;
    *guard = repositories
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    Ok(guard.clone())
}

pub fn resolve_steam_root(configured: Option<&str>) -> Result<PathBuf, String> {
    let detected_root = discover_steam_root();
    let requested_root = configured
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from);
    let root = requested_root
        .or(detected_root)
        .ok_or_else(|| "Could not find the configured Steam installation folder.".to_owned())?;
    let steam_root = root
        .canonicalize()
        .map_err(|error| format!("Could not access Steam folder {}: {error}", root.display()))?;

    #[cfg(target_os = "windows")]
    let is_valid_steam =
        steam_root.join("steamapps").is_dir() && steam_root.join("steam.exe").is_file();

    #[cfg(not(target_os = "windows"))]
    let is_valid_steam = steam_root.join("steamapps").is_dir();

    if !is_valid_steam {
        return Err(format!(
            "The configured folder '{}' is not a valid Steam installation (must contain steamapps and steam.exe).",
            steam_root.display()
        ));
    }
    Ok(steam_root)
}

pub fn build_zip_url(repo_or_url: &str, app_id: u32) -> String {
    let sanitized = repo_or_url.trim().replace(
        "deadsteam-backend.unt1tletalks.workers.dev",
        "deadstream-backend.unt1tletalks.workers.dev",
    );
    let trimmed = sanitized.as_str();
    if trimmed.contains("{app_id}") {
        return trimmed.replace("{app_id}", &app_id.to_string());
    }
    if trimmed.contains("{id}") {
        return trimmed.replace("{id}", &app_id.to_string());
    }
    if trimmed.contains("{branch}") {
        return trimmed.replace("{branch}", &app_id.to_string());
    }

    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        if !trimmed.contains("github.com") {
            if trimmed.contains("?id=") || trimmed.contains("&id=") {
                return trimmed.to_string();
            }
            let base = trimmed.trim_end_matches('/');
            if base.ends_with("/api/generate") || base.ends_with("/generate") {
                return format!("{base}?id={app_id}");
            }
            return format!("{base}/api/generate?id={app_id}");
        }
    }

    let slug = trimmed
        .trim_end_matches('/')
        .trim_end_matches(".git")
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_start_matches("github.com/");

    format!("https://github.com/{slug}/archive/refs/heads/{app_id}.zip")
}

fn create_random_temp_dir(app_id: u32) -> Result<TempDirGuard, String> {
    let now_nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let count = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir_name = format!("deadstream_{}_{:x}_{}", app_id, now_nanos, count);
    let temp_path = std::env::temp_dir().join(dir_name);
    fs::create_dir_all(&temp_path)
        .map_err(|e| format!("Could not create temporary extraction folder: {e}"))?;
    Ok(TempDirGuard(temp_path))
}

async fn download_zip_to_file(
    client: &reqwest::Client,
    url: &str,
    dest_path: &Path,
) -> Result<(), String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("HTTP status {}", response.status()));
    }

    if let Some(len) = response.content_length() {
        if len > MAX_ARCHIVE_DOWNLOAD_BYTES {
            return Err(format!(
                "Archive size ({len} bytes) exceeds maximum allowed download size of {} MB",
                MAX_ARCHIVE_DOWNLOAD_BYTES / (1024 * 1024)
            ));
        }
    }

    let mut dest_file = fs::File::create(dest_path)
        .map_err(|e| format!("Failed to create temporary download file: {e}"))?;

    let mut downloaded: u64 = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Download stream error: {e}"))?
    {
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > MAX_ARCHIVE_DOWNLOAD_BYTES {
            let _ = fs::remove_file(dest_path);
            return Err(format!(
                "Archive stream exceeded maximum allowed download size of {} MB",
                MAX_ARCHIVE_DOWNLOAD_BYTES / (1024 * 1024)
            ));
        }
        use std::io::Write;
        dest_file
            .write_all(&chunk)
            .map_err(|e| format!("Failed to write downloaded chunk: {e}"))?;
    }

    use std::io::Write;
    dest_file
        .flush()
        .map_err(|e| format!("Failed to flush downloaded file: {e}"))?;

    if downloaded == 0 {
        let _ = fs::remove_file(dest_path);
        return Err("Downloaded archive was empty (0 bytes)".to_owned());
    }

    Ok(())
}

pub fn compute_sha256(file_path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file = fs::File::open(file_path)
        .map_err(|e| format!("Could not open file for SHA-256 calculation: {e}"))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)
        .map_err(|e| format!("Failed to compute SHA-256: {e}"))?;
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn verify_archive_integrity(
    file_path: &Path,
    expected_sha256: Option<&str>,
) -> Result<String, String> {
    let actual_hash = compute_sha256(file_path)?;
    if let Some(expected) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        if !actual_hash.eq_ignore_ascii_case(expected) {
            return Err(format!(
                "Archive SHA-256 verification failed! Expected: {expected}, Computed: {actual_hash}"
            ));
        }
    }
    Ok(actual_hash)
}

fn extract_zip_to_dir(zip_path: &Path, target_dir: &Path) -> Result<(), String> {
    let file = fs::File::open(zip_path)
        .map_err(|e| format!("Failed to open ZIP archive for reading: {e}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("Failed to parse ZIP archive: {e}"))?;

    if archive.len() > MAX_EXTRACT_ENTRIES {
        return Err(format!(
            "Archive has too many entries ({}, max allowed is {})",
            archive.len(),
            MAX_EXTRACT_ENTRIES
        ));
    }

    let mut total_extracted: u64 = 0;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed to read ZIP entry {i}: {e}"))?;

        let Some(enclosed_path) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };

        let out_path = target_dir.join(&enclosed_path);
        if entry.is_dir() {
            fs::create_dir_all(&out_path)
                .map_err(|e| format!("Failed to create directory {}: {e}", out_path.display()))?;
        } else {
            if entry.size() > MAX_SINGLE_FILE_BYTES {
                return Err(format!(
                    "Entry '{}' exceeds single-file size limit ({} bytes, max {})",
                    enclosed_path.display(),
                    entry.size(),
                    MAX_SINGLE_FILE_BYTES
                ));
            }
            if total_extracted.saturating_add(entry.size()) > MAX_TOTAL_EXTRACT_BYTES {
                return Err(format!(
                    "Archive uncompressed size exceeds maximum limit of {} MB",
                    MAX_TOTAL_EXTRACT_BYTES / (1024 * 1024)
                ));
            }

            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
            }

            let mut out_file = fs::File::create(&out_path)
                .map_err(|e| format!("Failed to create file {}: {e}", out_path.display()))?;

            use std::io::Read;
            let mut limited_reader = (&mut entry).take(MAX_SINGLE_FILE_BYTES + 1);
            let written = std::io::copy(&mut limited_reader, &mut out_file)
                .map_err(|e| format!("Failed to write file {}: {e}", out_path.display()))?;

            if written > MAX_SINGLE_FILE_BYTES {
                return Err(format!(
                    "Entry '{}' decompressed to more than {} bytes",
                    out_path.display(),
                    MAX_SINGLE_FILE_BYTES
                ));
            }

            total_extracted = total_extracted.saturating_add(written);
            if total_extracted > MAX_TOTAL_EXTRACT_BYTES {
                return Err(format!(
                    "Archive total uncompressed data exceeded {} MB",
                    MAX_TOTAL_EXTRACT_BYTES / (1024 * 1024)
                ));
            }
        }
    }

    Ok(())
}

fn collect_extracted_files(dir: &Path, files: &mut Vec<PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect_extracted_files(&path, files);
            } else if path.is_file() {
                files.push(path);
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct FileCandidate {
    abs_path: PathBuf,
    filename: String,
    extension: String,
}

fn collect_and_validate_candidates(
    extracted_dir: &Path,
    app_id: u32,
    include_manifests: bool,
) -> Result<Vec<FileCandidate>, String> {
    let mut all_files = Vec::new();
    collect_extracted_files(extracted_dir, &mut all_files);

    let required_lua_name = format!("{app_id}.lua").to_ascii_lowercase();
    let public_lua_name = format!("{app_id}_public.lua").to_ascii_lowercase();
    let mut found_required_lua = false;
    let mut by_filename: HashMap<String, Vec<PathBuf>> = HashMap::new();

    for file_path in all_files {
        let Some(file_name) = file_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower_name = file_name.to_ascii_lowercase();
        let extension = file_path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if extension == "lua" {
            // Discard any numeric .lua that belongs to a different app ID
            if let Some(stem) = file_path.file_stem().and_then(|s| s.to_str()) {
                if let Ok(other_app_id) = stem.parse::<u32>() {
                    if other_app_id != app_id {
                        continue;
                    }
                }
            }

            // Normalize {app_id}_public.lua -> {app_id}.lua (supports direct SteamTools archives)
            let canonical_name = if lower_name == public_lua_name {
                required_lua_name.clone()
            } else {
                lower_name
            };

            if canonical_name == required_lua_name {
                found_required_lua = true;
            }

            by_filename
                .entry(canonical_name)
                .or_default()
                .push(file_path);
        } else if extension == "manifest" && include_manifests {
            by_filename.entry(lower_name).or_default().push(file_path);
        } else if lower_name == "key.vdf" {
            // SteamTools decryption keys file
            by_filename.entry(lower_name).or_default().push(file_path);
        }
    }

    // Concern 1 & 3: An install for app_id MUST contain the corresponding {app_id}.lua
    if !found_required_lua {
        return Err(format!(
            "Archive does not contain the required '{app_id}.lua' for App ID {app_id}."
        ));
    }

    let mut resolved_candidates = Vec::new();

    for (name_lower, paths) in by_filename {
        let chosen_path = if paths.len() == 1 {
            paths.into_iter().next().unwrap()
        } else {
            // Collision detected! Compare file contents
            let first_bytes = fs::read(&paths[0])
                .map_err(|e| format!("Failed to read {}: {e}", paths[0].display()))?;

            for other_path in &paths[1..] {
                let other_bytes = fs::read(other_path)
                    .map_err(|e| format!("Failed to read {}: {e}", other_path.display()))?;
                if first_bytes != other_bytes {
                    return Err(format!(
                        "Filename collision in archive for '{name_lower}': conflicting content in '{}' and '{}'",
                        paths[0].display(),
                        other_path.display()
                    ));
                }
            }
            // Identical contents: pick the one with shallowest depth
            paths
                .into_iter()
                .min_by_key(|p| p.components().count())
                .unwrap()
        };

        let raw_filename = chosen_path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();

        // Normalize {app_id}_public.lua -> {app_id}.lua
        let file_name = if raw_filename.to_ascii_lowercase() == public_lua_name {
            format!("{app_id}.lua")
        } else {
            raw_filename
        };

        let extension = chosen_path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        resolved_candidates.push(FileCandidate {
            abs_path: chosen_path,
            filename: file_name,
            extension,
        });
    }

    Ok(resolved_candidates)
}

pub fn is_package_placeholder(
    candidates: &[FileCandidate],
    extracted_dir: &Path,
) -> (bool, Option<String>) {
    let manifest_count = candidates.iter().filter(|c| c.extension == "manifest").count();

    let mut has_real_key = false;
    for candidate in candidates {
        if candidate.filename.eq_ignore_ascii_case("key.vdf") {
            if let Ok(content) = fs::read_to_string(&candidate.abs_path) {
                let mut keys = BTreeMap::new();
                parse_vdf_depot_keys(&content, &mut keys);
                for (_depot, key) in keys {
                    let is_dummy = key.starts_with("0000000000000000000000000000000000000000000000000000000000000000");
                    if !is_dummy && !key.trim().is_empty() {
                        has_real_key = true;
                        break;
                    }
                }
            }
        } else if candidate.extension == "lua" {
            if let Ok(content) = fs::read_to_string(&candidate.abs_path) {
                let mut keys = BTreeMap::new();
                extract_depot_keys_from_lua(&content, &mut keys);
                for (_depot, key) in keys {
                    let is_dummy = key.starts_with("0000000000000000000000000000000000000000000000000000000000000000");
                    if !is_dummy && !key.trim().is_empty() {
                        has_real_key = true;
                        break;
                    }
                }
            }
        }
    }

    let mut notice_warning = false;
    let mut all_extracted_files = Vec::new();
    collect_extracted_files(extracted_dir, &mut all_extracted_files);
    for path in all_extracted_files {
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if ext.eq_ignore_ascii_case("txt") || ext.eq_ignore_ascii_case("md") {
                if let Ok(text) = fs::read_to_string(&path) {
                    let lower = text.to_ascii_lowercase();
                    if lower.contains("not yet been verified")
                        || lower.contains("generic placeholder")
                        || lower.contains("default 000...000 key")
                    {
                        notice_warning = true;
                        break;
                    }
                }
            }
        }
    }

    if manifest_count == 0 && (!has_real_key || notice_warning) {
        let reason = if notice_warning {
            "This title has not yet been verified in the repository and contains generic placeholder files without depot manifests or decryption keys.".to_string()
        } else {
            "No depot manifests or valid decryption keys were found in this package.".to_string()
        };
        return (true, Some(reason));
    }

    (false, None)
}

struct CopyTarget {
    src: PathBuf,
    dest: PathBuf,
}

enum RollbackAction {
    DeleteCreated(PathBuf),
    RestoreBackup { dest: PathBuf, backup: PathBuf },
}

fn safe_remove_file(path: &Path) -> std::io::Result<()> {
    if let Ok(metadata) = fs::metadata(path) {
        let mut permissions = metadata.permissions();
        if permissions.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            let _ = fs::set_permissions(path, permissions);
        }
    }
    fs::remove_file(path)
}

struct RollbackGuard {
    actions: Vec<RollbackAction>,
    armed: bool,
}

impl RollbackGuard {
    fn new() -> Self {
        Self {
            actions: Vec::new(),
            armed: true,
        }
    }

    fn push(&mut self, action: RollbackAction) {
        self.actions.push(action);
    }

    fn disarm(&mut self) {
        self.armed = false;
    }

    fn rollback(&mut self) {
        if !self.armed {
            return;
        }
        for action in self.actions.iter().rev() {
            match action {
                RollbackAction::DeleteCreated(path) => {
                    if path.is_file() {
                        let _ = safe_remove_file(path);
                    }
                }
                RollbackAction::RestoreBackup { dest, backup } => {
                    if backup.is_file() {
                        if let Some(parent) = dest.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        if dest.is_file() {
                            let _ = safe_remove_file(dest);
                        }
                        let _ = fs::copy(backup, dest);
                    }
                }
            }
        }
        self.armed = false;
    }
}

impl Drop for RollbackGuard {
    fn drop(&mut self) {
        self.rollback();
    }
}

struct TransactionResult {
    lua_count: usize,
    manifest_count: usize,
    persistent_backup_dir: Option<PathBuf>,
    is_placeholder: bool,
    placeholder_reason: Option<String>,
}

pub fn purge_staging_cache_for_app(steam_root: &Path, app_id: u32) -> usize {
    let mut cleared_count = 0;
    let app_str = app_id.to_string();
    for root in library_roots(steam_root) {
        let app_downloading = root.join("steamapps").join("downloading").join(&app_str);
        if app_downloading.is_dir() {
            if fs::remove_dir_all(&app_downloading).is_ok() {
                cleared_count += 1;
            }
        }
        let app_temp = root.join("steamapps").join("temp").join(&app_str);
        if app_temp.is_dir() {
            if fs::remove_dir_all(&app_temp).is_ok() {
                cleared_count += 1;
            }
        }
        let patch_file = root.join("steamapps").join("downloading").join(format!("{app_id}.patch"));
        if patch_file.is_file() {
            let _ = fs::remove_file(patch_file);
        }
    }
    cleared_count
}

pub fn extract_vdf_quoted_value<'a>(trimmed_line: &'a str, key: &str) -> Option<&'a str> {
    let tokens: Vec<&str> = trimmed_line
        .split('"')
        .enumerate()
        .filter_map(|(i, s)| if i % 2 == 1 { Some(s) } else { None })
        .collect();
    if tokens.len() >= 2 && tokens[0].eq_ignore_ascii_case(key) {
        Some(tokens[1])
    } else {
        None
    }
}

pub fn clean_stale_appmanifest(steam_root: &Path, app_id: u32) -> usize {
    let mut removed = 0;
    for root in library_roots(steam_root) {
        let steamapps = root.join("steamapps");
        let acf_path = steamapps.join(format!("appmanifest_{app_id}.acf"));
        if acf_path.is_file() {
            if let Ok(acf_content) = fs::read_to_string(&acf_path) {
                let is_fully_installed = acf_content.contains("\"StateFlags\"\t\t\"4\"")
                    || acf_content.contains("\"StateFlags\" \"4\"")
                    || acf_content.contains("\"StateFlags\"\t\"4\"");
                if is_fully_installed {
                    continue;
                }

                // Check if installdir exists and has actual content (preserving spaces inside quoted folder names)
                let mut has_common_files = false;
                for line in acf_content.lines() {
                    let trimmed = line.trim();
                    if let Some(clean_name) = extract_vdf_quoted_value(trimmed, "installdir") {
                        if !clean_name.is_empty() {
                            let game_common = steamapps.join("common").join(clean_name);
                            if game_common.is_dir() {
                                if let Ok(entries) = fs::read_dir(&game_common) {
                                    if entries.flatten().next().is_some() {
                                        has_common_files = true;
                                    }
                                }
                            }
                        }
                    }
                }

                // Only remove if it has NO installed game files in common
                if !has_common_files {
                    if fs::remove_file(&acf_path).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }
    removed
}


pub fn ensure_opensteamtool_manifest_config(steam_root: &Path) -> Result<(), String> {
    if !steam_root.is_dir() {
        return Ok(());
    }

    // 1. Deploy opensteamtool.toml to Steam root directing manifest code lookups to steamrun
    let toml_path = steam_root.join("opensteamtool.toml");
    let toml_content = r#"# OpenSteamTool configuration generated by DeadStream
[log]
level = "info"

[manifest]
url = "steamrun"
"#;
    let _ = fs::write(&toml_path, toml_content);

    // 2. Deploy manifest.lua with multi-mirror fallback (steam.run -> wudrm -> DeadStream backend proxy)
    let backend_url = get_backend_api_url();
    let escaped_base = backend_url
        .trim_end_matches('/')
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace(['\r', '\n'], "");
    let backend_proxy_url = format!("{escaped_base}/api/manifest/code/");

    let lua_script = format!(
        r#"-- OpenSteamTool manifest request code resolution with multi-endpoint fallback
-- Generated by DeadStream

function fetch_manifest_code(gid)
  if not gid or gid == "" then return nil end

  -- 1. Try manifest.steam.run (JSON: {{"content":"<code_digits>"}})
  local body, st = http_get("https://manifest.steam.run/api/manifest/" .. tostring(gid))
  if st == 200 and body then
    local code = body:match('"content"%s*:%s*"?(%d+)"?')
    if code and code ~= "" then
      return code
    end
  end

  -- 2. Try gmrc.wudrm.com (plain-text uint64 digit string)
  local body2, st2 = http_get("http://gmrc.wudrm.com/manifest/" .. tostring(gid))
  if st2 == 200 and body2 then
    local code = body2:match("(%d+)")
    if code and code ~= "" then
      return code
    end
  end

  -- 3. Try DeadStream local backend proxy fallback
  local body3, st3 = http_get("{}" .. tostring(gid))
  if st3 == 200 and body3 then
    local code = body3:match("(%d+)")
    if code and code ~= "" then
      return code
    end
  end

  return nil
end

function fetch_manifest_code_ex(app_id, depot_id, gid)
  return fetch_manifest_code(gid)
end
"#,
        backend_proxy_url
    );

    let lua_dir = steam_root.join("config").join("lua");
    let stplugin_dir = steam_root.join("config").join("stplug-in");
    let _ = fs::create_dir_all(&lua_dir);
    let _ = fs::create_dir_all(&stplugin_dir);

    let _ = fs::write(lua_dir.join("manifest.lua"), &lua_script);
    let _ = fs::write(stplugin_dir.join("manifest.lua"), &lua_script);

    Ok(())
}

pub fn purge_colliding_steam_dlls(steam_root: &Path) -> Vec<String> {
    let mut removed = Vec::new();
    let colliding_files = [
        "dwmapi.dll",
        "dwmapi.ini",
        "dwmapi.exp",
        "dwmapi.lib",
        "OpenSteamTool.dll",
        "xinput1_4.dll",
        "SteamDaddy.dll",
    ];

    for file in colliding_files {
        let p = steam_root.join(file);
        if p.is_file() {
            if fs::remove_file(&p).is_ok() {
                removed.push(file.to_string());
            }
        }
    }

    let colliding_dirs = ["OpenSteamTool", "steampatch"];
    for dir in colliding_dirs {
        let p = steam_root.join(dir);
        if p.is_dir() {
            let _ = fs::remove_dir_all(&p);
            removed.push(dir.to_string());
        }
    }

    removed
}

fn recursive_remove_and_count(path: &Path) -> (usize, u64) {
    let mut files_count = 0usize;
    let mut bytes = 0u64;

    if path.is_file() || path.is_symlink() {
        bytes += path.metadata().map(|m| m.len()).unwrap_or(0);
        if fs::remove_file(path).is_ok() {
            files_count += 1;
        }
    } else if path.is_dir() {
        fn walk_calc(dir: &Path, count: &mut usize, bytes: &mut u64) {
            if let Ok(entries) = fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        walk_calc(&p, count, bytes);
                    } else {
                        *bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
                        *count += 1;
                    }
                }
            }
        }
        walk_calc(path, &mut files_count, &mut bytes);
        let _ = fs::remove_dir_all(path);
    }

    (files_count, bytes)
}

fn format_cache_bytes(bytes: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = KB * 1024;
    const GB: u64 = MB * 1024;

    if bytes >= GB {
        format!("{:.2} GB", bytes as f64 / GB as f64)
    } else if bytes >= MB {
        format!("{:.1} MB", bytes as f64 / MB as f64)
    } else if bytes >= KB {
        format!("{:.0} KB", bytes as f64 / KB as f64)
    } else {
        format!("{bytes} B")
    }
}

pub fn clear_steam_download_cache_core(steam_root: &Path) -> ClearSteamDownloadCacheReceipt {
    let mut items_cleared = 0usize;
    let mut bytes_cleared = 0u64;
    let mut libraries_count = 0usize;

    let roots = library_roots(steam_root);
    for root in &roots {
        let steamapps = root.join("steamapps");
        if !steamapps.is_dir() {
            continue;
        }
        libraries_count += 1;

        // 1. Clear contents inside steamapps/downloading/*
        let downloading_dir = steamapps.join("downloading");
        if downloading_dir.is_dir() {
            if let Ok(entries) = fs::read_dir(&downloading_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let (count, bytes) = recursive_remove_and_count(&path);
                    items_cleared += count;
                    bytes_cleared += bytes;
                }
            }
        }

        // 2. Clear contents inside steamapps/temp/*
        let temp_dir = steamapps.join("temp");
        if temp_dir.is_dir() {
            if let Ok(entries) = fs::read_dir(&temp_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let (count, bytes) = recursive_remove_and_count(&path);
                    items_cleared += count;
                    bytes_cleared += bytes;
                }
            }
        }

        // 3. Clear contents inside steamapps/workshop/downloads/* and workshop/temp/*
        let workshop_dir = steamapps.join("workshop");
        if workshop_dir.is_dir() {
            let workshop_downloads = workshop_dir.join("downloads");
            if workshop_downloads.is_dir() {
                if let Ok(entries) = fs::read_dir(&workshop_downloads) {
                    for entry in entries.flatten() {
                        let (count, bytes) = recursive_remove_and_count(&entry.path());
                        items_cleared += count;
                        bytes_cleared += bytes;
                    }
                }
            }
            let workshop_temp = workshop_dir.join("temp");
            if workshop_temp.is_dir() {
                if let Ok(entries) = fs::read_dir(&workshop_temp) {
                    for entry in entries.flatten() {
                        let (count, bytes) = recursive_remove_and_count(&entry.path());
                        items_cleared += count;
                        bytes_cleared += bytes;
                    }
                }
            }
        }

        // 4. Clear temporary patch / download artifacts directly in steamapps
        if let Ok(entries) = fs::read_dir(&steamapps) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                        let ext_lower = ext.to_lowercase();
                        if ext_lower == "patch" || ext_lower == "download" || ext_lower == "staged" {
                            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                            if fs::remove_file(&path).is_ok() {
                                items_cleared += 1;
                                bytes_cleared += size;
                            }
                        }
                    }
                }
            }
        }
    }

    // 5. Clear <steam_root>/package/tmp/*
    let package_tmp = steam_root.join("package").join("tmp");
    if package_tmp.is_dir() {
        if let Ok(entries) = fs::read_dir(&package_tmp) {
            for entry in entries.flatten() {
                let (count, bytes) = recursive_remove_and_count(&entry.path());
                items_cleared += count;
                bytes_cleared += bytes;
            }
        }
    }

    // 6. Clear <steam_root>/appcache/httpcache/*
    let httpcache_dir = steam_root.join("appcache").join("httpcache");
    if httpcache_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&httpcache_dir) {
            for entry in entries.flatten() {
                let (count, bytes) = recursive_remove_and_count(&entry.path());
                items_cleared += count;
                bytes_cleared += bytes;
            }
        }
    }

    let formatted_bytes = format_cache_bytes(bytes_cleared);
    let message = if items_cleared > 0 {
        format!(
            "Steam download cache cleared: removed {items_cleared} item(s) ({formatted_bytes}) across {libraries_count} library folder(s)."
        )
    } else {
        format!(
            "Steam download cache is already clean across {libraries_count} library folder(s)."
        )
    };

    ClearSteamDownloadCacheReceipt {
        success: true,
        items_cleared,
        bytes_cleared,
        libraries_cleared: libraries_count,
        message,
    }
}

pub fn clear_steam_download_cache_impl(
    steam_folder: Option<String>,
) -> Result<ClearSteamDownloadCacheReceipt, String> {
    let steam_root = resolve_steam_root(steam_folder.as_deref())?;

    // 1. Arm Steam's official FlushConfig trigger in the Windows registry (HKCU\Software\Valve\Steam\FlushConfig = 1)
    // This is the exact mechanism executed by Steam's own Settings > Downloads > "Clear Cache" button
    // (Settings.ClearDownloadCache in SteamUI.dll), which tells Steam's startup engine (DeleteSteamCacheFilesIfNecessary)
    // to cleanly purge download chunks, reset depot staging, and rebuild appcache without UI prompts or browser dialogs.
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey_with_flags(r"Software\Valve\Steam", KEY_SET_VALUE) {
            let _ = key.set_value("FlushConfig", &1u32);
        }
    }

    // 2. If Steam is running, request graceful exit
    let was_running = is_steam_running();
    if was_running {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let steam_exe = steam_root.join("steam.exe");
            if steam_exe.is_file() {
                let mut cmd = std::process::Command::new(&steam_exe);
                cmd.arg("-shutdown");
                cmd.creation_flags(CREATE_NO_WINDOW);
                let _ = cmd.output();
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = std::process::Command::new("steam").arg("-shutdown").output();
        }

        // Wait up to 6 seconds for Steam and its web helpers to exit cleanly
        let start = std::time::Instant::now();
        while is_steam_running() && start.elapsed() < std::time::Duration::from_secs(6) {
            std::thread::sleep(std::time::Duration::from_millis(250));
        }

        // Force terminate any lingering processes with CREATE_NO_WINDOW if not closed
        if is_steam_running() {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                let mut cmd1 = std::process::Command::new("taskkill");
                cmd1.args(["/F", "/IM", "steamwebhelper.exe", "/T"]);
                cmd1.creation_flags(CREATE_NO_WINDOW);
                let _ = cmd1.output();

                let mut cmd2 = std::process::Command::new("taskkill");
                cmd2.args(["/F", "/IM", "steam.exe", "/T"]);
                cmd2.creation_flags(CREATE_NO_WINDOW);
                let _ = cmd2.output();
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
        }
    }

    // 3. Perform download cache clearing directly on disk
    let mut receipt = clear_steam_download_cache_core(&steam_root);

    // 4. Ensure FlushConfig = 1 is firmly set in registry before Steam boots
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey_with_flags(r"Software\Valve\Steam", KEY_SET_VALUE) {
            let _ = key.set_value("FlushConfig", &1u32);
        }
    }

    // 5. Restart or launch Steam cleanly without any console windows or invalid flags
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let steam_exe = steam_root.join("steam.exe");
        if steam_exe.is_file() {
            let mut cmd = std::process::Command::new(&steam_exe);
            cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd.spawn();
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("steam").spawn();
    }

    receipt.message = if was_running {
        format!(
            "Steam download cache cleared ({}). Steam was restarted.",
            format_cache_bytes(receipt.bytes_cleared)
        )
    } else {
        format!(
            "Steam download cache cleared ({}). Steam was started.",
            format_cache_bytes(receipt.bytes_cleared)
        )
    };

    Ok(receipt)
}

pub fn extract_depot_keys_from_lua(content: &str, keys: &mut BTreeMap<String, String>) {
    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("--") {
            continue;
        }

        // Collect quoted string literals and strip any inline `--` comment outside quotes
        let mut quoted_strings = Vec::new();
        let mut code_chars = String::with_capacity(raw_line.len());
        let mut in_quote = false;
        let mut quote_char = '"';
        let mut current_str = String::new();
        let mut chars = raw_line.chars().peekable();

        while let Some(c) = chars.next() {
            if in_quote {
                code_chars.push(c);
                if c == quote_char {
                    quoted_strings.push(current_str.clone());
                    current_str.clear();
                    in_quote = false;
                } else {
                    current_str.push(c);
                }
            } else if c == '-' && chars.peek() == Some(&'-') {
                break;
            } else if c == '"' || c == '\'' {
                in_quote = true;
                quote_char = c;
                code_chars.push(c);
            } else {
                code_chars.push(c);
            }
        }
        let line = code_chars.as_str();

        // Find any 64-character hex key in quotes
        let hex_key = quoted_strings.into_iter().find(|s| {
            s.len() == 64
                && s.chars().all(|c| c.is_ascii_hexdigit())
                && !s.chars().all(|c| c == '0')
        });

        let Some(key) = hex_key else {
            continue;
        };

        let mut found_depot_id = None;

        // Try extracting first numeric argument from function call (e.g. addappid(3768761, ...) or setDepotKey(...))
        if let Some(open_paren) = line.find('(') {
            let after_paren = &line[open_paren + 1..];
            let end_arg = after_paren.find([',', ')']).unwrap_or(after_paren.len());
            let first_arg = after_paren[..end_arg].trim().trim_matches(|c| c == '"' || c == '\'');
            if !first_arg.is_empty() && first_arg.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(id) = first_arg.parse::<u32>() {
                    if id > 0 {
                        found_depot_id = Some(id.to_string());
                    }
                }
            }
        }

        // Fallback: search for bracketed index ["3768761"] or [3768761]
        if found_depot_id.is_none() {
            if let Some(open_bracket) = line.find('[') {
                let after_bracket = &line[open_bracket + 1..];
                if let Some(close_bracket) = after_bracket.find(']') {
                    let inside = after_bracket[..close_bracket].trim().trim_matches(|c| c == '"' || c == '\'');
                    if !inside.is_empty() && inside.chars().all(|c| c.is_ascii_digit()) {
                        if let Ok(id) = inside.parse::<u32>() {
                            if id > 0 {
                                found_depot_id = Some(id.to_string());
                            }
                        }
                    }
                }
            }
        }

        if let Some(depot_id) = found_depot_id {
            keys.insert(depot_id, key.to_ascii_lowercase());
        }
    }
}

pub fn extract_game_title_from_lua(content: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        // Look for comments starting with --
        if let Some(comment_pos) = trimmed.find("--") {
            let comment_text = trimmed[comment_pos + 2..].trim();
            let lower = comment_text.to_ascii_lowercase();

            // Skip DLC names or common generic download headers
            if lower.starts_with("dlcname")
                || lower.starts_with("dlc name")
                || lower.starts_with("dlc:")
                || lower.starts_with("share depot")
                || lower.starts_with("shared depot")
                || lower.starts_with("downloaded using")
                || lower.starts_with("original file")
            {
                continue;
            }

            let prefixes = [
                "gamename",
                "game name",
                "game:",
                "mainappid",
                "main app id",
                "main app",
                "title:",
                "title",
            ];

            for prefix in prefixes {
                if lower.starts_with(prefix) {
                    let remainder = comment_text[prefix.len()..].trim();
                    let clean = remainder
                        .trim_start_matches(|c| c == ':' || c == '=' || c == '-' || c == ' ')
                        .trim();
                    if !clean.is_empty() && !clean.chars().all(|c| c.is_ascii_digit()) {
                        return Some(clean.to_string());
                    }
                }
            }
        }
    }
    None
}

pub fn parse_vdf_depot_keys(content: &str, keys: &mut BTreeMap<String, String>) {
    let mut current_depot: Option<String> = None;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('"') {
            let tokens: Vec<&str> = trimmed
                .split('"')
                .enumerate()
                .filter_map(|(i, s)| if i % 2 == 1 { Some(s) } else { None })
                .collect();
            if tokens.len() == 1 {
                let first = tokens[0];
                if first != "depots" && first.chars().all(|c| c.is_ascii_digit()) {
                    current_depot = Some(first.to_string());
                }
            } else if tokens.len() >= 2 {
                if tokens[0].eq_ignore_ascii_case("DecryptionKey") {
                    if let Some(depot_id) = current_depot.take() {
                        let key = tokens[1].to_string();
                        let is_dummy = key.starts_with("0000000000000000000000000000000000000000000000000000000000000000");
                        if !is_dummy || !keys.contains_key(&depot_id) {
                            keys.insert(depot_id, key);
                        }
                    }
                }
            }
        }
    }
}

pub fn merge_depot_keys_into_vdf(
    dest_path: &Path,
    incoming_keys: &BTreeMap<String, String>,
) -> Result<(), String> {
    if incoming_keys.is_empty() {
        return Ok(());
    }

    let mut keys: BTreeMap<String, String> = BTreeMap::new();

    if dest_path.is_file() {
        if let Ok(content) = fs::read_to_string(dest_path) {
            parse_vdf_depot_keys(&content, &mut keys);
        }
    }

    for (depot_id, key) in incoming_keys {
        let is_dummy = key.starts_with("0000000000000000000000000000000000000000000000000000000000000000");
        if !is_dummy && !key.trim().is_empty() {
            keys.insert(depot_id.clone(), key.clone());
        }
    }

    let mut output = String::from("\"depots\"\n{\n");
    for (depot_id, key) in keys {
        output.push_str(&format!(
            "    \"{depot_id}\"\n    {{\n        \"DecryptionKey\" \"{key}\"\n    }}\n"
        ));
    }
    output.push_str("}\n");

    if let Some(parent) = dest_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(dest_path, output).map_err(|e| format!("Failed to write merged key.vdf: {e}"))?;
    Ok(())
}

pub fn merge_key_vdf_files(dest_path: &Path, incoming_path: &Path) -> Result<(), String> {
    let mut keys: BTreeMap<String, String> = BTreeMap::new();

    if dest_path.is_file() {
        if let Ok(content) = fs::read_to_string(dest_path) {
            parse_vdf_depot_keys(&content, &mut keys);
        }
    }

    if incoming_path.is_file() {
        if let Ok(content) = fs::read_to_string(incoming_path) {
            parse_vdf_depot_keys(&content, &mut keys);
        }
    }

    let mut output = String::from("\"depots\"\n{\n");
    for (depot_id, key) in keys {
        output.push_str(&format!(
            "    \"{depot_id}\"\n    {{\n        \"DecryptionKey\" \"{key}\"\n    }}\n"
        ));
    }
    output.push_str("}\n");

    if let Some(parent) = dest_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(dest_path, output).map_err(|e| format!("Failed to write merged key.vdf: {e}"))?;
    Ok(())
}

pub fn auto_sync_depotcache_manifests(steam_root: &Path, library_roots: &[PathBuf]) -> usize {
    let config_depotcache = steam_root.join("config").join("depotcache");
    let root_depotcache = steam_root.join("depotcache");
    let mut synced_count = 0;

    let _ = fs::create_dir_all(&root_depotcache);

    // Synchronize and merge key.vdf between config/stplug-in, config/lua, and config
    let st_key = steam_root.join("config").join("stplug-in").join("key.vdf");
    let lua_key = steam_root.join("config").join("lua").join("key.vdf");
    let config_key = steam_root.join("config").join("key.vdf");

    // Scan all .lua files in config/stplug-in and config/lua to extract any embedded depot decryption keys!
    let mut extracted_lua_keys = BTreeMap::new();
    let stplugin_dir = steam_root.join("config").join("stplug-in");
    let lua_dir = steam_root.join("config").join("lua");

    for dir in [&stplugin_dir, &lua_dir] {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("lua")) {
                    if let Ok(content) = fs::read_to_string(&path) {
                        extract_depot_keys_from_lua(&content, &mut extracted_lua_keys);
                    }
                }
            }
        }
    }

    if !extracted_lua_keys.is_empty() {
        let _ = merge_depot_keys_into_vdf(&st_key, &extracted_lua_keys);
        let _ = merge_depot_keys_into_vdf(&lua_key, &extracted_lua_keys);
        let _ = merge_depot_keys_into_vdf(&config_key, &extracted_lua_keys);
    }

    if st_key.is_file() && lua_key.is_file() {
        let _ = merge_key_vdf_files(&st_key, &lua_key);
        let _ = fs::copy(&st_key, &lua_key);
    } else if st_key.is_file() && !lua_key.is_file() {
        let _ = fs::copy(&st_key, &lua_key);
    } else if !st_key.is_file() && lua_key.is_file() {
        let _ = fs::copy(&lua_key, &st_key);
    }

    if st_key.is_file() {
        let _ = merge_key_vdf_files(&config_key, &st_key);
    }

    // 1. Gather all manifests in config/depotcache and mirror to root depotcache
    if let Ok(entries) = fs::read_dir(&config_depotcache) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(file_name) = path.file_name() {
                    let dest = root_depotcache.join(file_name);
                    if !dest.is_file() {
                        if fs::copy(&path, &dest).is_ok() {
                            synced_count += 1;
                        }
                    }
                    // Also mirror to secondary library depotcache folders
                    for lib in library_roots {
                        if lib != steam_root {
                            let lib_depotcache = lib.join("depotcache");
                            let lib_steamapps_depotcache = lib.join("steamapps").join("depotcache");
                            if lib_depotcache.is_dir() && !lib_depotcache.join(file_name).is_file() {
                                let _ = fs::copy(&path, lib_depotcache.join(file_name));
                            }
                            if lib_steamapps_depotcache.is_dir() && !lib_steamapps_depotcache.join(file_name).is_file() {
                                let _ = fs::copy(&path, lib_steamapps_depotcache.join(file_name));
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Also reverse sync from root_depotcache to config/depotcache
    if let Ok(entries) = fs::read_dir(&root_depotcache) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(file_name) = path.file_name() {
                    let dest = config_depotcache.join(file_name);
                    if !dest.is_file() {
                        if fs::copy(&path, &dest).is_ok() {
                            synced_count += 1;
                        }
                    }
                }
            }
        }
    }

    synced_count
}

fn all_depotcache_dirs(steam_root: &Path, all_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut dirs = vec![
        steam_root.join("config").join("depotcache"),
        steam_root.join("depotcache"),
    ];
    for root in all_roots {
        if root != steam_root {
            dirs.push(root.join("depotcache"));
            dirs.push(root.join("steamapps").join("depotcache"));
        }
    }
    dirs
}

fn find_stale_depot_manifests(depot_dirs: &[PathBuf], incoming_manifest_names: &[String]) -> Vec<PathBuf> {
    let mut incoming_lower = HashSet::new();
    let mut depot_prefixes = Vec::new();
    for name in incoming_manifest_names {
        let lower = name.to_ascii_lowercase();
        incoming_lower.insert(lower.clone());
        if let Some(depot_id) = lower.split('_').next().filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit())) {
            let prefix = format!("{depot_id}_");
            if !depot_prefixes.contains(&prefix) {
                depot_prefixes.push(prefix);
            }
        }
    }
    if depot_prefixes.is_empty() {
        return Vec::new();
    }

    let mut stale = Vec::new();
    for dir in depot_dirs {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".manifest")
                && !incoming_lower.contains(&lower)
                && depot_prefixes.iter().any(|prefix| lower.starts_with(prefix))
            {
                stale.push(path);
            }
        }
    }
    stale
}

fn execute_transactional_install(
    candidates: &[FileCandidate],
    app_id: u32,
    steam_root: &Path,
    stplugin_dir: &Path,
    lua_dir: &Path,
    config_depotcache: &Path,
    root_depotcache: &Path,
    include_manifests: bool,
    temp_dir: &Path,
) -> Result<TransactionResult, String> {
    let mut targets = Vec::new();
    let mut key_vdf_sources = Vec::new();
    let mut lua_count = 0;
    let mut manifest_count = 0;
    let all_roots = library_roots(steam_root);

    for candidate in candidates {
        if candidate.extension == "lua" {
            targets.push(CopyTarget {
                src: candidate.abs_path.clone(),
                dest: stplugin_dir.join(&candidate.filename),
            });
            targets.push(CopyTarget {
                src: candidate.abs_path.clone(),
                dest: lua_dir.join(&candidate.filename),
            });
            lua_count += 1;
        } else if candidate.extension == "manifest" && include_manifests {
            targets.push(CopyTarget {
                src: candidate.abs_path.clone(),
                dest: config_depotcache.join(&candidate.filename),
            });
            targets.push(CopyTarget {
                src: candidate.abs_path.clone(),
                dest: root_depotcache.join(&candidate.filename),
            });
            for extra_root in &all_roots {
                if extra_root != steam_root {
                    let extra_depotcache = extra_root.join("depotcache");
                    if extra_depotcache.is_dir() || fs::create_dir_all(&extra_depotcache).is_ok() {
                        targets.push(CopyTarget {
                            src: candidate.abs_path.clone(),
                            dest: extra_depotcache.join(&candidate.filename),
                        });
                    }
                    let extra_steamapps_depotcache = extra_root.join("steamapps").join("depotcache");
                    if extra_steamapps_depotcache.is_dir() || fs::create_dir_all(&extra_steamapps_depotcache).is_ok() {
                        targets.push(CopyTarget {
                            src: candidate.abs_path.clone(),
                            dest: extra_steamapps_depotcache.join(&candidate.filename),
                        });
                    }
                }
            }
            manifest_count += 1;
        } else if candidate.filename.eq_ignore_ascii_case("key.vdf") {
            // Collect key.vdf for non-destructive key merging (never overwrite entire dictionary!)
            key_vdf_sources.push(candidate.abs_path.clone());
        }
    }

    let mut incoming_manifest_names = Vec::new();
    for candidate in candidates {
        if candidate.extension == "manifest" && include_manifests {
            incoming_manifest_names.push(candidate.filename.clone());
        }
    }
    let depot_dirs = all_depotcache_dirs(steam_root, &all_roots);
    let stale_manifests = if include_manifests && !incoming_manifest_names.is_empty() {
        find_stale_depot_manifests(&depot_dirs, &incoming_manifest_names)
    } else {
        Vec::new()
    };

    if targets.is_empty() && key_vdf_sources.is_empty() {
        return Ok(TransactionResult {
            lua_count: 0,
            manifest_count: 0,
            persistent_backup_dir: None,
            is_placeholder: false,
            placeholder_reason: None,
        });
    }

    // Temporary rollback backup directory inside the temp folder
    let rollback_dir = temp_dir.join("rollback_backup");
    fs::create_dir_all(&rollback_dir)
        .map_err(|e| format!("Could not create rollback backup directory: {e}"))?;

    // Concern 4: Persistent backup directory under Steam config to preserve overwritten user files
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let persistent_backup_dir = steam_root
        .join("config")
        .join("deadstream-backups")
        .join(format!("{app_id}_{timestamp}"));

    let mut persistent_backup_needed = false;
    let mut rollback_log: Vec<RollbackAction> = Vec::new();

    // Prepare backups for any existing destination files before modifying
    for (idx, target) in targets.iter().enumerate() {
        if target.dest.is_file() {
            // Backup for rollback
            let rollback_file = rollback_dir.join(format!("rollback_{idx}.tmp"));
            fs::copy(&target.dest, &rollback_file).map_err(|e| {
                format!(
                    "Failed to create rollback backup for {}: {e}",
                    target.dest.display()
                )
            })?;
            rollback_log.push(RollbackAction::RestoreBackup {
                dest: target.dest.clone(),
                backup: rollback_file,
            });

            // Backup for user persistence
            if !persistent_backup_needed {
                fs::create_dir_all(&persistent_backup_dir).map_err(|e| {
                    format!(
                        "Failed to create persistent backup directory {}: {e}",
                        persistent_backup_dir.display()
                    )
                })?;
                persistent_backup_needed = true;
            }

            if let Some(filename) = target.dest.file_name() {
                let persistent_dest =
                    persistent_backup_dir.join(format!("{idx}_{}", filename.to_string_lossy()));
                let _ = fs::copy(&target.dest, persistent_dest);
            }
        } else {
            rollback_log.push(RollbackAction::DeleteCreated(target.dest.clone()));
        }
    }

    // Back up and remove older manifest versions for the depots being updated
    for (stale_idx, stale_path) in stale_manifests.iter().enumerate() {
        if stale_path.is_file() {
            let rollback_file = rollback_dir.join(format!("stale_manifest_{stale_idx}.tmp"));
            fs::copy(stale_path, &rollback_file).map_err(|e| {
                format!(
                    "Failed to back up older manifest {}: {e}",
                    stale_path.display()
                )
            })?;
            rollback_log.push(RollbackAction::RestoreBackup {
                dest: stale_path.clone(),
                backup: rollback_file,
            });
            if !persistent_backup_needed {
                fs::create_dir_all(&persistent_backup_dir).map_err(|e| {
                    format!(
                        "Failed to create persistent backup directory {}: {e}",
                        persistent_backup_dir.display()
                    )
                })?;
                persistent_backup_needed = true;
            }
            if let Some(filename) = stale_path.file_name() {
                let persistent_dest = persistent_backup_dir
                    .join(format!("stale_{stale_idx}_{}", filename.to_string_lossy()));
                let _ = fs::copy(stale_path, persistent_dest);
            }
            let _ = safe_remove_file(stale_path);
        }
    }

    // Execute all copies
    let mut copy_error: Option<String> = None;
    for target in &targets {
        if let Err(e) = fs::copy(&target.src, &target.dest) {
            copy_error = Some(format!(
                "Failed copying {} to {}: {e}",
                target.src.display(),
                target.dest.display()
            ));
            break;
        }
    }

    // If an error occurred, perform complete rollback!
    if let Some(err) = copy_error {
        for action in rollback_log.into_iter().rev() {
            match action {
                RollbackAction::DeleteCreated(path) => {
                    if path.is_file() {
                        let _ = fs::remove_file(&path);
                    }
                }
                RollbackAction::RestoreBackup { dest, backup } => {
                    if backup.is_file() {
                        let _ = fs::copy(&backup, &dest);
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&rollback_dir);
        if persistent_backup_needed {
            let _ = fs::remove_dir_all(&persistent_backup_dir);
        }
        return Err(format!(
            "Installation failed (all changes rolled back): {err}"
        ));
    }

    // Success: clean up temporary rollback dir
    let _ = fs::remove_dir_all(&rollback_dir);

    // Merge incoming key.vdf files safely without wiping existing decryption keys
    for key_src in &key_vdf_sources {
        let st_dest = stplugin_dir.join("key.vdf");
        let lua_dest = lua_dir.join("key.vdf");
        let config_dest = steam_root.join("config").join("key.vdf");
        merge_key_vdf_files(&st_dest, key_src)?;
        merge_key_vdf_files(&lua_dest, key_src)?;
        merge_key_vdf_files(&config_dest, key_src)?;
    }

    let mut lua_depot_keys = BTreeMap::new();
    for candidate in candidates {
        if candidate.extension == "lua" {
            if let Ok(content) = fs::read_to_string(&candidate.abs_path) {
                extract_depot_keys_from_lua(&content, &mut lua_depot_keys);
            }
        }
    }
    if !lua_depot_keys.is_empty() {
        let st_dest = stplugin_dir.join("key.vdf");
        let lua_dest = lua_dir.join("key.vdf");
        let config_dest = steam_root.join("config").join("key.vdf");
        merge_depot_keys_into_vdf(&st_dest, &lua_depot_keys)?;
        merge_depot_keys_into_vdf(&lua_dest, &lua_depot_keys)?;
        merge_depot_keys_into_vdf(&config_dest, &lua_depot_keys)?;
    }

    if app_id != 0 {
        mark_app_as_deadstream_installed(steam_root, app_id, "zip_install");
    }

    Ok(TransactionResult {
        lua_count,
        manifest_count,
        persistent_backup_dir: if persistent_backup_needed {
            Some(persistent_backup_dir)
        } else {
            None
        },
        is_placeholder: false,
        placeholder_reason: None,
    })
}

pub fn mark_app_as_deadstream_installed(steam_root: &Path, app_id: u32, source_tag: &str) {
    let json_path = steam_root.join("config").join("deadstream_installed_apps.json");
    let mut map: serde_json::Map<String, serde_json::Value> = if json_path.is_file() {
        fs::read_to_string(&json_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    } else {
        serde_json::Map::new()
    };

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut entry = serde_json::Map::new();
    entry.insert("source".to_string(), serde_json::Value::String(source_tag.to_string()));
    entry.insert("installedAt".to_string(), serde_json::Value::Number(timestamp.into()));

    map.insert(app_id.to_string(), serde_json::Value::Object(entry));

    if let Ok(serialized) = serde_json::to_string_pretty(&map) {
        if let Some(parent) = json_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(&json_path, serialized);
    }
}

pub fn unmark_app_as_deadstream_installed(steam_root: &Path, app_id: u32) {
    let app_str = app_id.to_string();
    let json_path = steam_root.join("config").join("deadstream_installed_apps.json");
    if json_path.is_file() {
        if let Ok(content) = fs::read_to_string(&json_path) {
            if let Ok(mut map) = serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&content) {
                if map.remove(&app_str).is_some() {
                    if map.is_empty() {
                        let _ = fs::remove_file(&json_path);
                    } else if let Ok(serialized) = serde_json::to_string_pretty(&map) {
                        let _ = fs::write(&json_path, serialized);
                    }
                }
            }
        }
    }

    let prefix = format!("{app_id}_");
    for folder_name in ["deadstream-backups", "deadsteam-backups"] {
        let backup_dir = steam_root.join("config").join(folder_name);
        if let Ok(entries) = fs::read_dir(&backup_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name == app_str || name.starts_with(&prefix) {
                    let path = entry.path();
                    if path.is_dir() {
                        let _ = fs::remove_dir_all(&path);
                    } else if path.is_file() {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }
}

pub fn is_app_installed_by_deadstream(steam_root: &Path, app_id: u32) -> bool {
    let json_path = steam_root.join("config").join("deadstream_installed_apps.json");
    if json_path.is_file() {
        if let Ok(content) = fs::read_to_string(&json_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                if val.get(app_id.to_string()).is_some() {
                    return true;
                }
            }
        }
    }

    // Historical fallback: check deadstream-backups and deadsteam-backups directories
    let backup_dirs = [
        steam_root.join("config").join("deadstream-backups"),
        steam_root.join("config").join("deadsteam-backups"),
    ];
    let prefix = format!("{app_id}_");
    for b_dir in &backup_dirs {
        if let Ok(entries) = fs::read_dir(b_dir) {
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with(&prefix) {
                    return true;
                }
            }
        }
    }
    false
}

pub fn find_local_cover_art(steam_root: &Path, app_id: u32) -> Option<PathBuf> {
    let appcache_dir = steam_root
        .join("appcache")
        .join("librarycache")
        .join(app_id.to_string());
    let flat_dir = steam_root.join("appcache").join("librarycache");

    let candidates = [
        appcache_dir.join("library_600x900.jpg"),
        appcache_dir.join("library_600x900_2x.jpg"),
        flat_dir.join(format!("{app_id}_library_600x900.jpg")),
        flat_dir.join(format!("{app_id}_library_600x900_2x.jpg")),
        appcache_dir.join("library_header.jpg"),
        appcache_dir.join("header.jpg"),
        flat_dir.join(format!("{app_id}_header.jpg")),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

pub fn find_local_header_art(steam_root: &Path, app_id: u32) -> Option<PathBuf> {
    let appcache_dir = steam_root
        .join("appcache")
        .join("librarycache")
        .join(app_id.to_string());
    let flat_dir = steam_root.join("appcache").join("librarycache");

    let candidates = [
        appcache_dir.join("library_header.jpg"),
        appcache_dir.join("header.jpg"),
        flat_dir.join(format!("{app_id}_library_header.jpg")),
        flat_dir.join(format!("{app_id}_header.jpg")),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

pub async fn install_steam_game_impl(
    app_id: u32,
    steam_folder: Option<String>,
    include_manifests: Option<bool>,
    repositories: Option<Vec<String>>,
    backend_url: Option<String>,
    allow_placeholder: Option<bool>,
) -> Result<SteamInstallReceipt, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }

    let steam_root = resolve_steam_root(steam_folder.as_deref())?;
    let include_manifests = include_manifests.unwrap_or(true);

    // Automatically purge broken / partial download staging cache from previous attempts
    // to prevent corrupted chunk state and "Content Encrypted" errors on fresh install
    let _ = purge_staging_cache_for_app(&steam_root, app_id);
    let _ = clean_stale_appmanifest(&steam_root, app_id);
    let _ = ensure_opensteamtool_manifest_config(&steam_root);

    // 1. Prepare folders:
    //    - <Steam folder>\config\stplug-in\
    //    - <Steam folder>\config\lua\
    //    - If manifests enabled: <Steam folder>\config\depotcache\ and <Steam folder>\depotcache\
    let stplugin_dir = steam_root.join("config").join("stplug-in");
    let lua_dir = steam_root.join("config").join("lua");
    fs::create_dir_all(&stplugin_dir)
        .map_err(|e| format!("Could not prepare folder {}: {e}", stplugin_dir.display()))?;
    fs::create_dir_all(&lua_dir)
        .map_err(|e| format!("Could not prepare folder {}: {e}", lua_dir.display()))?;

    let config_depotcache = steam_root.join("config").join("depotcache");
    let root_depotcache = steam_root.join("depotcache");
    if include_manifests {
        fs::create_dir_all(&config_depotcache).map_err(|e| {
            format!(
                "Could not prepare folder {}: {e}",
                config_depotcache.display()
            )
        })?;
        fs::create_dir_all(&root_depotcache).map_err(|e| {
            format!(
                "Could not prepare folder {}: {e}",
                root_depotcache.display()
            )
        })?;
    }

    // Assemble deduplicated list of sources by resolved URL:
    // If backend_url is passed, try {backend_url}/api/generate?id={app_id} first!
    let mut sources_to_try = Vec::new();
    let mut seen_urls = HashSet::new();

    let configured_backend = backend_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(get_backend_api_url);

    let push_unique_source = |candidate: String, list: &mut Vec<String>, seen: &mut HashSet<String>| {
        let resolved = build_zip_url(&candidate, app_id);
        if seen.insert(resolved) {
            list.push(candidate);
        }
    };

    push_unique_source(configured_backend, &mut sources_to_try, &mut seen_urls);

    match repositories {
        Some(repos) if !repos.is_empty() => {
            for repo in repos {
                push_unique_source(repo, &mut sources_to_try, &mut seen_urls);
            }
        }
        _ => {
            for default_source in get_configured_repositories_list() {
                push_unique_source(default_source, &mut sources_to_try, &mut seen_urls);
            }
        }
    }

    let mut default_headers = reqwest::header::HeaderMap::new();
    default_headers.insert(
        reqwest::header::REFERER,
        reqwest::header::HeaderValue::from_static("https://steamtoolsapp.com/"),
    );
    default_headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static("application/zip,application/octet-stream,*/*"),
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .default_headers(default_headers)
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let mut last_error = String::new();

    // 2. Try configured sources in order
    for source in &sources_to_try {
        let zip_url = build_zip_url(source, app_id);

        let temp_dir = match create_random_temp_dir(app_id) {
            Ok(dir) => dir,
            Err(err) => {
                last_error = err;
                continue;
            }
        };
        let temp_zip_path = temp_dir.path().join("archive.zip");

        // Download bounded ZIP stream to temporary file
        if let Err(err) = download_zip_to_file(&client, &zip_url, &temp_zip_path).await {
            last_error = format!("Source '{source}' download error: {err}");
            continue;
        }

        // Offload extraction, candidate validation, and transactional copy to spawn_blocking
        let steam_root_c = steam_root.clone();
        let stplugin_dir_c = stplugin_dir.clone();
        let lua_dir_c = lua_dir.clone();
        let config_depotcache_c = config_depotcache.clone();
        let root_depotcache_c = root_depotcache.clone();
        let temp_dir_c = temp_dir.path().to_path_buf();
        let temp_zip_path_c = temp_zip_path.clone();

        let install_result =
            tauri::async_runtime::spawn_blocking(move || -> Result<TransactionResult, String> {
                let extract_dir = temp_dir_c.join("extracted");
                fs::create_dir_all(&extract_dir)
                    .map_err(|e| format!("Failed to create extraction folder: {e}"))?;

                // Extract with size and entry limits
                extract_zip_to_dir(&temp_zip_path_c, &extract_dir)?;

                // Concern 1 & 3: Collect candidates, ensure {app_id}.lua exists, and detect/resolve collisions
                let candidates =
                    collect_and_validate_candidates(&extract_dir, app_id, include_manifests)?;

                // Safeguard: Check if package is an unverified placeholder lacking manifests/keys
                let (is_placeholder, placeholder_reason) =
                    is_package_placeholder(&candidates, &extract_dir);

                if is_placeholder && !allow_placeholder.unwrap_or(false) {
                    return Ok(TransactionResult {
                        lua_count: 0,
                        manifest_count: 0,
                        persistent_backup_dir: None,
                        is_placeholder: true,
                        placeholder_reason,
                    });
                }

                // Concern 4: Execute transactional install with persistent backup of overwritten files & rollback
                let mut tx_result = execute_transactional_install(
                    &candidates,
                    app_id,
                    &steam_root_c,
                    &stplugin_dir_c,
                    &lua_dir_c,
                    &config_depotcache_c,
                    &root_depotcache_c,
                    include_manifests,
                    &temp_dir_c,
                )?;
                tx_result.is_placeholder = is_placeholder;
                tx_result.placeholder_reason = placeholder_reason;

                Ok(tx_result)
            })
            .await
            .map_err(|e| format!("Installation worker thread failed: {e}"))?;

        match install_result {
            Ok(tx) if tx.is_placeholder && !allow_placeholder.unwrap_or(false) => {
                return Ok(SteamInstallReceipt {
                    success: false,
                    app_id,
                    repository_used: Some(source.clone()),
                    lua_files_copied: 0,
                    manifest_files_copied: 0,
                    backup_directory: None,
                    message: "Game package is an unverified placeholder".to_string(),
                    is_placeholder: true,
                    placeholder_reason: tx.placeholder_reason,
                });
            }
            Ok(tx) if tx.lua_count > 0 => {
                let backup_msg = match &tx.persistent_backup_dir {
                    Some(dir) => format!(" Previous files backed up to '{}'.", dir.display()),
                    None => String::new(),
                };

                // Flush cached appinfo so Steam reads the newly installed manifests/Lua metadata
                let _ = fs::remove_file(steam_root.join("appcache").join("appinfo.vdf"));
                mark_app_as_deadstream_installed(&steam_root, app_id, "store_install");

                return Ok(SteamInstallReceipt {
                    success: true,
                    app_id,
                    repository_used: Some(source.clone()),
                    lua_files_copied: tx.lua_count,
                    manifest_files_copied: tx.manifest_count,
                    backup_directory: tx.persistent_backup_dir.map(|p| p.to_string_lossy().into_owned()),
                    message: format!(
                        "Successfully installed from {source}: {} Lua file(s), {} manifest(s).{backup_msg}",
                        tx.lua_count, tx.manifest_count
                    ),
                    is_placeholder: tx.is_placeholder,
                    placeholder_reason: tx.placeholder_reason,
                });
            }
            Ok(_) => {
                last_error =
                    format!("Source '{source}' contained no valid files for App ID {app_id}.");
            }
            Err(err) => {
                last_error = format!("Source '{source}' processing failed: {err}");
            }
        }
    }

    Err(if last_error.is_empty() {
        format!("No suitable files found for App ID {app_id} in configured sources.")
    } else {
        format!("Installation failed for App ID {app_id}: {last_error}")
    })
}

pub fn try_close_steam(steam_root: &Path) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let steam_exe = steam_root.join("steam.exe");
        if steam_exe.is_file() {
            let mut cmd = std::process::Command::new(&steam_exe);
            cmd.arg("-shutdown");
            cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd.output();
        }

        // Wait up to 5 seconds for Steam and its web helpers to exit gracefully
        let start = std::time::Instant::now();
        while is_steam_running() && start.elapsed() < std::time::Duration::from_secs(5) {
            std::thread::sleep(std::time::Duration::from_millis(250));
        }

        // If any steam or webhelper process is still lingering after 5 seconds, force terminate them
        if is_steam_running() {
            let mut cmd1 = std::process::Command::new("taskkill");
            cmd1.args(["/F", "/IM", "steam.exe", "/T"]);
            cmd1.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd1.output();

            let mut cmd2 = std::process::Command::new("taskkill");
            cmd2.args(["/F", "/IM", "steamwebhelper.exe", "/T"]);
            cmd2.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd2.output();

            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("pkill").arg("steam").output();
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
}

pub fn is_steam_running() -> bool {
    #[cfg(target_os = "windows")]
    {
        crate::game_runtime::is_any_process_running(&["steam.exe", "steamwebhelper.exe"])
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(output) = std::process::Command::new("pgrep").arg("steam").output() {
            return !output.stdout.is_empty();
        }
        false
    }
}

#[allow(dead_code)]
pub fn try_launch_steam(steam_root: &Path) {
    #[cfg(target_os = "windows")]
    {
        let steam_exe = steam_root.join("steam.exe");
        if steam_exe.is_file() {
            use std::os::windows::process::CommandExt;
            let mut cmd = std::process::Command::new(&steam_exe);
            cmd.arg("steam://flushconfig");
            cmd.creation_flags(0x08000000);
            let _ = cmd.spawn();
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("steam")
            .arg("steam://flushconfig")
            .spawn();
    }
}

#[allow(dead_code)]
pub fn copy_dir_all_overwrite(src: &Path, dst: &Path) -> Result<usize, String> {
    let mut files_copied = 0;
    let mut stack = vec![src.to_path_buf()];
    while let Some(current) = stack.pop() {
        let entries = fs::read_dir(&current)
            .map_err(|e| format!("Failed to read directory {}: {e}", current.display()))?;
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(rel) = path.strip_prefix(src) else {
                continue;
            };
            let target_path = dst.join(rel);
            if path.is_dir() {
                fs::create_dir_all(&target_path).map_err(|e| {
                    format!("Failed to create directory {}: {e}", target_path.display())
                })?;
                stack.push(path);
            } else if path.is_file() {
                if let Some(parent) = target_path.parent() {
                    fs::create_dir_all(parent).map_err(|e| {
                        format!(
                            "Failed to create parent directory {}: {e}",
                            parent.display()
                        )
                    })?;
                }
                fs::copy(&path, &target_path).map_err(|e| {
                    format!(
                        "Failed to copy {} to {}: {e}",
                        path.display(),
                        target_path.display()
                    )
                })?;
                files_copied += 1;
            }
        }
    }
    Ok(files_copied)
}

fn copy_dir_all_with_rollback(
    src: &Path,
    dst: &Path,
    rollback_dir: &Path,
    guard: &mut RollbackGuard,
    backup_counter: &mut usize,
) -> Result<usize, String> {
    let mut files_copied = 0;
    let mut stack = vec![src.to_path_buf()];
    while let Some(current) = stack.pop() {
        let entries = fs::read_dir(&current)
            .map_err(|e| format!("Failed to read directory {}: {e}", current.display()))?;
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(rel) = path.strip_prefix(src) else {
                continue;
            };
            let target_path = dst.join(rel);
            if path.is_dir() {
                fs::create_dir_all(&target_path).map_err(|e| {
                    format!("Failed to create directory {}: {e}", target_path.display())
                })?;
                stack.push(path);
            } else if path.is_file() {
                if let Some(parent) = target_path.parent() {
                    fs::create_dir_all(parent).map_err(|e| {
                        format!(
                            "Failed to create parent directory {}: {e}",
                            parent.display()
                        )
                    })?;
                }
                if target_path.is_file() {
                    let backup_file =
                        rollback_dir.join(format!("backup_copy_{}.tmp", *backup_counter));
                    *backup_counter += 1;
                    fs::copy(&target_path, &backup_file).map_err(|e| {
                        format!("Failed to create backup for {}: {e}", target_path.display())
                    })?;
                    guard.push(RollbackAction::RestoreBackup {
                        dest: target_path.clone(),
                        backup: backup_file,
                    });
                } else {
                    guard.push(RollbackAction::DeleteCreated(target_path.clone()));
                }

                fs::copy(&path, &target_path).map_err(|e| {
                    format!(
                        "Failed to copy {} to {}: {e}",
                        path.display(),
                        target_path.display()
                    )
                })?;
                files_copied += 1;
            }
        }
    }
    Ok(files_copied)
}

const BETTER_STEAM_TOOLS_MARKER_FILE: &str = ".deadstream_bettersteamtools.json";

fn better_steam_tools_marker_path(steam_root: &Path) -> PathBuf {
    steam_root.join("config").join(BETTER_STEAM_TOOLS_MARKER_FILE)
}

fn read_better_steam_tools_marker(steam_root: &Path) -> Option<BetterSteamToolsMarker> {
    let raw = fs::read_to_string(better_steam_tools_marker_path(steam_root)).ok()?;
    serde_json::from_str::<BetterSteamToolsMarker>(&raw).ok()
}

fn write_better_steam_tools_marker(steam_root: &Path, marker: &BetterSteamToolsMarker) {
    let config_dir = steam_root.join("config");
    if fs::create_dir_all(&config_dir).is_err() {
        return;
    }
    if let Ok(serialized) = serde_json::to_string_pretty(marker) {
        let _ = fs::write(better_steam_tools_marker_path(steam_root), serialized);
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteBetterSteamToolsLatest {
    #[serde(default)]
    success: bool,
    version: Option<String>,
    release_name: Option<String>,
    zip_sha: Option<String>,
    archive_sha256: Option<String>,
    size: Option<u64>,
    commit_message: Option<String>,
    #[serde(default)]
    dll_hashes: HashMap<String, String>,
}

fn hashes_match(left: Option<&str>, right: Option<&str>) -> bool {
    match (left, right) {
        (Some(a), Some(b)) => {
            let a = a.trim();
            let b = b.trim();
            !a.is_empty() && a.eq_ignore_ascii_case(b)
        }
        _ => false,
    }
}

fn evaluate_better_steam_tools_status(
    steam_root: &Path,
    remote: Option<(&RemoteBetterSteamToolsLatest, &str)>,
) -> BetterSteamToolsStatus {
    let ost_path = steam_root.join("OpenSteamTool.dll");
    let dwm_path = steam_root.join("dwmapi.dll");
    let xinput_path = steam_root.join("xinput1_4.dll");

    let has_ost = ost_path.is_file();
    let has_dwm = dwm_path.is_file();
    let has_xinput = xinput_path.is_file();
    let has_loader = has_dwm || has_xinput;
    let is_installed = has_ost;
    let needs_install = !has_ost && !has_loader;

    let marker = read_better_steam_tools_marker(steam_root);
    let is_manual_install = has_ost && marker.is_none();

    let local_ost_sha = if has_ost { compute_sha256(&ost_path).ok() } else { None };
    let local_dwm_sha = if has_dwm { compute_sha256(&dwm_path).ok() } else { None };
    let local_xinput_sha = if has_xinput { compute_sha256(&xinput_path).ok() } else { None };

    let Some((remote_info, base_api_url)) = remote else {
        return BetterSteamToolsStatus {
            steam_found: true,
            is_installed,
            needs_install,
            update_available: false,
            is_manual_install,
            current_version: marker.as_ref().and_then(|m| m.version.clone()),
            latest_version: None,
            release_name: None,
            commit_message: None,
            remote_zip_sha: None,
            archive_sha256: None,
            size: None,
            download_url: None,
            remote_reachable: false,
        };
    };

    let clean_base = base_api_url.trim().trim_end_matches('/');
    let download_url = match remote_info.zip_sha.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(sha) => Some(format!("{clean_base}/api/bettersteamtools?v={sha}")),
        None => Some(format!("{clean_base}/api/bettersteamtools")),
    };

    let remote_ost_sha = remote_info.dll_hashes.get("OpenSteamTool.dll").map(String::as_str);
    let remote_dwm_sha = remote_info.dll_hashes.get("dwmapi.dll").map(String::as_str);
    let remote_xinput_sha = remote_info.dll_hashes.get("xinput1_4.dll").map(String::as_str);

    let ost_matches = hashes_match(local_ost_sha.as_deref(), remote_ost_sha);
    let loader_matches = (has_dwm && hashes_match(local_dwm_sha.as_deref(), remote_dwm_sha))
        || (has_xinput && hashes_match(local_xinput_sha.as_deref(), remote_xinput_sha));

    let dlls_verified_current = if remote_ost_sha.is_some() {
        has_ost && has_loader && ost_matches && loader_matches
    } else {
        let marker_zip_matches = marker
            .as_ref()
            .is_some_and(|m| hashes_match(m.remote_zip_sha.as_deref(), remote_info.zip_sha.as_deref()));
        let marker_archive_matches = marker
            .as_ref()
            .is_some_and(|m| hashes_match(m.archive_sha256.as_deref(), remote_info.archive_sha256.as_deref()));
        has_ost && has_loader && (marker_zip_matches || marker_archive_matches)
    };

    let mut current_version = marker.as_ref().and_then(|m| m.version.clone());

    if dlls_verified_current {
        // Automatically record/sync marker for manual installs or version-tagged updates
        let marker_needs_sync = marker.as_ref().map_or(true, |m| {
            !hashes_match(m.remote_zip_sha.as_deref(), remote_info.zip_sha.as_deref())
                || m.version != remote_info.version
        });
        if marker_needs_sync {
            let now_secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            write_better_steam_tools_marker(
                steam_root,
                &BetterSteamToolsMarker {
                    version: remote_info.version.clone(),
                    remote_zip_sha: remote_info.zip_sha.clone(),
                    archive_sha256: remote_info.archive_sha256.clone(),
                    open_steam_tool_sha256: local_ost_sha,
                    dwmapi_sha256: local_dwm_sha,
                    xinput_sha256: local_xinput_sha,
                    installed_at_secs: marker.as_ref().map(|m| m.installed_at_secs).unwrap_or(now_secs),
                },
            );
        }
        current_version = remote_info.version.clone().or(current_version);
    }

    let update_available = if needs_install {
        false
    } else if has_ost {
        !dlls_verified_current
    } else {
        // Partial hook DLL without OpenSteamTool.dll: treat as needing repair/update
        true
    };

    BetterSteamToolsStatus {
        steam_found: true,
        is_installed: has_ost || has_loader,
        needs_install,
        update_available,
        is_manual_install,
        current_version,
        latest_version: remote_info.version.clone(),
        release_name: remote_info.release_name.clone(),
        commit_message: remote_info.commit_message.clone(),
        remote_zip_sha: remote_info.zip_sha.clone(),
        archive_sha256: remote_info.archive_sha256.clone(),
        size: remote_info.size,
        download_url,
        remote_reachable: true,
    }
}

pub async fn check_better_steam_tools_status_impl(
    steam_folder: Option<String>,
    backend_url: Option<String>,
) -> Result<BetterSteamToolsStatus, String> {
    let Ok(steam_root) = resolve_steam_root(steam_folder.as_deref()) else {
        return Ok(BetterSteamToolsStatus {
            steam_found: false,
            is_installed: false,
            needs_install: false,
            update_available: false,
            is_manual_install: false,
            current_version: None,
            latest_version: None,
            release_name: None,
            commit_message: None,
            remote_zip_sha: None,
            archive_sha256: None,
            size: None,
            download_url: None,
            remote_reachable: false,
        });
    };

    let configured_base = backend_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.trim_end_matches('/').replace(
                "deadsteam-backend.unt1tletalks.workers.dev",
                "deadstream-backend.unt1tletalks.workers.dev",
            )
        })
        .unwrap_or_else(get_backend_api_url);

    let client = shared_http_client();
    let mut remote_result: Option<(RemoteBetterSteamToolsLatest, String)> = None;

    let mut candidate_bases = vec![configured_base.clone()];
    if configured_base != DEFAULT_BACKEND_API_URL {
        candidate_bases.push(DEFAULT_BACKEND_API_URL.to_owned());
    }

    for base in candidate_bases {
        let clean = base.trim_end_matches('/');
        let endpoint = format!("{clean}/api/bettersteamtools/latest");
        if let Ok(resp) = client.get(&endpoint).send().await {
            if resp.status().is_success() {
                if let Ok(parsed) = resp.json::<RemoteBetterSteamToolsLatest>().await {
                    if parsed.success {
                        remote_result = Some((parsed, clean.to_owned()));
                        break;
                    }
                }
            }
        }
    }

    Ok(tauri::async_runtime::spawn_blocking(move || {
        evaluate_better_steam_tools_status(
            &steam_root,
            remote_result.as_ref().map(|(info, base)| (info, base.as_str())),
        )
    })
    .await
    .map_err(|e| format!("Failed checking BetterSteamTools status: {e}"))?)
}

pub fn should_install_better_steam_tools(status: &BetterSteamToolsStatus) -> bool {
    status.steam_found && (status.needs_install || status.update_available)
}

pub async fn install_better_steam_tools_if_needed_impl(
    steam_folder: Option<String>,
    zip_url: Option<String>,
) -> Result<BetterSteamToolsReceipt, String> {
    let explicit_url = zip_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(String::from);

    if let Some(url) = explicit_url {
        return install_better_steam_tools_impl(steam_folder, Some(url), None).await;
    }

    let status = check_better_steam_tools_status_impl(steam_folder.clone(), None).await?;
    if !status.steam_found {
        return Err("Steam installation folder not found.".to_owned());
    }

    if !should_install_better_steam_tools(&status) {
        let steam_root = resolve_steam_root(steam_folder.as_deref())?;
        return Ok(BetterSteamToolsReceipt {
            success: true,
            steam_root: steam_root.to_string_lossy().into_owned(),
            files_copied: 0,
            stplugin_synced_to_lua: 0,
            message: "BetterSteamTools is already up to date.".to_owned(),
        });
    }

    install_better_steam_tools_with_metadata_impl(
        steam_folder,
        status.download_url,
        status.archive_sha256,
        status.latest_version,
        status.remote_zip_sha,
    )
    .await
}

pub async fn install_better_steam_tools_impl(
    steam_folder: Option<String>,
    zip_url: Option<String>,
    expected_sha256: Option<String>,
) -> Result<BetterSteamToolsReceipt, String> {
    install_better_steam_tools_with_metadata_impl(steam_folder, zip_url, expected_sha256, None, None)
        .await
}

pub async fn install_better_steam_tools_with_metadata_impl(
    steam_folder: Option<String>,
    zip_url: Option<String>,
    expected_sha256: Option<String>,
    version: Option<String>,
    remote_zip_sha: Option<String>,
) -> Result<BetterSteamToolsReceipt, String> {
    let steam_root = resolve_steam_root(steam_folder.as_deref())?;

    let effective_url = zip_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(String::from)
        .unwrap_or_else(get_better_steam_tools_url);

    if effective_url.is_empty() {
        return Err(
            "BetterSteamTools download URL is not configured. Please provide a download URL."
                .to_owned(),
        );
    }

    let steam_root_prep = steam_root.clone();
    let (cache_receipt, temp_install_dir, rollback_dir, mut guard) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        // 1. The installer tries to close Steam.
        try_close_steam(&steam_root_prep);

        // Automatically purge Steam download cache when reinstalling BetterSteamTools
        let cache_receipt = clear_steam_download_cache_core(&steam_root_prep);

        // Setup temporary installation and rollback backup directories
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let count = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let temp_install_dir =
            std::env::temp_dir().join(format!("bettersteamtools-install-{}-{}", timestamp, count));
        fs::create_dir_all(&temp_install_dir).map_err(|e| {
            format!(
                "Could not create temporary installation folder {}: {e}",
                temp_install_dir.display()
            )
        })?;

        let rollback_dir = temp_install_dir.join("rollback_backup");
        fs::create_dir_all(&rollback_dir).map_err(|e| {
            format!(
                "Could not create rollback backup directory {}: {e}",
                rollback_dir.display()
            )
        })?;

        let mut guard = RollbackGuard::new();

        // 2. Backup & delete <Steam>\steam.cfg and <Steam>\hid.dll if they exist
        let steam_cfg = steam_root_prep.join("steam.cfg");
        if steam_cfg.is_file() {
            let steam_cfg_bak = rollback_dir.join("steam.cfg.bak");
            fs::copy(&steam_cfg, &steam_cfg_bak)
                .map_err(|e| format!("Failed to create backup for {}: {e}", steam_cfg.display()))?;
            guard.push(RollbackAction::RestoreBackup {
                dest: steam_cfg.clone(),
                backup: steam_cfg_bak,
            });
            let _ = safe_remove_file(&steam_cfg);
        }

        let hid_dll = steam_root_prep.join("hid.dll");
        if hid_dll.is_file() {
            let hid_dll_bak = rollback_dir.join("hid.dll.bak");
            fs::copy(&hid_dll, &hid_dll_bak)
                .map_err(|e| format!("Failed to create backup for {}: {e}", hid_dll.display()))?;
            guard.push(RollbackAction::RestoreBackup {
                dest: hid_dll.clone(),
                backup: hid_dll_bak,
            });
            let _ = safe_remove_file(&hid_dll);
        }

        // Back up and purge any colliding hook files from other plugins (e.g. OpenSteamTool, SteamDaddy, xinput)
        let colliding_files = [
            "dwmapi.dll",
            "dwmapi.ini",
            "dwmapi.exp",
            "dwmapi.lib",
            "OpenSteamTool.dll",
            "xinput1_4.dll",
            "SteamDaddy.dll",
        ];
        for file in colliding_files {
            let p = steam_root_prep.join(file);
            if p.is_file() {
                let bak = rollback_dir.join(format!("{file}.bak"));
                if fs::copy(&p, &bak).is_ok() {
                    guard.push(RollbackAction::RestoreBackup {
                        dest: p.clone(),
                        backup: bak,
                    });
                }
            }
        }
        let _ = purge_colliding_steam_dlls(&steam_root_prep);

        Ok((cache_receipt, temp_install_dir, rollback_dir, guard))
    })
    .await
    .map_err(|e| format!("BetterSteamTools preflight task failed: {e}"))??;

    // 3. Download the ZIP into the temporary folder
    let temp_zip_path = temp_install_dir.join("bettersteamtools.zip");
    let temp_extract_dir = temp_install_dir.join("extracted");

    let download_result = if effective_url.starts_with("http://")
        || effective_url.starts_with("https://")
    {
        let client = bst_download_client()?;

        let primary_result = download_zip_to_file(client, &effective_url, &temp_zip_path).await;
        if primary_result.is_err() {
            // Try backend URL /api/bettersteamtools
            let backend_candidate = format!("{}/api/bettersteamtools", get_backend_api_url());
            if backend_candidate != effective_url {
                if let Ok(()) = download_zip_to_file(client, &backend_candidate, &temp_zip_path).await {
                    Ok(())
                } else if FALLBACK_BETTER_STEAM_TOOLS_URL != effective_url {
                    download_zip_to_file(client, FALLBACK_BETTER_STEAM_TOOLS_URL, &temp_zip_path).await
                } else {
                    primary_result
                }
            } else if FALLBACK_BETTER_STEAM_TOOLS_URL != effective_url {
                download_zip_to_file(client, FALLBACK_BETTER_STEAM_TOOLS_URL, &temp_zip_path).await
            } else {
                primary_result
            }
        } else {
            primary_result
        }
    } else {
        let local_path_str = effective_url
            .strip_prefix("file://")
            .unwrap_or(&effective_url)
            .to_string();
        let dest_zip = temp_zip_path.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let local_path = Path::new(&local_path_str);
            if local_path.is_file() {
                fs::copy(local_path, &dest_zip)
                    .map(|_| ())
                    .map_err(|e| format!("Failed copying local archive {}: {e}", local_path.display()))
            } else {
                Err(format!("Archive file not found: {}", local_path.display()))
            }
        })
        .await
        .map_err(|e| format!("Local archive copy task failed: {e}"))?
    };

    if let Err(err) = download_result {
        let temp_dir_cleanup = temp_install_dir.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            guard.rollback();
            let _ = fs::remove_dir_all(&temp_dir_cleanup);
        })
        .await;
        return Err(format!(
            "Failed to retrieve BetterSteamTools archive (changes undone): {err}"
        ));
    }

    // Verify file integrity and validate checksum if expected
    let verify_zip = temp_zip_path.clone();
    let expected_sha_c = expected_sha256.clone();
    let verify_result = tauri::async_runtime::spawn_blocking(move || {
        verify_archive_integrity(&verify_zip, expected_sha_c.as_deref())
    })
    .await
    .map_err(|e| format!("Archive verification task failed: {e}"))?;
    if let Err(checksum_err) = verify_result {
        let temp_dir_cleanup = temp_install_dir.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            guard.rollback();
            let _ = fs::remove_dir_all(&temp_dir_cleanup);
        })
        .await;
        return Err(format!("Archive verification failed: {checksum_err}"));
    }

    let steam_root_c = steam_root.clone();
    let temp_zip_c = temp_zip_path.clone();
    let temp_extract_c = temp_extract_dir.clone();
    let rollback_dir_c = rollback_dir.clone();

    let install_worker =
        tauri::async_runtime::spawn_blocking(move || -> Result<(usize, usize), String> {
            fs::create_dir_all(&temp_extract_c)
                .map_err(|e| format!("Failed to create extraction folder: {e}"))?;

            extract_zip_to_dir(&temp_zip_c, &temp_extract_c)?;

            // 4. Copies every extracted file into the selected Steam folder with rollback tracking
            let mut backup_counter: usize = 0;
            let files_copied = copy_dir_all_with_rollback(
                &temp_extract_c,
                &steam_root_c,
                &rollback_dir_c,
                &mut guard,
                &mut backup_counter,
            )?;

            // 5. It creates <Steam>\config\stplug-in and <Steam>\config\depotcache if needed,
            // then copies files from config\stplug-in into <Steam>\config\lua by filename, replacing same-named files.
            let stplugin_dir = steam_root_c.join("config").join("stplug-in");
            let depotcache_dir = steam_root_c.join("config").join("depotcache");
            let lua_dir = steam_root_c.join("config").join("lua");

            fs::create_dir_all(&stplugin_dir)
                .map_err(|e| format!("Failed to create {}: {e}", stplugin_dir.display()))?;
            fs::create_dir_all(&depotcache_dir)
                .map_err(|e| format!("Failed to create {}: {e}", depotcache_dir.display()))?;
            fs::create_dir_all(&lua_dir)
                .map_err(|e| format!("Failed to create {}: {e}", lua_dir.display()))?;

            let mut stplugin_synced_to_lua = 0;
            if let Ok(entries) = fs::read_dir(&stplugin_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_file() {
                        if let Some(file_name) = path.file_name() {
                            let dest_path = lua_dir.join(file_name);
                            if dest_path.is_file() {
                                let backup_file = rollback_dir_c
                                    .join(format!("backup_sync_{}.tmp", backup_counter));
                                backup_counter += 1;
                                fs::copy(&dest_path, &backup_file).map_err(|e| {
                                    format!(
                                        "Failed to create backup for {}: {e}",
                                        dest_path.display()
                                    )
                                })?;
                                guard.push(RollbackAction::RestoreBackup {
                                    dest: dest_path.clone(),
                                    backup: backup_file,
                                });
                            } else {
                                guard.push(RollbackAction::DeleteCreated(dest_path.clone()));
                            }

                            fs::copy(&path, &dest_path).map_err(|e| {
                                format!(
                                    "Failed copying {} to {}: {e}",
                                    path.display(),
                                    dest_path.display()
                                )
                            })?;
                            stplugin_synced_to_lua += 1;
                        }
                    }
                }
            }

            // On complete success, disarm rollback guard so changes persist
            guard.disarm();
            Ok((files_copied, stplugin_synced_to_lua))
        })
        .await
        .map_err(|e| format!("Installation worker task failed: {e}"))?;

    let (files_copied, stplugin_synced_to_lua) = match install_worker {
        Ok(counts) => counts,
        Err(err) => {
            let _ = fs::remove_dir_all(&temp_install_dir);
            return Err(format!(
                "BetterSteamTools installation failed (changes undone): {err}"
            ));
        }
    };

    let archive_sha256 = compute_sha256(&temp_zip_path).ok();
    let open_steam_tool_sha256 = compute_sha256(&steam_root.join("OpenSteamTool.dll")).ok();
    let dwmapi_sha256 = compute_sha256(&steam_root.join("dwmapi.dll")).ok();
    let xinput_sha256 = compute_sha256(&steam_root.join("xinput1_4.dll")).ok();
    let marker_time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    write_better_steam_tools_marker(
        &steam_root,
        &BetterSteamToolsMarker {
            version: version.filter(|v| !v.trim().is_empty()),
            remote_zip_sha: remote_zip_sha.filter(|s| !s.trim().is_empty()),
            archive_sha256,
            open_steam_tool_sha256,
            dwmapi_sha256,
            xinput_sha256,
            installed_at_secs: marker_time,
        },
    );

    let _ = fs::remove_dir_all(&temp_install_dir);
    let _ = ensure_opensteamtool_manifest_config(&steam_root);

    let cache_msg = if cache_receipt.items_cleared > 0 {
        format!(" Cleared {} download cache item(s).", cache_receipt.items_cleared)
    } else {
        String::new()
    };

    Ok(BetterSteamToolsReceipt {
        success: true,
        steam_root: steam_root.to_string_lossy().into_owned(),
        files_copied,
        stplugin_synced_to_lua,
        message: format!(
            "BetterSteamTools successfully installed: {files_copied} file(s) deployed, {stplugin_synced_to_lua} plugin(s) synchronized.{cache_msg}"
        ),
    })
}

pub fn scan_lua_game_cards_sync(
    steam_folder: Option<String>,
) -> Result<Vec<LuaGameCardItem>, String> {
    let steam_root = resolve_steam_root(steam_folder.as_deref())?;
    let mut app_ids = BTreeSet::new();

    for folder_name in ["lua", "stplug-in"] {
        let dir = steam_root.join("config").join(folder_name);
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file()
                    || !path
                        .extension()
                        .and_then(|extension| extension.to_str())
                        .is_some_and(|extension| extension.eq_ignore_ascii_case("lua"))
                {
                    continue;
                }

                let Some(app_id) = path
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .and_then(|stem| stem.split('_').next())
                    .and_then(|id_str| id_str.parse::<u32>().ok())
                    .filter(|app_id| *app_id > 0)
                else {
                    continue;
                };
                app_ids.insert(app_id);
            }
        }
    }

    let mut cards = Vec::new();
    for app_id in app_ids {
        let local_cover = find_local_cover_art(&steam_root, app_id);
        let local_header = find_local_header_art(&steam_root, app_id);

        let (cover_art, is_local_art) = match local_cover {
            Some(path) => (Some(path.to_string_lossy().into_owned()), true),
            None => (
                Some(format!(
                    "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{app_id}/library_600x900.jpg"
                )),
                false,
            ),
        };

        let header_art = match local_header {
            Some(path) => Some(path.to_string_lossy().into_owned()),
            None => Some(format!(
                "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{app_id}/header.jpg"
            )),
        };

        cards.push(LuaGameCardItem {
            app_id,
            name: None,
            cover_art,
            header_art,
            is_local_art,
        });
    }

    Ok(cards)
}

pub async fn fetch_steam_game_details_impl(
    app_id: u32,
    steam_folder: Option<String>,
) -> Result<SteamGameDetails, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let steam_root = resolve_steam_root(steam_folder.as_deref()).ok();

    // Check in-memory cache first to prevent repeated requests
    let cache_lock = GAME_DETAILS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache_lock.lock() {
        guard
            .retain(|_, cached| now.saturating_sub(cached.cached_at) < GAME_DETAILS_CACHE_TTL_SECS);
        if let Some(cached) = guard.get(&app_id) {
            let mut details = cached.details.clone();
            if let Some(ref root) = steam_root {
                if let Some(local_cover) = find_local_cover_art(root, app_id) {
                    details.cover_art = Some(local_cover.to_string_lossy().into_owned());
                    details.is_local_cover = true;
                }
                if let Some(local_header) = find_local_header_art(root, app_id) {
                    details.header_art = Some(local_header.to_string_lossy().into_owned());
                }
            }
            return Ok(details);
        }
    }

    // Query Steam's public AppDetails endpoint
    let client = shared_http_client();

    let response = client
        .get("https://store.steampowered.com/api/appdetails")
        .query(&[
            ("appids", app_id.to_string()),
            ("l", "english".to_owned()),
            ("cc", "us".to_owned()),
        ])
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Steam App Details request failed: {error}"))?;

    let payload = response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| format!("Steam returned invalid App Details data: {error}"))?;

    let (local_cover, local_header) = match steam_root.as_deref() {
        Some(root) => (
            find_local_cover_art(root, app_id),
            find_local_header_art(root, app_id),
        ),
        None => (None, None),
    };

    let entry = &payload[app_id.to_string()];
    let name = entry["data"]["name"].as_str().map(str::to_owned);
    let remote_header = entry["data"]["header_image"]
        .as_str()
        .filter(|url| {
            url.starts_with("https://")
                && url.contains(".steamstatic.com/store_item_assets/steam/apps/")
        })
        .map(str::to_owned);
    let remote_cover = remote_header.as_deref().and_then(steam_library_cover_url);

    let (cover_art, is_local_cover) = match local_cover {
        Some(path) => (Some(path.to_string_lossy().into_owned()), true),
        None => (
            remote_cover.or_else(|| {
                Some(format!(
                    "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{app_id}/library_600x900.jpg"
                ))
            }),
            false,
        ),
    };

    let header_art = match local_header {
        Some(path) => Some(path.to_string_lossy().into_owned()),
        None => remote_header.or_else(|| {
            Some(format!(
                "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{app_id}/header.jpg"
            ))
        }),
    };

    let details = SteamGameDetails {
        app_id,
        name,
        cover_art,
        header_art,
        is_local_cover,
    };

    // Store in cache
    if let Ok(mut guard) = cache_lock.lock() {
        guard
            .retain(|_, cached| now.saturating_sub(cached.cached_at) < GAME_DETAILS_CACHE_TTL_SECS);
        guard.insert(
            app_id,
            CachedGameDetails {
                details: details.clone(),
                cached_at: now,
            },
        );
        if guard.len() > GAME_DETAILS_CACHE_LIMIT {
            let excess = guard.len() - GAME_DETAILS_CACHE_LIMIT;
            let mut oldest = guard
                .iter()
                .map(|(app_id, cached)| (*app_id, cached.cached_at))
                .collect::<Vec<_>>();
            oldest.sort_unstable_by_key(|(_, cached_at)| *cached_at);
            for (app_id, _) in oldest.into_iter().take(excess) {
                guard.remove(&app_id);
            }
        }
    }

    Ok(details)
}

pub fn repair_steam_download_cache_impl(
    app_id: u32,
    steam_folder: Option<String>,
) -> Result<SteamRepairReceipt, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }

    let steam_root = resolve_steam_root(steam_folder.as_deref())?;
    let all_roots = library_roots(&steam_root);

    // 1. Purge corrupted downloading staging directories
    let cleared_count = purge_staging_cache_for_app(&steam_root, app_id);
    let staging_cleared = cleared_count > 0;

    // 2. Synchronize Lua scripts between config/lua and config/stplug-in
    let exact_lua = format!("{app_id}.lua");
    let lua_dir = steam_root.join("config").join("lua");
    let stplugin_dir = steam_root.join("config").join("stplug-in");
    let _ = fs::create_dir_all(&lua_dir);
    let _ = fs::create_dir_all(&stplugin_dir);

    let lua_file = lua_dir.join(&exact_lua);
    let stplugin_file = stplugin_dir.join(&exact_lua);

    let mut lua_synced = false;
    let mut depot_ids = std::collections::HashSet::new();
    depot_ids.insert(app_id);

    if lua_file.is_file() && !stplugin_file.is_file() {
        if fs::copy(&lua_file, &stplugin_file).is_ok() {
            lua_synced = true;
        }
    } else if stplugin_file.is_file() && !lua_file.is_file() {
        if fs::copy(&stplugin_file, &lua_file).is_ok() {
            lua_synced = true;
        }
    } else if lua_file.is_file() && stplugin_file.is_file() {
        lua_synced = true;
    }

    // Inspect the Lua file to find all referenced depot IDs
    let inspect_path = if lua_file.is_file() {
        Some(lua_file)
    } else if stplugin_file.is_file() {
        Some(stplugin_file)
    } else {
        None
    };

    if let Some(path) = inspect_path {
        if let Ok(content) = fs::read_to_string(&path) {
            for line in content.lines() {
                let lower = line.trim().to_ascii_lowercase();
                if lower.starts_with("addappid") || lower.starts_with("setmanifestid") {
                    if let Some(open) = lower.find('(') {
                        let after_paren = &lower[open + 1..];
                        if let Some(depot_str) = after_paren.split(&[',', ')'][..]).next() {
                            let cleaned = depot_str.trim().trim_matches(|c| c == '"' || c == '\'');
                            if let Ok(did) = cleaned.parse::<u32>() {
                                depot_ids.insert(did);
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Find all manifest files for these depot IDs and mirror them across all depotcache locations
    let mut all_depot_dirs = vec![
        steam_root.join("config").join("depotcache"),
        steam_root.join("depotcache"),
    ];
    for root in &all_roots {
        if root != &steam_root {
            all_depot_dirs.push(root.join("depotcache"));
            all_depot_dirs.push(root.join("steamapps").join("depotcache"));
        }
    }

    // Collect existing manifests
    let mut discovered_manifests: HashMap<String, PathBuf> = HashMap::new();
    for dir in &all_depot_dirs {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.ends_with(".manifest") {
                        for did in &depot_ids {
                            if name.starts_with(&format!("{did}_")) || name.starts_with(&format!("{did}.")) {
                                discovered_manifests.entry(name.to_string()).or_insert_with(|| path.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    let mut manifests_synced = 0;
    for (name, src_path) in &discovered_manifests {
        for target_dir in &all_depot_dirs {
            let _ = fs::create_dir_all(target_dir);
            let dest = target_dir.join(name);
            if !dest.is_file() {
                if fs::copy(src_path, &dest).is_ok() {
                    manifests_synced += 1;
                }
            }
        }
    }

    // 4. Safely check for stalled download state in appmanifest_<app_id>.acf
    let _ = clean_stale_appmanifest(&steam_root, app_id);

    // 5. Purge any colliding hook DLLs that poison Steam memory hooks
    let removed_collisions = purge_colliding_steam_dlls(&steam_root);

    // 6. Global sync of all manifests between config/depotcache and root depotcache
    let global_synced = auto_sync_depotcache_manifests(&steam_root, &all_roots);

    // 7. Flush appinfo.vdf if unlocked to resolve "Invalid Configuration" errors
    let appinfo_path = steam_root.join("appcache").join("appinfo.vdf");
    if appinfo_path.is_file() {
        let _ = fs::remove_file(&appinfo_path);
    }

    // 8. Ensure OpenSteamTool is configured with valid upstream manifest code endpoints
    let _ = ensure_opensteamtool_manifest_config(&steam_root);

    let total_synced = manifests_synced + global_synced;
    let message = if staging_cleared || total_synced > 0 || lua_synced || !removed_collisions.is_empty() {
        format!(
            "Download cache flushed, manifests synchronized ({} file(s)), and hook conflicts cleaned. In Steam, resume or restart your download.",
            total_synced
        )
    } else {
        "Download cache and manifests verified. No corrupted download chunks detected.".to_owned()
    };

    Ok(SteamRepairReceipt {
        success: true,
        app_id,
        staging_cleared,
        manifests_synced,
        lua_synced,
        message,
    })
}

pub fn detect_app_id_from_lua(path: &Path) -> Option<u32> {
    // 1. Try filename: e.g. "1174180.lua" or "1174180_crackworld.lua"
    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
        let numeric_part: String = stem.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(id) = numeric_part.parse::<u32>() {
            if id > 0 {
                return Some(id);
            }
        }
    }

    // 2. Try content: scan for addappid(<id>, ...) or addappid(<id>)
    if let Ok(content) = fs::read_to_string(path) {
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("--") {
                continue;
            }
            let lower = trimmed.to_ascii_lowercase();
            if let Some(pos) = lower.find("addappid") {
                let rest = &lower[pos + "addappid".len()..];
                if let Some(open) = rest.find('(') {
                    let inside = &rest[open + 1..];
                    if let Some(close) = inside.find(')') {
                        let first_arg = inside[..close]
                            .split(',')
                            .next()
                            .unwrap_or("")
                            .trim()
                            .trim_matches(|c| c == '"' || c == '\'');
                        if let Ok(id) = first_arg.parse::<u32>() {
                            if id > 0 {
                                return Some(id);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

pub fn detect_depot_id_from_manifest(path: &Path) -> Option<u32> {
    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
        let numeric_part: String = stem.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(id) = numeric_part.parse::<u32>() {
            if id > 0 {
                return Some(id);
            }
        }
    }
    None
}

fn collect_files_recursive(dir: &Path, files: &mut Vec<PathBuf>) -> Result<(), String> {
    if !dir.is_dir() {
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(|e| format!("Failed to read directory {}: {e}", dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files_recursive(&path, files)?;
        } else if path.is_file() {
            files.push(path);
        }
    }
    Ok(())
}

struct StagedImportEntry {
    staged_path: PathBuf,
    original_name: String,
    extension: String,
}

fn push_deduped_candidate(
    by_name: &mut BTreeMap<String, Vec<StagedImportEntry>>,
    entry: StagedImportEntry,
) {
    let key = entry.original_name.to_ascii_lowercase();
    by_name.entry(key).or_default().push(entry);
}

fn resolve_import_candidates(
    entries: Vec<StagedImportEntry>,
    detected_app_id: Option<u32>,
) -> Result<(Vec<FileCandidate>, Option<String>), String> {
    let mut by_name: BTreeMap<String, Vec<StagedImportEntry>> = BTreeMap::new();
    let total_lua_inputs = entries.iter().filter(|e| e.extension == "lua").count();
    let mut detected_game_title: Option<String> = None;

    for mut entry in entries {
        if entry.extension == "lua" {
            if detected_game_title.is_none() {
                if let Ok(content) = fs::read_to_string(&entry.staged_path) {
                    detected_game_title = extract_game_title_from_lua(&content);
                }
            }
            if let Some(app_id) = detected_app_id {
                let lower = entry.original_name.to_ascii_lowercase();
                let starts_with_digits = lower
                    .split('.')
                    .next()
                    .and_then(|s| s.split('_').next())
                    .is_some_and(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
                if lower == format!("{app_id}_public.lua")
                    || (total_lua_inputs == 1 && !starts_with_digits)
                {
                    entry.original_name = format!("{app_id}.lua");
                }
            }
        }
        push_deduped_candidate(&mut by_name, entry);
    }

    let mut resolved = Vec::new();
    for (name_lower, group) in by_name {
        let first_bytes = fs::read(&group[0].staged_path)
            .map_err(|e| format!("Failed to read staged file '{}': {e}", group[0].original_name))?;
        for other in &group[1..] {
            let other_bytes = fs::read(&other.staged_path)
                .map_err(|e| format!("Failed to read staged file '{}': {e}", other.original_name))?;
            if first_bytes != other_bytes && name_lower != "key.vdf" {
                return Err(format!(
                    "Check your file and try again: Conflicting copies of '{}' were provided.",
                    group[0].original_name
                ));
            }
        }
        if name_lower == "key.vdf" {
            for item in group {
                resolved.push(FileCandidate {
                    abs_path: item.staged_path,
                    filename: item.original_name,
                    extension: item.extension,
                });
            }
        } else {
            let chosen = group.into_iter().next().unwrap();
            resolved.push(FileCandidate {
                abs_path: chosen.staged_path,
                filename: chosen.original_name,
                extension: chosen.extension,
            });
        }
    }

    Ok((resolved, detected_game_title))
}

pub fn import_game_files_impl(
    inputs: Vec<ImportFileInput>,
    steam_folder: Option<String>,
) -> Result<ImportGameReceipt, String> {
    if inputs.is_empty() {
        return Err("Check your file and try again: No files were provided.".to_string());
    }

    // 0. Preliminary fast validation of input file names and extensions
    for input in &inputs {
        let file_name = Path::new(&input.name)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "Check your file and try again: Invalid filename provided.".to_string())?;
        let ext = Path::new(file_name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "lua" && ext != "manifest" && ext != "zip" && !file_name.eq_ignore_ascii_case("key.vdf") {
            return Err(format!(
                "Check your file and try again: Unsupported file '{}'. Only .lua, .manifest, and .zip files are allowed.",
                file_name
            ));
        }
    }

    let steam_root = resolve_steam_root(steam_folder.as_deref())
        .map_err(|e| format!("Check your Steam folder: {e}"))?;

    // Create a temporary staging area
    let temp_nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp_dir = std::env::temp_dir().join(format!("deadstream_import_{}_{}", std::process::id(), temp_nonce));
    fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Failed to create temporary directory: {e}"))?;

    struct TempDirGuard<'a>(&'a Path);
    impl<'a> Drop for TempDirGuard<'a> {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.0);
        }
    }
    let _guard = TempDirGuard(&temp_dir);

    let stage_dir = temp_dir.join("staged");
    fs::create_dir_all(&stage_dir)
        .map_err(|e| format!("Failed to create staging directory: {e}"))?;

    let mut detected_app_id: Option<u32> = None;
    let mut staged_entries: Vec<StagedImportEntry> = Vec::new();

    // 1. Validate and stage inputs (prefix staged filenames with idx so duplicate names don't clobber each other)
    for (idx, input) in inputs.iter().enumerate() {
        let file_name = Path::new(&input.name)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "Check your file and try again: Invalid filename provided.".to_string())?
            .to_string();

        let ext = Path::new(&file_name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if ext != "lua" && ext != "manifest" && ext != "zip" && file_name.to_ascii_lowercase() != "key.vdf" {
            return Err(format!(
                "Check your file and try again: Unsupported file '{}'. Only .lua, .manifest, and .zip files are allowed.",
                file_name
            ));
        }

        // Get file bytes
        let bytes = if let Some(ref b) = input.bytes {
            if b.is_empty() {
                return Err(format!("Check your file and try again: File '{}' is empty.", file_name));
            }
            b.clone()
        } else if let Some(ref p) = input.path {
            let path_obj = Path::new(p);
            if !path_obj.exists() {
                return Err(format!("Check your file and try again: File '{}' not found at '{}'.", file_name, p));
            }
            let meta = fs::metadata(path_obj).map_err(|e| {
                format!("Check your file and try again: Could not inspect '{}': {e}", file_name)
            })?;
            if meta.len() > 200 * 1024 * 1024 {
                return Err(format!("Check your file and try again: File '{}' exceeds 200 MB limit.", file_name));
            }
            fs::read(path_obj).map_err(|e| format!("Check your file and try again: Could not read '{}': {e}", file_name))?
        } else {
            return Err(format!("Check your file and try again: No data or path provided for '{}'.", file_name));
        };

        if bytes.is_empty() {
            return Err(format!("Check your file and try again: File '{}' is empty.", file_name));
        }

        if bytes.len() > 200 * 1024 * 1024 {
            return Err(format!("Check your file and try again: File '{}' exceeds 200 MB limit.", file_name));
        }

        if ext == "zip" {
            if bytes.len() < 4 || (&bytes[0..4] != b"PK\x03\x04" && &bytes[0..4] != b"PK\x05\x06" && &bytes[0..4] != b"PK\x07\x08") {
                return Err(format!("Check your file and try again: '{}' is not a valid ZIP file.", file_name));
            }

            let zip_temp = stage_dir.join(format!("archive_{idx}.zip"));
            fs::write(&zip_temp, &bytes)
                .map_err(|e| format!("Failed to write temporary ZIP: {e}"))?;

            let zip_extract_dir = stage_dir.join(format!("extracted_{idx}"));
            fs::create_dir_all(&zip_extract_dir)
                .map_err(|e| format!("Failed to create extract directory: {e}"))?;

            extract_zip_to_dir(&zip_temp, &zip_extract_dir)
                .map_err(|e| format!("Check your file and try again: Corrupted or invalid ZIP file: {e}"))?;

            let mut extracted_all = Vec::new();
            collect_files_recursive(&zip_extract_dir, &mut extracted_all)?;

            for path in extracted_all {
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
                let lower = name.to_ascii_lowercase();
                let e = path.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();

                if e == "lua" {
                    if let Some(id) = detect_app_id_from_lua(&path) {
                        if detected_app_id.is_none() {
                            detected_app_id = Some(id);
                        }
                    }
                    staged_entries.push(StagedImportEntry {
                        staged_path: path.clone(),
                        original_name: name.to_string(),
                        extension: e,
                    });
                } else if e == "manifest" {
                    staged_entries.push(StagedImportEntry {
                        staged_path: path.clone(),
                        original_name: name.to_string(),
                        extension: e,
                    });
                } else if lower == "key.vdf" {
                    staged_entries.push(StagedImportEntry {
                        staged_path: path.clone(),
                        original_name: name.to_string(),
                        extension: "vdf".to_string(),
                    });
                }
            }
        } else if ext == "lua" {
            let content_str = std::str::from_utf8(&bytes)
                .map_err(|_| format!("Check your file and try again: '{}' is not a valid text-based Lua script.", file_name))?;
            if content_str.contains('\0') {
                return Err(format!("Check your file and try again: '{}' contains binary characters.", file_name));
            }

            let target_path = stage_dir.join(format!("{idx}_{file_name}"));
            fs::write(&target_path, &bytes)
                .map_err(|e| format!("Failed to save staged Lua file: {e}"))?;

            if let Some(id) = detect_app_id_from_lua(&target_path) {
                if detected_app_id.is_none() {
                    detected_app_id = Some(id);
                }
            }
            staged_entries.push(StagedImportEntry {
                staged_path: target_path,
                original_name: file_name,
                extension: ext,
            });
        } else if ext == "manifest" {
            let stem = Path::new(&file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let parts: Vec<&str> = stem.split('_').collect();
            if parts.is_empty() || parts[0].parse::<u32>().is_err() {
                return Err(format!(
                    "Check your file and try again: Manifest '{}' must follow '<depot_id>_<manifest_id>.manifest' format.",
                    file_name
                ));
            }

            let target_path = stage_dir.join(format!("{idx}_{file_name}"));
            fs::write(&target_path, &bytes)
                .map_err(|e| format!("Failed to save staged manifest file: {e}"))?;

            staged_entries.push(StagedImportEntry {
                staged_path: target_path,
                original_name: file_name,
                extension: ext,
            });
        } else if file_name.to_ascii_lowercase() == "key.vdf" {
            let target_path = stage_dir.join(format!("{idx}_{file_name}"));
            fs::write(&target_path, &bytes)
                .map_err(|e| format!("Failed to save staged key.vdf: {e}"))?;
            staged_entries.push(StagedImportEntry {
                staged_path: target_path,
                original_name: file_name,
                extension: "vdf".to_string(),
            });
        }
    }

    if staged_entries.is_empty() {
        return Err("Check your file and try again: No valid .lua or .manifest files were found in the uploaded files.".to_string());
    }

    // Fallback: if no App ID detected from Lua, try manifest depot IDs
    if detected_app_id.is_none() {
        for entry in &staged_entries {
            if entry.extension == "manifest" {
                if let Some(id) = detect_depot_id_from_manifest(&entry.staged_path) {
                    detected_app_id = Some(id);
                    break;
                }
            }
        }
    }

    // Filter out numeric .lua files belonging to unrelated App IDs if we have an exact match
    if let Some(app_id) = detected_app_id {
        let has_matching_lua = staged_entries.iter().any(|e| {
            e.extension == "lua"
                && detect_app_id_from_lua(&e.staged_path) == Some(app_id)
        });
        if has_matching_lua {
            staged_entries.retain(|e| {
                if e.extension != "lua" {
                    return true;
                }
                if let Some(stem) = Path::new(&e.original_name).file_stem().and_then(|s| s.to_str()) {
                    if let Ok(other_id) = stem.parse::<u32>() {
                        return other_id == app_id;
                    }
                }
                true
            });
        }
    }

    let (candidates, detected_game_title) = resolve_import_candidates(staged_entries, detected_app_id)?;

    // 2. Prepare Steam directories
    let stplugin_dir = steam_root.join("config").join("stplug-in");
    let lua_dir = steam_root.join("config").join("lua");
    let config_depot = steam_root.join("config").join("depotcache");
    let root_depot = steam_root.join("depotcache");

    fs::create_dir_all(&stplugin_dir).map_err(|e| format!("Could not prepare {}: {e}", stplugin_dir.display()))?;
    fs::create_dir_all(&lua_dir).map_err(|e| format!("Could not prepare {}: {e}", lua_dir.display()))?;
    fs::create_dir_all(&config_depot).map_err(|e| format!("Could not prepare {}: {e}", config_depot.display()))?;
    fs::create_dir_all(&root_depot).map_err(|e| format!("Could not prepare {}: {e}", root_depot.display()))?;

    let mut details = Vec::new();
    let mut staged_lua_keys = BTreeMap::new();
    for candidate in &candidates {
        if candidate.extension == "lua" {
            details.push(format!("Installed Lua script: {}", candidate.filename));
            if let Ok(content) = fs::read_to_string(&candidate.abs_path) {
                extract_depot_keys_from_lua(&content, &mut staged_lua_keys);
            }
        } else if candidate.extension == "manifest" {
            details.push(format!("Installed manifest: {}", candidate.filename));
        } else if candidate.filename.eq_ignore_ascii_case("key.vdf") {
            details.push("Merged decryption keys (key.vdf)".to_string());
        }
    }
    if !staged_lua_keys.is_empty() {
        details.push(format!("Extracted and registered {} depot decryption key(s)", staged_lua_keys.len()));
    }

    // 3. Execute transactional install (copies, backups, stale manifest cleanup, key.vdf merging, rollback)
    let tx = execute_transactional_install(
        &candidates,
        detected_app_id.unwrap_or(0),
        &steam_root,
        &stplugin_dir,
        &lua_dir,
        &config_depot,
        &root_depot,
        true,
        &temp_dir,
    )?;

    // 4. Post-install housekeeping
    let _ = fs::remove_file(steam_root.join("appcache").join("appinfo.vdf"));
    if let Some(app_id) = detected_app_id {
        clean_stale_appmanifest(&steam_root, app_id);
        purge_staging_cache_for_app(&steam_root, app_id);
        mark_app_as_deadstream_installed(&steam_root, app_id, "import");
    }
    let _ = ensure_opensteamtool_manifest_config(&steam_root);
    let library_roots = library_roots(&steam_root);
    let _ = auto_sync_depotcache_manifests(&steam_root, &library_roots);

    let success_message = match (&detected_game_title, detected_app_id) {
        (Some(title), Some(app_id)) => format!("Successful: Added {title} (App ID: {app_id}) to your library!"),
        (None, Some(app_id)) => format!("Successful: Added game (App ID: {app_id}) to your library!"),
        _ => "Successful: Applied game files to your Steam library!".to_string(),
    };

    Ok(ImportGameReceipt {
        success: true,
        app_id: detected_app_id,
        game_title: detected_game_title,
        lua_files_copied: tx.lua_count,
        manifest_files_copied: tx.manifest_count,
        message: success_message,
        details,
    })
}

pub fn check_game_import_conflicts_impl(
    inputs: Vec<ImportFileInput>,
    steam_folder: Option<String>,
) -> Result<ImportConflictInfo, String> {
    if inputs.is_empty() {
        return Ok(ImportConflictInfo {
            has_conflict: false,
            app_id: None,
            game_title: None,
            conflicting_files: Vec::new(),
            is_game_installed: false,
            message: String::new(),
        });
    }

    let steam_root = resolve_steam_root(steam_folder.as_deref())
        .map_err(|e| format!("Check your Steam folder: {e}"))?;

    let temp_nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp_dir = std::env::temp_dir().join(format!("deadstream_conflict_{}_{}", std::process::id(), temp_nonce));
    fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Failed to create temporary directory: {e}"))?;

    struct TempDirGuard<'a>(&'a Path);
    impl<'a> Drop for TempDirGuard<'a> {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.0);
        }
    }
    let _guard = TempDirGuard(&temp_dir);

    let stage_dir = temp_dir.join("staged");
    fs::create_dir_all(&stage_dir)
        .map_err(|e| format!("Failed to create staging directory: {e}"))?;

    let mut detected_app_id: Option<u32> = None;
    let mut detected_game_title: Option<String> = None;
    let mut lua_files: Vec<PathBuf> = Vec::new();
    let mut manifest_files: Vec<PathBuf> = Vec::new();

    for (idx, input) in inputs.iter().enumerate() {
        let file_name = Path::new(&input.name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        if file_name.is_empty() {
            continue;
        }

        let ext = Path::new(&file_name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if ext != "lua" && ext != "manifest" && ext != "zip" && file_name.to_ascii_lowercase() != "key.vdf" {
            continue;
        }

        let bytes = if let Some(ref b) = input.bytes {
            b.clone()
        } else if let Some(ref p) = input.path {
            let path_obj = Path::new(p);
            if path_obj.exists()
                && fs::metadata(path_obj).map(|m| m.len() <= 200 * 1024 * 1024).unwrap_or(false)
            {
                fs::read(path_obj).unwrap_or_default()
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };

        if bytes.is_empty() || bytes.len() > 200 * 1024 * 1024 {
            continue;
        }

        if ext == "zip" {
            if bytes.len() >= 4 && (&bytes[0..4] == b"PK\x03\x04" || &bytes[0..4] == b"PK\x05\x06" || &bytes[0..4] == b"PK\x07\x08") {
                let zip_temp = stage_dir.join(format!("archive_{idx}.zip"));
                if fs::write(&zip_temp, &bytes).is_ok() {
                    let zip_extract_dir = stage_dir.join(format!("extracted_{idx}"));
                    if fs::create_dir_all(&zip_extract_dir).is_ok() {
                        if extract_zip_to_dir(&zip_temp, &zip_extract_dir).is_ok() {
                            let mut extracted_all = Vec::new();
                            let _ = collect_files_recursive(&zip_extract_dir, &mut extracted_all);
                            for path in extracted_all {
                                let Some(_name) = path.file_name().and_then(|n| n.to_str()) else { continue };
                                let e = path.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
                                if e == "lua" {
                                    if let Some(id) = detect_app_id_from_lua(&path) {
                                        if detected_app_id.is_none() {
                                            detected_app_id = Some(id);
                                        }
                                    }
                                    if let Ok(content) = fs::read_to_string(&path) {
                                        if detected_game_title.is_none() {
                                            detected_game_title = extract_game_title_from_lua(&content);
                                        }
                                    }
                                    lua_files.push(path);
                                } else if e == "manifest" {
                                    manifest_files.push(path);
                                }
                            }
                        }
                    }
                }
            }
        } else if ext == "lua" {
            let target_path = stage_dir.join(&file_name);
            if fs::write(&target_path, &bytes).is_ok() {
                if let Some(id) = detect_app_id_from_lua(&target_path) {
                    if detected_app_id.is_none() {
                        detected_app_id = Some(id);
                    }
                }
                if let Ok(content) = fs::read_to_string(&target_path) {
                    if detected_game_title.is_none() {
                        detected_game_title = extract_game_title_from_lua(&content);
                    }
                }
                lua_files.push(target_path);
            }
        } else if ext == "manifest" {
            let target_path = stage_dir.join(&file_name);
            if fs::write(&target_path, &bytes).is_ok() {
                manifest_files.push(target_path);
            }
        }
    }

    if detected_app_id.is_none() {
        for m in &manifest_files {
            if let Some(id) = detect_depot_id_from_manifest(m) {
                detected_app_id = Some(id);
                break;
            }
        }
    }

    let stplugin_dir = steam_root.join("config").join("stplug-in");
    let lua_dir = steam_root.join("config").join("lua");
    let config_depot = steam_root.join("config").join("depotcache");
    let root_depot = steam_root.join("depotcache");
    let steamapps_dir = steam_root.join("steamapps");

    let mut conflicting_files = Vec::new();
    let mut checked_names = HashSet::new();

    // Check Lua targets
    for lua_path in &lua_files {
        let file_name = lua_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let lower = file_name.to_ascii_lowercase();
        let target_name = if let Some(app_id) = detected_app_id {
            if lower == format!("{app_id}_public.lua") {
                format!("{app_id}.lua")
            } else {
                file_name.to_string()
            }
        } else {
            file_name.to_string()
        };

        if !checked_names.contains(&target_name) {
            checked_names.insert(target_name.clone());
            if stplugin_dir.join(&target_name).exists() || lua_dir.join(&target_name).exists() {
                conflicting_files.push(target_name);
            }
        }
    }

    if let Some(app_id) = detected_app_id {
        let app_lua = format!("{app_id}.lua");
        if !checked_names.contains(&app_lua) {
            checked_names.insert(app_lua.clone());
            if stplugin_dir.join(&app_lua).exists() || lua_dir.join(&app_lua).exists() {
                conflicting_files.push(app_lua);
            }
        }
    }

    // Check Manifest targets
    for manifest_path in &manifest_files {
        let file_name = manifest_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !file_name.is_empty() && !checked_names.contains(file_name) {
            checked_names.insert(file_name.to_string());
            if config_depot.join(file_name).exists() || root_depot.join(file_name).exists() {
                conflicting_files.push(file_name.to_string());
            }
        }
    }

    let mut is_game_installed = false;
    if let Some(app_id) = detected_app_id {
        let manifest_name = format!("appmanifest_{app_id}.acf");
        let has_manifest_in_any_library = library_roots(&steam_root)
            .into_iter()
            .any(|root| root.join("steamapps").join(&manifest_name).exists());
        if steamapps_dir.join(&manifest_name).exists()
            || has_manifest_in_any_library
            || is_app_installed_by_deadstream(&steam_root, app_id)
        {
            is_game_installed = true;
        }

        let backup_dir = steam_root.join("config").join("deadstream-backups");
        if backup_dir.is_dir() {
            if let Ok(entries) = fs::read_dir(&backup_dir) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with(&format!("{app_id}_")) || name == app_id.to_string() {
                        is_game_installed = true;
                        break;
                    }
                }
            }
        }
    }

    let has_conflict = !conflicting_files.is_empty() || is_game_installed;

    let message = match (&detected_game_title, detected_app_id) {
        (Some(title), Some(id)) => format!("“{title}” (App ID: {id}) is already in your library."),
        (None, Some(id)) => format!("Game with App ID {id} is already in your library."),
        (Some(title), None) => format!("“{title}” is already in your library."),
        _ => "Matching game configuration or manifest files already exist in your library.".to_string(),
    };

    Ok(ImportConflictInfo {
        has_conflict,
        app_id: detected_app_id,
        game_title: detected_game_title,
        conflicting_files,
        is_game_installed,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    #[test]
    fn test_build_zip_url() {
        assert_eq!(
            build_zip_url("https://deadstream-backend.unt1tletalks.workers.dev", 1173370),
            "https://deadstream-backend.unt1tletalks.workers.dev/api/generate?id=1173370"
        );
        assert_eq!(
            build_zip_url("https://deadstream-backend.unt1tletalks.workers.dev/api/generate", 1173370),
            "https://deadstream-backend.unt1tletalks.workers.dev/api/generate?id=1173370"
        );
        assert_eq!(
            build_zip_url("https://deadstream-backend.unt1tletalks.workers.dev/api/generate?id={app_id}", 1173370),
            "https://deadstream-backend.unt1tletalks.workers.dev/api/generate?id=1173370"
        );
        assert_eq!(
            build_zip_url("https://steamtoolsapp.com/api/files/{app_id}/zip", 1173370),
            "https://steamtoolsapp.com/api/files/1173370/zip"
        );
        assert_eq!(
            build_zip_url("steamtoolsapp/ManifestHub", 1173370),
            "https://github.com/steamtoolsapp/ManifestHub/archive/refs/heads/1173370.zip"
        );
        assert_eq!(
            build_zip_url("https://github.com/steamtoolsapp/ManifestHub", 1173370),
            "https://github.com/steamtoolsapp/ManifestHub/archive/refs/heads/1173370.zip"
        );
    }

    #[test]
    fn test_zip_extraction_and_transactional_install_with_persistent_backup() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_tx_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let steam_dir = temp_dir.join("Steam");
        let stplugin_dir = steam_dir.join("config").join("stplug-in");
        let lua_dir = steam_dir.join("config").join("lua");
        let config_depotcache = steam_dir.join("config").join("depotcache");
        let root_depotcache = steam_dir.join("depotcache");

        fs::create_dir_all(&stplugin_dir).unwrap();
        fs::create_dir_all(&lua_dir).unwrap();
        fs::create_dir_all(&config_depotcache).unwrap();
        fs::create_dir_all(&root_depotcache).unwrap();

        // Write an existing file to test overwriting and persistent backup
        fs::write(lua_dir.join("1173370.lua"), b"existing lua content").unwrap();

        // Create an in-memory ZIP with .lua and .manifest and key.vdf files
        let zip_path = temp_dir.join("test.zip");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

            zip.start_file("1173370.lua", options).unwrap();
            zip.write_all(b"new lua content").unwrap();

            zip.start_file("1173371.manifest", options).unwrap();
            zip.write_all(b"manifest data").unwrap();

            zip.start_file("key.vdf", options).unwrap();
            zip.write_all(b"\"depots\" { }").unwrap();

            zip.finish().unwrap();
        }

        let extract_dir = temp_dir.join("extracted");
        fs::create_dir_all(&extract_dir).unwrap();
        extract_zip_to_dir(&zip_path, &extract_dir).unwrap();

        // Validate candidates & detect collisions, ensuring 1173370.lua is present
        let candidates = collect_and_validate_candidates(&extract_dir, 1173370, true).unwrap();
        assert_eq!(candidates.len(), 3);

        // Execute transactional install
        let tx = execute_transactional_install(
            &candidates,
            1173370,
            &steam_dir,
            &stplugin_dir,
            &lua_dir,
            &config_depotcache,
            &root_depotcache,
            true,
            &temp_dir,
        )
        .unwrap();

        assert_eq!(tx.lua_count, 1);
        assert_eq!(tx.manifest_count, 1);
        assert!(tx.persistent_backup_dir.is_some());

        // Verify files exist in expected destinations
        assert_eq!(
            fs::read_to_string(lua_dir.join("1173370.lua")).unwrap(),
            "new lua content"
        );
        assert!(stplugin_dir.join("1173370.lua").is_file());
        assert!(stplugin_dir.join("key.vdf").is_file());
        assert!(config_depotcache.join("1173371.manifest").is_file());
        assert!(root_depotcache.join("1173371.manifest").is_file());

        // Verify persistent backup exists
        let backup_dir = tx.persistent_backup_dir.unwrap();
        assert!(backup_dir.is_dir());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_public_lua_normalization() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_pub_lua_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let zip_path = temp_dir.join("pub.zip");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

            zip.start_file("1173370_public.lua", options).unwrap();
            zip.write_all(b"print('public lua')").unwrap();

            zip.finish().unwrap();
        }

        let extract_dir = temp_dir.join("extracted");
        fs::create_dir_all(&extract_dir).unwrap();
        extract_zip_to_dir(&zip_path, &extract_dir).unwrap();

        let candidates = collect_and_validate_candidates(&extract_dir, 1173370, true).unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].filename, "1173370.lua");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_archive_missing_required_lua_rejected() {
        let temp_dir =
            std::env::temp_dir().join(format!("ds_test_missing_lua_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let zip_path = temp_dir.join("manifest_only.zip");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

            zip.start_file("1173371.manifest", options).unwrap();
            zip.write_all(b"manifest data").unwrap();

            // Wrong lua file belonging to another game
            zip.start_file("999999.lua", options).unwrap();
            zip.write_all(b"other game lua").unwrap();

            zip.finish().unwrap();
        }

        let extract_dir = temp_dir.join("extracted");
        fs::create_dir_all(&extract_dir).unwrap();
        extract_zip_to_dir(&zip_path, &extract_dir).unwrap();

        // Must reject because 1173370.lua is missing!
        let result = collect_and_validate_candidates(&extract_dir, 1173370, true);
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .contains("does not contain the required '1173370.lua'"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_steam_root_validation() {
        let temp_dir =
            std::env::temp_dir().join(format!("ds_test_steam_root_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        // Folder with only config (should FAIL)
        let invalid_folder = temp_dir.join("fake_steam");
        fs::create_dir_all(invalid_folder.join("config")).unwrap();
        assert!(resolve_steam_root(Some(invalid_folder.to_str().unwrap())).is_err());

        // Folder with only steamapps (should FAIL on Windows because steam.exe is missing)
        #[cfg(target_os = "windows")]
        {
            fs::create_dir_all(invalid_folder.join("steamapps")).unwrap();
            assert!(resolve_steam_root(Some(invalid_folder.to_str().unwrap())).is_err());

            // Add steam.exe (now it should SUCCEED)
            fs::write(invalid_folder.join("steam.exe"), b"executable").unwrap();
            assert!(resolve_steam_root(Some(invalid_folder.to_str().unwrap())).is_ok());
        }

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_filename_collision_conflicting_contents() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_coll_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let zip_path = temp_dir.join("collision.zip");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

            zip.start_file("folder_a/1173370.lua", options).unwrap();
            zip.write_all(b"version A").unwrap();

            zip.start_file("folder_b/1173370.lua", options).unwrap();
            zip.write_all(b"version B (conflicting!)").unwrap();

            zip.finish().unwrap();
        }

        let extract_dir = temp_dir.join("extracted");
        fs::create_dir_all(&extract_dir).unwrap();
        extract_zip_to_dir(&zip_path, &extract_dir).unwrap();

        let result = collect_and_validate_candidates(&extract_dir, 1173370, true);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Filename collision"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_transactional_rollback_on_failure() {
        let temp_dir =
            std::env::temp_dir().join(format!("ds_test_rollback_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let steam_dir = temp_dir.join("Steam");
        let stplugin_dir = steam_dir.join("config").join("stplug-in");
        let lua_dir = steam_dir.join("config").join("lua");
        let config_depotcache = steam_dir.join("config").join("depotcache");
        let root_depotcache = steam_dir.join("depotcache");

        fs::create_dir_all(&stplugin_dir).unwrap();
        fs::create_dir_all(&lua_dir).unwrap();
        fs::create_dir_all(&config_depotcache).unwrap();

        // Original lua file that should be preserved on rollback
        let original_file = lua_dir.join("1173370.lua");
        fs::write(&original_file, b"original content").unwrap();

        let source_file = temp_dir.join("source.lua");
        fs::write(&source_file, b"incoming content").unwrap();

        let candidates = vec![FileCandidate {
            abs_path: source_file,
            filename: "1173370.lua".to_string(),
            extension: "lua".to_string(),
        }];

        // Intentionally point stplugin_dir to an existing file instead of directory so copy will fail
        let invalid_stplugin = temp_dir.join("invalid_file_as_dir");
        fs::write(&invalid_stplugin, b"file").unwrap();

        let result = execute_transactional_install(
            &candidates,
            1173370,
            &steam_dir,
            &invalid_stplugin,
            &lua_dir,
            &config_depotcache,
            &root_depotcache,
            true,
            &temp_dir,
        );

        assert!(result.is_err());
        // Verify original content was restored by rollback!
        assert_eq!(
            fs::read_to_string(&original_file).unwrap(),
            "original content"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_better_steam_tools_install_flow() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("ds_test_bst_{}", std::process::id()));
            let _ = fs::remove_dir_all(&temp_dir);
            fs::create_dir_all(&temp_dir).unwrap();

            let steam_dir = temp_dir.join("Steam");
            fs::create_dir_all(steam_dir.join("steamapps")).unwrap();
            fs::write(steam_dir.join("steam.exe"), b"executable").unwrap();

            // Old files that must be deleted
            let old_cfg = steam_dir.join("steam.cfg");
            let old_hid = steam_dir.join("hid.dll");
            fs::write(&old_cfg, b"old cfg").unwrap();
            fs::write(&old_hid, b"old hid").unwrap();

            // Create a ZIP with files
            let zip_path = temp_dir.join("bst.zip");
            {
                let file = fs::File::create(&zip_path).unwrap();
                let mut zip = zip::ZipWriter::new(file);
                let options =
                    SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

                // Top-level file (must go to Steam root)
                zip.start_file("hid.dll", options).unwrap();
                zip.write_all(b"new hid dll").unwrap();

                // Subfolder file
                zip.start_file("config/stplug-in/test_plugin.lua", options)
                    .unwrap();
                zip.write_all(b"plugin script").unwrap();

                // Another subfolder file
                zip.start_file("version.txt", options).unwrap();
                zip.write_all(b"v1.0.0").unwrap();

                zip.finish().unwrap();
            }

            let receipt = install_better_steam_tools_impl(
                Some(steam_dir.to_str().unwrap().to_string()),
                Some(zip_path.to_str().unwrap().to_string()),
                None,
            )
            .await
            .unwrap();

            assert!(receipt.success);
            // steam.cfg was deleted
            assert!(!old_cfg.exists());
            // hid.dll was overwritten with new content
            assert_eq!(
                fs::read_to_string(steam_dir.join("hid.dll")).unwrap(),
                "new hid dll"
            );
            // version.txt at root
            assert_eq!(
                fs::read_to_string(steam_dir.join("version.txt")).unwrap(),
                "v1.0.0"
            );
            // config/stplug-in was created and contains test_plugin.lua
            assert_eq!(
                fs::read_to_string(
                    steam_dir
                        .join("config")
                        .join("stplug-in")
                        .join("test_plugin.lua")
                )
                .unwrap(),
                "plugin script"
            );
            // test_plugin.lua was copied from config/stplug-in into config/lua
            assert_eq!(
                fs::read_to_string(steam_dir.join("config").join("lua").join("test_plugin.lua"))
                    .unwrap(),
                "plugin script"
            );
            // config/depotcache exists
            assert!(steam_dir.join("config").join("depotcache").is_dir());

            let _ = fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn test_better_steam_tools_rollback_on_failure() {
        tauri::async_runtime::block_on(async {
            let temp_dir =
                std::env::temp_dir().join(format!("ds_test_bst_rb_{}", std::process::id()));
            let _ = fs::remove_dir_all(&temp_dir);
            fs::create_dir_all(&temp_dir).unwrap();

            let steam_dir = temp_dir.join("Steam");
            fs::create_dir_all(steam_dir.join("steamapps")).unwrap();
            fs::write(steam_dir.join("steam.exe"), b"executable").unwrap();

            // Pre-existing files that must be restored on failure
            let orig_cfg = steam_dir.join("steam.cfg");
            let orig_hid = steam_dir.join("hid.dll");
            let orig_existing = steam_dir.join("existing_file.txt");
            fs::write(&orig_cfg, b"original steam cfg").unwrap();
            fs::write(&orig_hid, b"original hid dll").unwrap();
            fs::write(&orig_existing, b"original user data").unwrap();

            // 1. Create a corrupt ZIP (not valid zip format)
            let bad_zip = temp_dir.join("corrupt.zip");
            fs::write(&bad_zip, b"this is not a valid zip archive file").unwrap();

            let res = install_better_steam_tools_impl(
                Some(steam_dir.to_str().unwrap().to_string()),
                Some(bad_zip.to_str().unwrap().to_string()),
                None,
            )
            .await;

            // Must fail
            assert!(res.is_err());

            // steam.cfg and hid.dll must be restored to their original content!
            assert!(orig_cfg.exists());
            assert_eq!(fs::read_to_string(&orig_cfg).unwrap(), "original steam cfg");
            assert!(orig_hid.exists());
            assert_eq!(fs::read_to_string(&orig_hid).unwrap(), "original hid dll");
            assert_eq!(
                fs::read_to_string(&orig_existing).unwrap(),
                "original user data"
            );

            // 2. Test partial failure during file copy:
            let _ = fs::remove_dir_all(&steam_dir);
            fs::create_dir_all(steam_dir.join("steamapps")).unwrap();
            fs::write(steam_dir.join("steam.exe"), b"executable").unwrap();
            fs::write(&orig_cfg, b"original cfg round 2").unwrap();
            fs::write(&orig_hid, b"original hid round 2").unwrap();
            fs::write(&orig_existing, b"original existing round 2").unwrap();

            let valid_zip = temp_dir.join("partial_fail.zip");
            {
                let file = fs::File::create(&valid_zip).unwrap();
                let mut zip = zip::ZipWriter::new(file);
                let options =
                    SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

                // Overwrites existing_file.txt
                zip.start_file("existing_file.txt", options).unwrap();
                zip.write_all(b"new overwritten data").unwrap();

                // Creates a new file
                zip.start_file("new_created_file.txt", options).unwrap();
                zip.write_all(b"brand new file").unwrap();

                zip.finish().unwrap();
            }

            // Check that passing a mismatched sha256 fails verification
            let bad_sha_res = install_better_steam_tools_impl(
                Some(steam_dir.to_str().unwrap().to_string()),
                Some(valid_zip.to_str().unwrap().to_string()),
                Some("0000000000000000000000000000000000000000000000000000000000000000".to_string()),
            )
            .await;
            assert!(bad_sha_res.is_err());
            assert!(bad_sha_res.unwrap_err().contains("SHA-256 verification failed"));

            // Intentionally create config/stplug-in as a file (not directory) so step 5 fails!
            fs::create_dir_all(steam_dir.join("config")).unwrap();
            fs::write(
                steam_dir.join("config").join("stplug-in"),
                b"not a directory",
            )
            .unwrap();

            let res2 = install_better_steam_tools_impl(
                Some(steam_dir.to_str().unwrap().to_string()),
                Some(valid_zip.to_str().unwrap().to_string()),
                None,
            )
            .await;

            assert!(res2.is_err());

            // Check that existing_file.txt was restored to "original existing round 2"
            assert_eq!(
                fs::read_to_string(&orig_existing).unwrap(),
                "original existing round 2"
            );
            // Check that new_created_file.txt was undone (deleted)
            assert!(!steam_dir.join("new_created_file.txt").exists());
            // Check that steam.cfg and hid.dll were restored!
            assert_eq!(
                fs::read_to_string(&orig_cfg).unwrap(),
                "original cfg round 2"
            );
            assert_eq!(
                fs::read_to_string(&orig_hid).unwrap(),
                "original hid round 2"
            );

            let _ = fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn test_purge_staging_cache_and_repair_download() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_repair_{}", std::process::id()));
        let steam_dir = temp_dir.join("Steam");
        fs::create_dir_all(&steam_dir).unwrap();
        fs::write(steam_dir.join("steam.exe"), b"dummy").unwrap();

        let steamapps = steam_dir.join("steamapps");
        let downloading_480 = steamapps.join("downloading").join("480");
        let temp_480 = steamapps.join("temp").join("480");
        let patch_480 = steamapps.join("downloading").join("480.patch");
        fs::create_dir_all(&downloading_480).unwrap();
        fs::create_dir_all(&temp_480).unwrap();
        fs::write(downloading_480.join("corrupted_chunk.bin"), b"corrupted").unwrap();
        fs::write(&patch_480, b"patch data").unwrap();

        // Create stalled ACF (e.g. StateFlags 1026)
        let acf_file = steamapps.join("appmanifest_480.acf");
        fs::write(&acf_file, "\"AppState\"\n{\n\t\"appid\"\t\"480\"\n\t\"StateFlags\"\t\"1026\"\n}\n").unwrap();

        // Put a lua file in config/lua
        let config_lua = steam_dir.join("config").join("lua");
        fs::create_dir_all(&config_lua).unwrap();
        fs::write(config_lua.join("480.lua"), b"addappid(480, 1, \"dummykey\")\nsetmanifestid(480, 99999)\n").unwrap();

        // Put a manifest in root depotcache
        let depotcache = steam_dir.join("depotcache");
        fs::create_dir_all(&depotcache).unwrap();
        fs::write(depotcache.join("480_99999.manifest"), b"binary manifest payload").unwrap();

        let receipt = repair_steam_download_cache_impl(480, Some(steam_dir.to_str().unwrap().to_string())).unwrap();

        assert!(receipt.success);
        assert!(receipt.staging_cleared);
        // Verify staging folders were deleted
        assert!(!downloading_480.exists());
        assert!(!temp_480.exists());
        assert!(!patch_480.exists());
        // Stalled ACF was removed
        assert!(!acf_file.exists());
        // Lua was synced to config/stplug-in
        assert!(steam_dir.join("config").join("stplug-in").join("480.lua").is_file());
        // Manifest was synced to config/depotcache
        assert!(steam_dir.join("config").join("depotcache").join("480_99999.manifest").is_file());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_auto_sync_depotcache_manifests_and_purge_colliding_dlls() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_sync_manifests_{}", std::process::id()));
        let steam_dir = temp_dir.join("Steam");
        fs::create_dir_all(&steam_dir).unwrap();
        fs::write(steam_dir.join("steam.exe"), b"dummy").unwrap();

        // 1. Test colliding DLLs purge
        fs::write(steam_dir.join("dwmapi.dll"), b"fake dwmapi").unwrap();
        fs::write(steam_dir.join("SteamDaddy.dll"), b"fake steam daddy").unwrap();
        fs::write(steam_dir.join("xinput1_4.dll"), b"fake xinput").unwrap();
        let removed = purge_colliding_steam_dlls(&steam_dir);
        assert_eq!(removed.len(), 3);
        assert!(!steam_dir.join("dwmapi.dll").exists());
        assert!(!steam_dir.join("SteamDaddy.dll").exists());
        assert!(!steam_dir.join("xinput1_4.dll").exists());

        // 2. Test auto_sync_depotcache_manifests
        let config_depotcache = steam_dir.join("config").join("depotcache");
        fs::create_dir_all(&config_depotcache).unwrap();
        fs::write(config_depotcache.join("12345_67890.manifest"), b"manifest data").unwrap();
        fs::write(config_depotcache.join("99999_11111.manifest"), b"manifest data 2").unwrap();

        let root_depotcache = steam_dir.join("depotcache");
        assert!(!root_depotcache.join("12345_67890.manifest").exists());

        let synced = auto_sync_depotcache_manifests(&steam_dir, &[steam_dir.clone()]);
        assert_eq!(synced, 2);
        assert!(root_depotcache.join("12345_67890.manifest").is_file());
        assert!(root_depotcache.join("99999_11111.manifest").is_file());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_clear_steam_download_cache_core() {
        let temp_dir = std::env::temp_dir().join(format!(
            "ds_test_cache_clear_{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let steam_dir = temp_dir.join("Steam");
        let steamapps = steam_dir.join("steamapps");
        let downloading = steamapps.join("downloading").join("480");
        let temp = steamapps.join("temp").join("480");
        let httpcache = steam_dir.join("appcache").join("httpcache");
        let common = steamapps.join("common").join("MyGame");
        let depotcache = steam_dir.join("depotcache");

        fs::create_dir_all(&downloading).unwrap();
        fs::create_dir_all(&temp).unwrap();
        fs::create_dir_all(&httpcache).unwrap();
        fs::create_dir_all(&common).unwrap();
        fs::create_dir_all(&depotcache).unwrap();

        fs::write(steam_dir.join("steam.exe"), b"dummy steam").unwrap();
        fs::write(downloading.join("chunk_data.bin"), b"corrupted chunks").unwrap();
        fs::write(temp.join("staging.tmp"), b"staging data").unwrap();
        fs::write(steamapps.join("corrupted.patch"), b"patch file").unwrap();
        fs::write(httpcache.join("http_cdn_cache.dat"), b"cdn cache").unwrap();

        // ACF with content (must be PRESERVED to maintain game sizes!)
        let stale_acf = steamapps.join("appmanifest_123.acf");
        fs::write(&stale_acf, "\"AppState\"\n{\n\t\"appid\"\t\"123\"\n\t\"StateFlags\"\t\"1026\"\n}\n").unwrap();

        // Fully installed ACF (StateFlags = 4, must be PRESERVED!)
        let good_acf = steamapps.join("appmanifest_456.acf");
        fs::write(&good_acf, "\"AppState\"\n{\n\t\"appid\"\t\"456\"\n\t\"StateFlags\"\t\"4\"\n}\n").unwrap();

        // Corrupted 0-byte ACF (should be cleaned)
        let zero_byte_acf = steamapps.join("appmanifest_789.acf");
        fs::write(&zero_byte_acf, b"").unwrap();

        // LUA scripts (must be PRESERVED so SteamTools games are never wiped out!)
        let stplugin_dir = steam_dir.join("config").join("stplug-in");
        fs::create_dir_all(&stplugin_dir).unwrap();
        let dummy_lua = stplugin_dir.join("4704690.lua");
        fs::write(&dummy_lua, b"addappid(4704690, 1, \"0000000000000000000000000000000000000000000000000000000000000000\")\n").unwrap();

        let valid_lua = stplugin_dir.join("1966720.lua");
        fs::write(&valid_lua, b"addappid(1966720)\nsetmanifestid(1966721, \"4861510547912001926\")\n").unwrap();

        // Critical safety: common files and depot manifests must be preserved!
        let game_exe = common.join("game.exe");
        let manifest = depotcache.join("480_12345.manifest");
        fs::write(&game_exe, b"game executable").unwrap();
        fs::write(&manifest, b"depot manifest").unwrap();

        let receipt = clear_steam_download_cache_core(&steam_dir);
        assert!(receipt.success);
        assert!(receipt.items_cleared >= 3);
        assert!(receipt.bytes_cleared > 0);

        // Downloading & temp items cleared
        assert!(!downloading.join("chunk_data.bin").exists());
        assert!(!temp.join("staging.tmp").exists());
        assert!(!steamapps.join("corrupted.patch").exists());

        // Good files, ACFs, and LUAs preserved
        assert!(stale_acf.is_file());
        assert!(good_acf.is_file());
        assert!(zero_byte_acf.is_file());
        assert!(dummy_lua.is_file());
        assert!(valid_lua.is_file());
        assert!(game_exe.is_file());
        assert_eq!(fs::read(&game_exe).unwrap(), b"game executable");
        assert!(manifest.is_file());
        assert_eq!(fs::read(&manifest).unwrap(), b"depot manifest");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_ensure_opensteamtool_manifest_config_and_stale_acf() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_ost_manifest_{}", std::process::id()));
        let steam_dir = temp_dir.join("Steam");
        fs::create_dir_all(&steam_dir).unwrap();

        // 1. Ensure config files generation
        ensure_opensteamtool_manifest_config(&steam_dir).unwrap();
        let toml_file = steam_dir.join("opensteamtool.toml");
        assert!(toml_file.is_file());
        let toml_content = fs::read_to_string(&toml_file).unwrap();
        assert!(toml_content.contains("url = \"steamrun\""));

        let lua_file = steam_dir.join("config").join("lua").join("manifest.lua");
        let stplugin_lua_file = steam_dir.join("config").join("stplug-in").join("manifest.lua");
        assert!(lua_file.is_file());
        assert!(stplugin_lua_file.is_file());
        let lua_content = fs::read_to_string(&lua_file).unwrap();
        assert!(lua_content.contains("fetch_manifest_code"));
        assert!(lua_content.contains("manifest.steam.run"));
        assert!(lua_content.contains("gmrc.wudrm.com"));

        // 2. Test clean_stale_appmanifest
        let steamapps = steam_dir.join("steamapps");
        fs::create_dir_all(&steamapps).unwrap();

        // Stale ACF (StateFlags = 1026 -> downloading/updating)
        let stale_acf = steamapps.join("appmanifest_123.acf");
        fs::write(&stale_acf, "\"AppState\"\n{\n\t\"appid\"\t\"123\"\n\t\"StateFlags\"\t\"1026\"\n}\n").unwrap();
        // Fully installed ACF (StateFlags = 4)
        let good_acf = steamapps.join("appmanifest_456.acf");
        fs::write(&good_acf, "\"AppState\"\n{\n\t\"appid\"\t\"456\"\n\t\"StateFlags\"\t\"4\"\n}\n").unwrap();

        let removed_stale = clean_stale_appmanifest(&steam_dir, 123);
        assert_eq!(removed_stale, 1);
        assert!(!stale_acf.exists());

        let removed_good = clean_stale_appmanifest(&steam_dir, 456);
        assert_eq!(removed_good, 0);
        assert!(good_acf.exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_merge_key_vdf_files_preserves_existing_keys() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_merge_keys_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let dest = temp_dir.join("dest_key.vdf");
        let incoming = temp_dir.join("incoming_key.vdf");

        // Existing key.vdf with valid game depot keys
        fs::write(
            &dest,
            "\"depots\"\n{\n    \"1091501\"\n    {\n        \"DecryptionKey\" \"aabbcc112233\"\n    }\n}\n",
        )
        .unwrap();

        // Incoming key.vdf with a new key and a dummy zero key for 1091501
        fs::write(
            &incoming,
            "\"depots\"\n{\n    \"1091501\"\n    {\n        \"DecryptionKey\" \"0000000000000000000000000000000000000000000000000000000000000000\"\n    }\n    \"228988\"\n    {\n        \"DecryptionKey\" \"445566778899\"\n    }\n}\n",
        )
        .unwrap();

        merge_key_vdf_files(&dest, &incoming).unwrap();

        let result = fs::read_to_string(&dest).unwrap();
        let mut keys = BTreeMap::new();
        parse_vdf_depot_keys(&result, &mut keys);

        // Crucial: 1091501 MUST keep its real key and NOT be overwritten with zeros!
        assert_eq!(keys.get("1091501").unwrap(), "aabbcc112233");
        // New key 228988 was merged
        assert_eq!(keys.get("228988").unwrap(), "445566778899");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_is_package_placeholder_detection() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_placeholder_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        // 1. Placeholder with README notice and dummy key
        let readme_file = temp_dir.join("README.txt");
        fs::write(
            &readme_file,
            b"[NOTICE]\nThis AppID has not yet been verified in the official ManifestHub repository.\nThe files in this ZIP are generic placeholder templates (default 000...000 key).",
        )
        .unwrap();
        let key_file = temp_dir.join("key.vdf");
        fs::write(
            &key_file,
            b"\"depots\"\n{\n  \"4704690\"\n  {\n    \"DecryptionKey\" \"0000000000000000000000000000000000000000000000000000000000000000\"\n  }\n}",
        )
        .unwrap();

        let placeholder_candidates = vec![
            FileCandidate {
                abs_path: temp_dir.join("4704690.lua"),
                filename: "4704690.lua".to_string(),
                extension: "lua".to_string(),
            },
            FileCandidate {
                abs_path: key_file,
                filename: "key.vdf".to_string(),
                extension: "vdf".to_string(),
            },
        ];

        let (is_ph, reason) = is_package_placeholder(&placeholder_candidates, &temp_dir);
        assert!(is_ph);
        assert!(reason.unwrap().contains("not yet been verified"));

        // 2. Legitimate game with manifest and real key
        let real_key_file = temp_dir.join("key_real.vdf");
        fs::write(
            &real_key_file,
            b"\"depots\"\n{\n  \"1091501\"\n  {\n    \"DecryptionKey\" \"abcdef0123456789\"\n  }\n}",
        )
        .unwrap();
        let legit_candidates = vec![
            FileCandidate {
                abs_path: temp_dir.join("1091500.lua"),
                filename: "1091500.lua".to_string(),
                extension: "lua".to_string(),
            },
            FileCandidate {
                abs_path: temp_dir.join("1091501_12345.manifest"),
                filename: "1091501_12345.manifest".to_string(),
                extension: "manifest".to_string(),
            },
            FileCandidate {
                abs_path: real_key_file,
                filename: "key.vdf".to_string(),
                extension: "vdf".to_string(),
            },
        ];

        // Clean directory of notice
        let _ = fs::remove_file(&readme_file);
        let (is_ph_legit, reason_legit) = is_package_placeholder(&legit_candidates, &temp_dir);
        assert!(!is_ph_legit);
        assert!(reason_legit.is_none());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_detect_app_id_and_depot_id() {
        assert_eq!(detect_app_id_from_lua(Path::new("1091500.lua")), Some(1091500));
        assert_eq!(detect_depot_id_from_manifest(Path::new("1091501_123456789.manifest")), Some(1091501));
        assert_eq!(detect_depot_id_from_manifest(Path::new("invalid.manifest")), None);

        let temp_dir = std::env::temp_dir().join(format!("ds_test_detect_lua_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();
        let custom_lua = temp_dir.join("custom_script.lua");
        fs::write(
            &custom_lua,
            "-- comment\naddappid(1174180, 1, \"aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899\")\n",
        )
        .unwrap();
        assert_eq!(detect_app_id_from_lua(&custom_lua), Some(1174180));
        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_clean_stale_appmanifest_handles_spaces_and_stale_manifest_purge() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_spaces_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let steam_dir = temp_dir.join("Steam");
        let steamapps = steam_dir.join("steamapps");
        let game_dir = steamapps.join("common").join("Black Myth Wukong");
        let stplugin_dir = steam_dir.join("config").join("stplug-in");
        let lua_dir = steam_dir.join("config").join("lua");
        let config_depot = steam_dir.join("config").join("depotcache");
        let root_depot = steam_dir.join("depotcache");
        fs::create_dir_all(&game_dir).unwrap();
        fs::create_dir_all(&stplugin_dir).unwrap();
        fs::create_dir_all(&lua_dir).unwrap();
        fs::create_dir_all(&config_depot).unwrap();
        fs::create_dir_all(&root_depot).unwrap();
        fs::write(steam_dir.join("steam.exe"), b"dummy").unwrap();
        fs::write(game_dir.join("b1.exe"), b"game").unwrap();

        // Active download ACF with spaces in installdir must NOT be deleted
        let acf_path = steamapps.join("appmanifest_2358720.acf");
        fs::write(
            &acf_path,
            "\"AppState\"\n{\n\t\"appid\"\t\"2358720\"\n\t\"StateFlags\"\t\"1026\"\n\t\"installdir\"\t\t\"Black Myth Wukong\"\n}\n",
        )
        .unwrap();
        assert_eq!(clean_stale_appmanifest(&steam_dir, 2358720), 0);
        assert!(acf_path.is_file());

        // Old manifest for depot 2358721 should be removed when installing newer manifest
        let old_manifest = config_depot.join("2358721_111111.manifest");
        let old_root_manifest = root_depot.join("2358721_111111.manifest");
        let unrelated_manifest = root_depot.join("9999999_111111.manifest");
        fs::write(&old_manifest, b"old").unwrap();
        fs::write(&old_root_manifest, b"old").unwrap();
        fs::write(&unrelated_manifest, b"keep").unwrap();

        let incoming_lua = temp_dir.join("2358720.lua");
        let incoming_manifest = temp_dir.join("2358721_222222.manifest");
        fs::write(&incoming_lua, b"addappid(2358720)\n").unwrap();
        fs::write(&incoming_manifest, b"new").unwrap();

        let candidates = vec![
            FileCandidate {
                abs_path: incoming_lua,
                filename: "2358720.lua".to_string(),
                extension: "lua".to_string(),
            },
            FileCandidate {
                abs_path: incoming_manifest,
                filename: "2358721_222222.manifest".to_string(),
                extension: "manifest".to_string(),
            },
        ];

        execute_transactional_install(
            &candidates,
            2358720,
            &steam_dir,
            &stplugin_dir,
            &lua_dir,
            &config_depot,
            &root_depot,
            true,
            &temp_dir,
        )
        .unwrap();

        assert!(!old_manifest.exists());
        assert!(!old_root_manifest.exists());
        assert!(config_depot.join("2358721_222222.manifest").is_file());
        assert!(root_depot.join("2358721_222222.manifest").is_file());
        assert!(unrelated_manifest.is_file());

        // Inline comment hex string must not overwrite/inject key
        let mut keys = BTreeMap::new();
        extract_depot_keys_from_lua(
            "addappid(12345) -- old \"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\"\n",
            &mut keys,
        );
        assert!(keys.is_empty());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_import_game_files_safeguards_and_import() {
        let temp_steam = std::env::temp_dir().join(format!("test_deadstream_import_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_steam);
        fs::create_dir_all(temp_steam.join("steamapps")).unwrap();
        fs::write(temp_steam.join("steam.exe"), b"dummy").unwrap();
        fs::create_dir_all(temp_steam.join("config").join("lua")).unwrap();

        // 1. Test invalid file rejection (.exe)
        let inputs_invalid = vec![
            ImportFileInput {
                name: "malicious.exe".to_string(),
                path: None,
                bytes: Some(vec![0x4D, 0x5A, 0x90]),
            }
        ];
        let err = import_game_files_impl(inputs_invalid, Some(temp_steam.to_str().unwrap().to_string())).unwrap_err();
        assert!(err.contains("Check your file and try again"));

        // 2. Test valid Lua import
        let lua_bytes = b"addappid(730)\nsetmanifestid(731, \"123456789\", 0)\n".to_vec();
        let inputs_valid = vec![
            ImportFileInput {
                name: "730.lua".to_string(),
                path: None,
                bytes: Some(lua_bytes),
            }
        ];
        let res = import_game_files_impl(inputs_valid, Some(temp_steam.to_str().unwrap().to_string())).unwrap();
        assert!(res.success);
        assert_eq!(res.app_id, Some(730));
        assert_eq!(res.lua_files_copied, 1);
        assert!(temp_steam.join("config").join("lua").join("730.lua").exists());
        assert!(temp_steam.join("config").join("stplug-in").join("730.lua").exists());

        let _ = fs::remove_dir_all(&temp_steam);
    }

    #[test]
    fn test_extract_depot_keys_and_title_from_lua() {
        let sample_lua = r#"-- Downloaded using DepotBox - https://depotbox.lol/
-- Original file: 3768760.lua
--Gamename 007 First Light
addappid(3768760, 1, "6f7c66b16f0ee1cfe2e337a85cf54359c812b65f322a21fbd1c9725197e60062") --Mainappid 007 First Light
addappid(3768761, 1, "8284c5e8921ec5acbe53f4d45af0260905841dc698ca179dd218ce5a2657ef09") --Main Windows Depot 007 First Light
setManifestid(3768761, "1478322893789026911", 53240286064)
--Share Depots
addappid(228989, 1, "ad69276eb476cf06c40312df7376d63deac0c838b9a2767005be8bb306ffb853") --Share Windows Depot Steamworks Common Redistributables
setManifestid(228989, "5753583882400741046", 25108528)
addappid(3950810) --Dlcname 007 First Light - Gleaming Earphones (Gadget Skin)
"#;

        let mut keys = BTreeMap::new();
        extract_depot_keys_from_lua(sample_lua, &mut keys);

        assert_eq!(keys.len(), 3);
        assert_eq!(
            keys.get("3768760").unwrap(),
            "6f7c66b16f0ee1cfe2e337a85cf54359c812b65f322a21fbd1c9725197e60062"
        );
        assert_eq!(
            keys.get("3768761").unwrap(),
            "8284c5e8921ec5acbe53f4d45af0260905841dc698ca179dd218ce5a2657ef09"
        );
        assert_eq!(
            keys.get("228989").unwrap(),
            "ad69276eb476cf06c40312df7376d63deac0c838b9a2767005be8bb306ffb853"
        );

        let title = extract_game_title_from_lua(sample_lua);
        assert_eq!(title.as_deref(), Some("007 First Light"));
    }

    #[test]
    fn test_check_game_import_conflicts() {
        let temp_steam = std::env::temp_dir().join(format!("test_deadstream_conflict_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_steam);
        fs::create_dir_all(temp_steam.join("steamapps")).unwrap();
        fs::write(temp_steam.join("steam.exe"), b"dummy").unwrap();
        fs::create_dir_all(temp_steam.join("config").join("lua")).unwrap();
        fs::create_dir_all(temp_steam.join("config").join("stplug-in")).unwrap();

        let lua_bytes = b"--Gamename Test Game\naddappid(550)\nsetmanifestid(551, \"999\", 0)\n".to_vec();
        let inputs = vec![
            ImportFileInput {
                name: "550.lua".to_string(),
                path: None,
                bytes: Some(lua_bytes.clone()),
            }
        ];

        // 1. Initial check: should have no conflicts
        let check_before = check_game_import_conflicts_impl(inputs.clone(), Some(temp_steam.to_str().unwrap().to_string())).unwrap();
        assert!(!check_before.has_conflict);
        assert_eq!(check_before.app_id, Some(550));
        assert_eq!(check_before.game_title.as_deref(), Some("Test Game"));
        assert!(check_before.conflicting_files.is_empty());

        // 2. Perform import
        let res = import_game_files_impl(inputs.clone(), Some(temp_steam.to_str().unwrap().to_string())).unwrap();
        assert!(res.success);

        // 3. Second check with same files: should report conflict
        let check_after = check_game_import_conflicts_impl(inputs, Some(temp_steam.to_str().unwrap().to_string())).unwrap();
        assert!(check_after.has_conflict);
        assert_eq!(check_after.app_id, Some(550));
        assert!(check_after.is_game_installed);
        assert!(check_after.conflicting_files.contains(&"550.lua".to_string()));

        let _ = fs::remove_dir_all(&temp_steam);
    }

    #[test]
    fn test_evaluate_better_steam_tools_status_manual_and_missing_cases() {
        let temp_steam = std::env::temp_dir().join(format!("test_bst_status_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_steam);
        fs::create_dir_all(temp_steam.join("config")).unwrap();

        let ost_bytes = b"opensteamtool-v111-payload";
        let dwm_bytes = b"dwmapi-v111-payload";
        let ost_path = temp_steam.join("OpenSteamTool.dll");
        let dwm_path = temp_steam.join("dwmapi.dll");
        fs::write(&ost_path, ost_bytes).unwrap();
        fs::write(&dwm_path, dwm_bytes).unwrap();
        let ost_sha = compute_sha256(&ost_path).unwrap();
        let dwm_sha = compute_sha256(&dwm_path).unwrap();

        let mut dll_hashes = HashMap::new();
        dll_hashes.insert("OpenSteamTool.dll".to_owned(), ost_sha.clone());
        dll_hashes.insert("dwmapi.dll".to_owned(), dwm_sha.clone());

        let remote = RemoteBetterSteamToolsLatest {
            success: true,
            version: Some("v1.1.1".to_owned()),
            release_name: Some("BetterSteamTools v1.1.1".to_owned()),
            zip_sha: Some("abc123def".to_owned()),
            archive_sha256: Some("deadbeef".to_owned()),
            size: Some(938617),
            commit_message: Some("update".to_owned()),
            dll_hashes: dll_hashes.clone(),
        };

        // 1. Not installed at all -> needs_install = true, update_available = false
        let _ = fs::remove_file(&ost_path);
        let _ = fs::remove_file(&dwm_path);
        let fresh = evaluate_better_steam_tools_status(&temp_steam, Some((&remote, "https://api.example")));
        assert!(!fresh.is_installed);
        assert!(fresh.needs_install);
        assert!(!fresh.update_available);
        assert_eq!(fresh.download_url.as_deref(), Some("https://api.example/api/bettersteamtools?v=abc123def"));

        // 2. Manual install matching latest DLL hashes (no marker file yet) -> recognized & synced silently
        fs::write(&ost_path, ost_bytes).unwrap();
        fs::write(&dwm_path, dwm_bytes).unwrap();
        let manual_current = evaluate_better_steam_tools_status(&temp_steam, Some((&remote, "https://api.example")));
        assert!(manual_current.is_installed);
        assert!(!manual_current.needs_install);
        assert!(!manual_current.update_available);
        assert!(manual_current.is_manual_install);
        assert_eq!(manual_current.current_version.as_deref(), Some("v1.1.1"));
        assert!(better_steam_tools_marker_path(&temp_steam).is_file());

        // 3. Outdated manual install (stale OpenSteamTool.dll bytes, remove marker) -> update_available = true
        let _ = fs::remove_file(better_steam_tools_marker_path(&temp_steam));
        fs::write(&ost_path, b"old-opensteamtool-v109").unwrap();
        let manual_old = evaluate_better_steam_tools_status(&temp_steam, Some((&remote, "https://api.example")));
        assert!(manual_old.is_installed);
        assert!(!manual_old.needs_install);
        assert!(manual_old.update_available);
        assert!(manual_old.is_manual_install);

        assert!(should_install_better_steam_tools(&fresh));
        assert!(!should_install_better_steam_tools(&manual_current));
        assert!(should_install_better_steam_tools(&manual_old));

        let offline_installed = evaluate_better_steam_tools_status(&temp_steam, None);
        assert!(!should_install_better_steam_tools(&offline_installed));

        let mut no_steam = manual_old.clone();
        no_steam.steam_found = false;
        assert!(!should_install_better_steam_tools(&no_steam));

        let _ = fs::remove_dir_all(&temp_steam);
    }
}
