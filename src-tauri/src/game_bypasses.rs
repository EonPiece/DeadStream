use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    thread,
    time::Duration,
};
use tauri::{path::BaseDirectory, AppHandle, Emitter, Manager};

use crate::installer::get_backend_api_url;

const MAX_PROCESS_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_LISTING_LINE_BYTES: usize = 64 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameBypassFile {
    #[serde(
        alias = "filename",
        alias = "fileName",
        alias = "file_name",
        alias = "file"
    )]
    pub name: String,
    #[serde(alias = "downloadUrl", alias = "download_url", alias = "download")]
    pub url: String,
    #[serde(default)]
    pub size: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameBypassInfo {
    pub success: bool,
    #[serde(default, alias = "id", alias = "appId", alias = "appid")]
    pub appid: Option<String>,
    #[serde(default)]
    pub files: Vec<GameBypassFile>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineFixInfo {
    pub success: bool,
    #[serde(default)]
    pub has_fix: bool,
    pub name: Option<String>,
    pub direct_url: Option<String>,
    pub raw_file_name: Option<String>,
    pub version: Option<String>,
    #[serde(default)]
    pub generic: bool,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameBypassInstallReceipt {
    pub app_id: u32,
    pub target_folder: String,
    pub downloaded_file_count: usize,
    pub extracted_archives: Vec<String>,
    pub kept_loose_file_count: usize,
    pub deleted_archive_file_count: usize,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameBypassProgress {
    pub app_id: u32,
    pub phase: String, // "downloading" | "extracting" | "complete" | "error"
    pub current_file: usize,
    pub total_files: usize,
    pub file_name: String,
    pub file_bytes_downloaded: u64,
    pub file_bytes_total: Option<u64>,
    pub percent: u8,
    pub message: String,
}

struct ProcessOutput {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

struct DownloadCleanupGuard {
    paths: Vec<PathBuf>,
    armed: bool,
}

impl DownloadCleanupGuard {
    fn new(capacity: usize) -> Self {
        Self {
            paths: Vec::with_capacity(capacity),
            armed: true,
        }
    }

    fn track(&mut self, path: PathBuf) {
        self.paths.push(path);
    }

    fn disarm(&mut self) {
        self.armed = false;
    }

    fn cleanup_all(&mut self) -> Result<usize, String> {
        let result = cleanup_files(&self.paths);
        if result.is_ok() {
            self.armed = false;
        }
        result
    }

    fn cleanup_archives_only(&mut self) -> Result<(usize, usize), String> {
        let mut deleted = 0;
        let mut kept = 0;
        let mut failures = Vec::new();

        for path in self.paths.iter().rev() {
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();

            if is_archive_container(file_name) {
                match fs::remove_file(path) {
                    Ok(()) => deleted += 1,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => failures.push(format!("'{}': {error}", path.display())),
                }
            } else {
                kept += 1;
            }
        }

        if failures.is_empty() {
            self.armed = false;
            Ok((deleted, kept))
        } else {
            Err(format!(
                "Could not delete downloaded archive containers: {}",
                failures.join("; ")
            ))
        }
    }
}

impl Drop for DownloadCleanupGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = cleanup_files(&self.paths);
        }
    }
}

fn emit_progress(
    app: &AppHandle,
    app_id: u32,
    phase: &str,
    current_file: usize,
    total_files: usize,
    file_name: &str,
    file_bytes_downloaded: u64,
    file_bytes_total: Option<u64>,
    percent: u8,
    message: &str,
) {
    let payload = GameBypassProgress {
        app_id,
        phase: phase.to_string(),
        current_file,
        total_files,
        file_name: file_name.to_string(),
        file_bytes_downloaded,
        file_bytes_total,
        percent,
        message: message.to_string(),
    };
    let _ = app.emit("game-bypass-progress", &payload);
}

/// Normalizes a target path (e.g. if pointing to an .exe or file, extracts its parent directory)
pub fn normalize_target_folder(raw_path: &Path) -> PathBuf {
    let base = if raw_path.is_file()
        || raw_path
            .extension()
            .map_or(false, |ext| ext.eq_ignore_ascii_case("exe") || ext.eq_ignore_ascii_case("dll"))
    {
        raw_path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| raw_path.to_path_buf())
    } else {
        raw_path.to_path_buf()
    };

    // If the base directory does not contain steam_api or OnlineFix DLLs,
    // check common subdirectories where games place their binaries (e.g. Game/, Binaries/Win64/, bin/)
    if !base.join("steam_api64.dll").is_file()
        && !base.join("steam_api.dll").is_file()
        && !base.join("OnlineFix64.dll").is_file()
        && !base.join("OnlineFix.dll").is_file()
    {
        for sub in &["Game", "game", "bin", "Bin", "Binaries/Win64", "binaries/win64"] {
            let candidate = base.join(sub);
            if candidate.is_dir()
                && (candidate.join("steam_api64.dll").is_file()
                    || candidate.join("steam_api.dll").is_file()
                    || candidate.join("OnlineFix64.dll").is_file()
                    || candidate.join("OnlineFix.dll").is_file())
            {
                return candidate;
            }
        }
    }

    base
}

/// Queries the backend API (`/api/bypass?id=<app_id>`) for game bypass availability and files.
/// Automatically uses the configured backend API URL from preferences.
pub async fn check_game_bypass_impl(app_id: u32) -> Result<GameBypassInfo, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required to check for a game bypass.".to_owned());
    }

    let base_url = get_backend_api_url();
    let sanitized_base = base_url.replace("deadsteam-backend.unt1tletalks.workers.dev", "deadstream-backend.unt1tletalks.workers.dev");
    let base = sanitized_base.trim().trim_end_matches('/');
    let url = if base.ends_with("/api") {
        format!("{base}/bypass?id={app_id}")
    } else {
        format!("{base}/api/bypass?id={app_id}")
    };

    let client = crate::installer::shared_http_client();

    let mut response_res = client.get(&url).send().await;

    // Fallback to official production backend if custom URL failed
    if (response_res.is_err() || response_res.as_ref().map(|r| r.status() == reqwest::StatusCode::NOT_FOUND).unwrap_or(false))
        && !url.starts_with(crate::installer::DEFAULT_BACKEND_API_URL)
    {
        let fallback_url = format!("{}/api/bypass?id={app_id}", crate::installer::DEFAULT_BACKEND_API_URL);
        if let Ok(fallback_resp) = client.get(&fallback_url).send().await {
            if fallback_resp.status().is_success() {
                response_res = Ok(fallback_resp);
            }
        }
    }

    let response = response_res.map_err(|e| format!("Failed to query game bypass API at {url}: {e}"))?;

    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        if let Ok(info) = response.json::<GameBypassInfo>().await {
            return Ok(info);
        }
        return Ok(GameBypassInfo {
            success: false,
            appid: Some(app_id.to_string()),
            files: Vec::new(),
            message: Some(format!("No game bypass available for App ID {app_id}")),
        });
    }

    if !status.is_success() {
        return Err(format!("Game bypass API returned HTTP {status}"));
    }

    let info = response
        .json::<GameBypassInfo>()
        .await
        .map_err(|e| format!("Failed to parse game bypass API response: {e}"))?;

    Ok(info)
}

/// Full end-to-end installation of a game bypass by App ID.
/// Automatically checks the backend API, locates the game's installed directory,
/// downloads the bypass files, extracts them, and cleans up temporary archives.
pub async fn install_game_bypass_impl(
    app: AppHandle,
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<GameBypassInstallReceipt, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required to install a game bypass.".to_owned());
    }

    // Stop any lingering game process to ensure DLLs are not locked by Windows
    let _ = crate::game_runtime::stop_game_sync(app_id, steam_folder.clone(), custom_target_folder.clone());

    let bypass_info = check_game_bypass_impl(app_id).await?;
    if !bypass_info.success || bypass_info.files.is_empty() {
        return Err(bypass_info.message.unwrap_or_else(|| {
            format!("No game bypass files are available for App ID {app_id}.")
        }));
    }

    let target_folder_path = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => crate::game_runtime::installed_game_directory(app_id, steam_folder)?,
    };

    let target_folder_str = target_folder_path.to_string_lossy().into_owned();
    install_game_bypass_files_impl(app, app_id, bypass_info.files, target_folder_str).await
}

/// Downloads and installs a provided list of bypass files into the target folder.
pub async fn install_game_bypass_files_impl(
    app: AppHandle,
    app_id: u32,
    files: Vec<GameBypassFile>,
    target_folder: String,
) -> Result<GameBypassInstallReceipt, String> {
    if files.is_empty() {
        return Err("The game bypass files list is empty.".to_owned());
    }

    validate_files(&files)?;
    let raw_target_path = PathBuf::from(&target_folder);
    let target_folder_path = normalize_target_folder(&raw_target_path);
    let destination = fs::canonicalize(&target_folder_path).map_err(|error| {
        format!(
            "Could not resolve the selected destination folder '{}': {error}",
            target_folder_path.display()
        )
    })?;
    if !destination.is_dir() {
        return Err(format!(
            "The destination path is not a folder: '{}'",
            destination.display()
        ));
    }

    // Determine extractable primary archives (e.g. .zip, .rar, .7z, .001, .exe)
    let primary_archives: Vec<GameBypassFile> = files
        .iter()
        .filter(|file| is_extractable_primary_archive(&file.name))
        .cloned()
        .collect();

    let seven_zip = if !primary_archives.is_empty() {
        Some(resolve_bundled_7zip(&app)?)
    } else {
        None
    };

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(30 * 60))
        .build()
        .map_err(|error| format!("Could not create the download client: {error}"))?;

    let mut working_files = files.clone();
    let mut downloads = DownloadCleanupGuard::new(working_files.len());
    let mut downloaded_file_count = 0;
    let mut last_url_fetch = std::time::Instant::now();

    for (idx, file) in working_files.clone().into_iter().enumerate() {
        let current_file_number = idx + 1;
        let total_files_count = working_files.len();

        // If URLs were fetched more than 150 seconds ago, proactively refresh remaining URLs
        // to prevent GitHub raw content 5-minute token expiration on slower networks
        if last_url_fetch.elapsed() > Duration::from_secs(150) && app_id != 0 {
            if let Ok(fresh_info) = check_game_bypass_impl(app_id).await {
                if fresh_info.success && !fresh_info.files.is_empty() {
                    for fresh_file in fresh_info.files {
                        if let Some(target) = working_files.iter_mut().find(|f| f.name == fresh_file.name) {
                            target.url = fresh_file.url;
                        }
                    }
                    last_url_fetch = std::time::Instant::now();
                }
            }
        }

        let current_file = working_files[idx].clone();
        let path = destination.join(&current_file.name);
        downloads.track(path.clone());

        let mut download_result = download_file(
            &app,
            app_id,
            &client,
            &current_file,
            &path,
            current_file_number,
            total_files_count,
        ).await;

        // If download failed (e.g. temporary URL expired) and app_id is valid, refresh URLs and retry once
        if download_result.is_err() && app_id != 0 {
            let _ = remove_existing_file(&path);
            if let Ok(fresh_info) = check_game_bypass_impl(app_id).await {
                if let Some(fresh_file) = fresh_info.files.iter().find(|f| f.name == current_file.name) {
                    working_files[idx].url = fresh_file.url.clone();
                    for f in fresh_info.files {
                        if let Some(target) = working_files.iter_mut().find(|w| w.name == f.name) {
                            target.url = f.url;
                        }
                    }
                    last_url_fetch = std::time::Instant::now();
                    download_result = download_file(
                        &app,
                        app_id,
                        &client,
                        &working_files[idx],
                        &path,
                        current_file_number,
                        total_files_count,
                    ).await;
                }
            }
        }

        if let Err(error) = download_result {
            emit_progress(
                &app,
                app_id,
                "error",
                current_file_number,
                total_files_count,
                &file.name,
                0,
                None,
                0,
                &error,
            );
            return Err(with_cleanup_error(
                format!("Could not download '{}': {error}", file.name),
                downloads.cleanup_all(),
            ));
        }
        downloaded_file_count += 1;
    }

    // Extract all primary archives
    let mut extracted_archives = Vec::new();
    if let Some(seven_zip) = seven_zip {
        emit_progress(
            &app,
            app_id,
            "extracting",
            working_files.len(),
            working_files.len(),
            "",
            0,
            None,
            100,
            "Extracting game bypass files...",
        );

        for archive in primary_archives {
            let archive_path = destination.join(&archive.name);
            let archive_name = archive.name.clone();
            let destination_for_extract = destination.clone();
            let seven_zip_path = seven_zip.clone();

            let extraction = tauri::async_runtime::spawn_blocking(move || {
                extract_archive(&seven_zip_path, &archive_path, &destination_for_extract)
            })
            .await
            .map_err(|error| format!("The 7-Zip extraction task failed: {error}"))?;

            if let Err(err) = extraction {
                // On extraction failure, cleanup all downloaded files
                let _ = downloads.cleanup_all();
                emit_progress(
                    &app,
                    app_id,
                    "error",
                    0,
                    working_files.len(),
                    &archive_name,
                    0,
                    None,
                    0,
                    &err,
                );
                return Err(err);
            }

            extracted_archives.push(archive_name);
        }
    }

    // After successful extraction:
    // Delete archive containers (.zip, .rar, .7z, .z01..zNN, .001..NNN, .exe)
    // Keep any non-archive loose files (e.g. raw .dll or config files) that were placed in destination!
    let (deleted_archive_file_count, kept_loose_file_count) = match downloads.cleanup_archives_only() {
        Ok(counts) => counts,
        Err(cleanup_error) => return Err(cleanup_error),
    };

    downloads.disarm();

    // Attach marker file to destination folder to signify bypass has been applied
    write_bypass_marker(&destination, app_id, files.len(), &extracted_archives);

    emit_progress(
        &app,
        app_id,
        "complete",
        working_files.len(),
        working_files.len(),
        "",
        0,
        None,
        100,
        "Game bypass deployed successfully!",
    );

    let message = format!(
        "Game bypass successfully deployed: {downloaded_file_count} file(s) downloaded, {} archive(s) extracted, {kept_loose_file_count} loose file(s) kept, {deleted_archive_file_count} archive container(s) cleaned up.",
        extracted_archives.len()
    );

    Ok(GameBypassInstallReceipt {
        app_id,
        target_folder: destination.to_string_lossy().into_owned(),
        downloaded_file_count,
        extracted_archives,
        kept_loose_file_count,
        deleted_archive_file_count,
        message,
    })
}

pub const GAME_BYPASS_MARKER_FILE: &str = ".deadstream_bypass";

pub fn write_bypass_marker(destination: &Path, app_id: u32, files_count: usize, extracted_archives: &[String]) {
    let marker_path = destination.join(GAME_BYPASS_MARKER_FILE);
    let marker_data = serde_json::json!({
        "appId": app_id,
        "appliedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        "filesCount": files_count,
        "extractedArchives": extracted_archives,
    });
    if let Err(err) = fs::write(&marker_path, marker_data.to_string()) {
        eprintln!("Warning: could not write game bypass marker file: {err}");
    }
}

pub fn is_game_bypass_applied_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<bool, String> {
    if app_id == 0 {
        return Ok(false);
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => match crate::game_runtime::installed_game_directory(app_id, steam_folder) {
            Ok(dir) => dir,
            Err(_) => return Ok(false),
        },
    };

    if !target.is_dir() {
        return Ok(false);
    }

    let target = fs::canonicalize(&target).unwrap_or(target);

    let marker_file = target.join(GAME_BYPASS_MARKER_FILE);
    let alt_marker_file = target.join(".deadstream_bypass.json");
    let legacy_marker = target.join(".deadsteam_bypass");
    let legacy_alt_marker = target.join(".deadsteam_bypass.json");
    Ok(marker_file.is_file() || alt_marker_file.is_file() || legacy_marker.is_file() || legacy_alt_marker.is_file())
}

/// Removes game bypass files, restores any vanilla files saved in `.deadstream_backup`,
/// and deletes the bypass marker.
pub fn remove_game_bypass_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required to remove a game bypass.".to_owned());
    }

    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => crate::game_runtime::installed_game_directory(app_id, steam_folder)?,
    };

    if !target.is_dir() {
        return Err(format!("Destination folder does not exist: {}", target.display()));
    }

    let backup_dir = target.join(".deadstream_backup");
    let mut restored = 0;
    if backup_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&backup_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let file_name = path.file_name().unwrap_or_default();
                let dest_file = target.join(file_name);
                if path.is_file() {
                    if fs::copy(&path, &dest_file).is_ok() {
                        restored += 1;
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&backup_dir);
    }

    let marker_file = target.join(GAME_BYPASS_MARKER_FILE);
    let alt_marker_file = target.join(".deadstream_bypass.json");
    let _ = fs::remove_file(marker_file);
    let _ = fs::remove_file(alt_marker_file);

    Ok(format!(
        "Bypass removed for App ID {app_id} (restored {restored} original file(s))."
    ))
}

pub fn is_archive_container(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if [".zip", ".rar", ".7z", ".exe"]
        .iter()
        .any(|ext| lower.ends_with(ext))
    {
        return true;
    }

    if let Some(ext) = Path::new(&lower).extension().and_then(|e| e.to_str()) {
        let bytes = ext.as_bytes();
        if bytes.len() >= 3 {
            // .z01..z999 companion volumes of a .zip
            if bytes[0] == b'z' && bytes[1..].iter().all(|b| b.is_ascii_digit()) {
                return true;
            }
            // .r00..r999 companion volumes of a .rar
            if bytes[0] == b'r' && bytes[1..].iter().all(|b| b.is_ascii_digit()) {
                return true;
            }
            // .001..999 companion or primary split volumes
            if bytes.iter().all(|b| b.is_ascii_digit()) {
                return true;
            }
        }
    }

    false
}

pub fn is_extractable_primary_archive(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if is_split_companion_volume(&lower) {
        return false;
    }
    if lower.ends_with(".zip") || lower.ends_with(".7z") || lower.ends_with(".exe") {
        return true;
    }
    if lower.ends_with(".001") {
        return true;
    }
    if lower.ends_with(".rar") {
        if is_part_n_rar(&lower) {
            return false;
        }
        return true;
    }
    false
}

fn is_split_companion_volume(lower: &str) -> bool {
    if let Some(ext) = Path::new(lower).extension().and_then(|e| e.to_str()) {
        let bytes = ext.as_bytes();
        if bytes.len() >= 3 {
            // .z01..z999 companion volumes of a .zip
            if bytes[0] == b'z' && bytes[1..].iter().all(|b| b.is_ascii_digit()) {
                return true;
            }
            // .r00..r999 companion volumes of a .rar
            if bytes[0] == b'r' && bytes[1..].iter().all(|b| b.is_ascii_digit()) {
                return true;
            }
            // .002..999 (.001 is primary)
            if bytes.iter().all(|b| b.is_ascii_digit()) && ext != "001" {
                return true;
            }
        }
    }
    is_part_n_rar(lower)
}

fn is_part_n_rar(lower: &str) -> bool {
    if lower.ends_with(".rar") {
        if let Some(stem) = Path::new(lower).file_stem().and_then(|s| s.to_str()) {
            if let Some(idx) = stem.rfind(".part") {
                let part_num_str = &stem[idx + 5..];
                if let Ok(num) = part_num_str.parse::<u32>() {
                    return num > 1;
                }
            }
        }
    }
    false
}

fn validate_files(files: &[GameBypassFile]) -> Result<(), String> {
    let mut names = std::collections::HashSet::with_capacity(files.len());
    for file in files {
        validate_filename(&file.name)?;
        if !names.insert(file.name.to_lowercase()) {
            return Err(format!(
                "The game bypass API returned the filename '{}' more than once (filenames must be unique on Windows)",
                file.name
            ));
        }
        validate_download_url(&file.url)?;
    }
    Ok(())
}

fn validate_filename(name: &str) -> Result<(), String> {
    if name.is_empty() || name == "." || name == ".." {
        return Err("The game bypass API returned an empty or invalid filename".to_owned());
    }
    if name.encode_utf16().count() > 240
        || name.ends_with('.')
        || name.ends_with(' ')
        || name.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
                )
        })
    {
        return Err(format!(
            "The game bypass API returned a filename that is unsafe on Windows: '{name}'"
        ));
    }

    let basename = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(basename.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (basename.len() == 4
            && (basename.starts_with("COM") || basename.starts_with("LPT"))
            && basename.as_bytes()[3].is_ascii_digit()
            && basename.as_bytes()[3] != b'0');
    if reserved {
        return Err(format!(
            "The game bypass API returned a reserved Windows filename: '{name}'"
        ));
    }
    Ok(())
}

fn validate_download_url(value: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(value)
        .map_err(|_| "The game bypass API returned an invalid download URL".to_owned())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("The game bypass API returned an unsupported download URL".to_owned());
    }
    Ok(url)
}

fn remove_existing_file(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() => fs::remove_file(path)
            .map_err(|error| format!("could not remove the existing file: {error}")),
        Ok(metadata) if metadata.file_type().is_symlink() => {
            Err("the existing path is a symbolic link; refusing to replace it".to_owned())
        }
        Ok(_) => Err("the existing path is not a regular file".to_owned()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("could not inspect the existing path: {error}")),
    }
}

async fn download_file(
    app: &AppHandle,
    app_id: u32,
    client: &reqwest::Client,
    file: &GameBypassFile,
    path: &Path,
    current_file: usize,
    total_files: usize,
) -> Result<(), String> {
    let url = validate_download_url(&file.url)?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("request failed: {}", error.without_url()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("server returned HTTP {status}"));
    }
    let expected_length = response.content_length();

    // Atomic download: write to .part file first
    let part_path = path.with_extension(format!(
        "{}.part",
        path.extension().and_then(|e| e.to_str()).unwrap_or("")
    ));
    let _ = fs::remove_file(&part_path);

    let mut output = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&part_path)
        .map_err(|error| format!("could not create the destination file: {error}"))?;

    let mut downloaded = 0u64;
    let mut last_emit = std::time::Instant::now();

    emit_progress(
        app,
        app_id,
        "downloading",
        current_file,
        total_files,
        &file.name,
        0,
        expected_length,
        0,
        &format!("Downloading {} (Part {} of {})", file.name, current_file, total_files),
    );

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("download stream failed: {}", error.without_url()))?
    {
        downloaded = downloaded
            .checked_add(chunk.len() as u64)
            .ok_or_else(|| "download size exceeded the supported limit".to_owned())?;
        output
            .write_all(&chunk)
            .map_err(|error| format!("could not write the downloaded file: {error}"))?;

        if last_emit.elapsed() >= Duration::from_millis(150) {
            let percent = if let Some(total) = expected_length {
                if total > 0 {
                    ((downloaded as f64 / total as f64) * 100.0).min(99.0) as u8
                } else {
                    0
                }
            } else {
                0
            };
            emit_progress(
                app,
                app_id,
                "downloading",
                current_file,
                total_files,
                &file.name,
                downloaded,
                expected_length,
                percent,
                &format!("Downloading {} (Part {} of {})", file.name, current_file, total_files),
            );
            last_emit = std::time::Instant::now();
        }
    }

    output
        .flush()
        .and_then(|()| output.sync_all())
        .map_err(|error| format!("could not finish writing the downloaded file: {error}"))?;
    drop(output);

    if downloaded == 0 {
        let _ = fs::remove_file(&part_path);
        return Err("the server returned an empty file".to_owned());
    }
    if let Some(expected) = expected_length {
        if downloaded != expected {
            let _ = fs::remove_file(&part_path);
            return Err(format!(
                "the download was incomplete ({downloaded} of {expected} bytes received)"
            ));
        }
    }

    // Finalize atomic download: replace destination file with completed .part file
    let _ = fs::remove_file(path);
    fs::rename(&part_path, path)
        .map_err(|e| format!("Could not finalize downloaded file '{}': {e}", file.name))?;

    emit_progress(
        app,
        app_id,
        "downloading",
        current_file,
        total_files,
        &file.name,
        downloaded,
        expected_length,
        100,
        &format!("Downloaded {} (Part {} of {})", file.name, current_file, total_files),
    );

    Ok(())
}

fn cleanup_files(paths: &[PathBuf]) -> Result<usize, String> {
    let mut deleted = 0;
    let mut failures = Vec::new();
    for path in paths.iter().rev() {
        // Also cleanup corresponding .part files if left behind
        let part_path = path.with_extension(format!(
            "{}.part",
            path.extension().and_then(|e| e.to_str()).unwrap_or("")
        ));
        let _ = fs::remove_file(&part_path);

        match fs::remove_file(path) {
            Ok(()) => deleted += 1,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => failures.push(format!("'{}': {error}", path.display())),
        }
    }
    if failures.is_empty() {
        Ok(deleted)
    } else {
        Err(format!(
            "Could not delete all downloaded game bypass files: {}",
            failures.join("; ")
        ))
    }
}

fn with_cleanup_error(primary_error: String, cleanup_result: Result<usize, String>) -> String {
    match cleanup_result {
        Ok(_) => primary_error,
        Err(cleanup_error) => format!("{primary_error}; {cleanup_error}"),
    }
}

fn resolve_bundled_7zip(app: &AppHandle) -> Result<PathBuf, String> {
    let resource_path = app
        .path()
        .resolve("resources/7zip/7z.exe", BaseDirectory::Resource)
        .ok();
    let development_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("7zip")
        .join("7z.exe");
    let executable = resource_path
        .filter(|path| path.is_file())
        .unwrap_or(development_path);
    if !executable.is_file() {
        return Err("The bundled 7-Zip executable is missing".to_owned());
    }
    let library = executable.with_file_name("7z.dll");
    if !library.is_file() {
        return Err("The bundled 7-Zip support library is missing".to_owned());
    }
    Ok(executable)
}

fn extract_archive(executable: &Path, archive: &Path, destination: &Path) -> Result<(), String> {
    validate_archive_listing(executable, archive, destination)?;
    backup_existing_archive_files(executable, archive, destination);

    let output = run_process(
        Command::new(executable)
            .arg("x")
            .arg("-y")
            .arg("-aoa")
            .arg("-bd")
            .arg("-sccUTF-8")
            .arg("-ponline-fix.me")
            .arg(format!("-o{}", destination.display()))
            .arg(archive)
            .stdin(Stdio::null()),
        "start extracting the archive",
    )?;
    if !output.status.success() {
        return Err(format_process_failure(
            "7-Zip failed to extract",
            archive,
            &output,
        ));
    }
    Ok(())
}

/// Backs up any existing files that would be overwritten by archive extraction to `.deadstream_backup/`
fn backup_existing_archive_files(executable: &Path, archive: &Path, destination: &Path) {
    let backup_dir = destination.join(".deadstream_backup");
    if let Ok(output) = Command::new(executable)
        .arg("l")
        .arg("-slt")
        .arg("-sccUTF-8")
        .arg("-bd")
        .arg("-ponline-fix.me")
        .arg(archive)
        .stdin(Stdio::null())
        .output()
    {
        if !output.status.success() {
            return;
        }
        let reader = BufReader::new(&output.stdout[..]);
        for line in reader.lines().flatten() {
            if let Some(entry_path) = line.strip_prefix("Path = ") {
                let norm = entry_path.replace('\\', "/");
                let file_name = Path::new(&norm).file_name().and_then(|n| n.to_str()).unwrap_or("");
                if file_name.is_empty() {
                    continue;
                }
                let existing_file = destination.join(&norm);
                if existing_file.is_file() {
                    let backup_dest = backup_dir.join(file_name);
                    if !backup_dest.exists() {
                        let _ = fs::create_dir_all(&backup_dir);
                        let _ = fs::copy(&existing_file, &backup_dest);
                    }
                }
            }
        }
    }
}

fn validate_archive_listing(
    executable: &Path,
    archive: &Path,
    destination: &Path,
) -> Result<(), String> {
    let mut child = Command::new(executable)
        .arg("l")
        .arg("-slt")
        .arg("-sccUTF-8")
        .arg("-bd")
        .arg("-ponline-fix.me")
        .arg(archive)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start 7-Zip to inspect the archive: {error}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not read 7-Zip archive details".to_owned())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Could not read 7-Zip inspection errors".to_owned())?;
    let destination = destination.to_path_buf();
    let listing_reader = thread::spawn(move || validate_listing_stream(stdout, &destination));
    let stderr_reader = thread::spawn(move || read_capped(stderr));
    let status = child
        .wait()
        .map_err(|error| format!("Could not wait for 7-Zip archive inspection: {error}"))?;
    let listing_result = listing_reader
        .join()
        .map_err(|_| "7-Zip archive inspection reader failed".to_owned())?;
    let stderr = stderr_reader
        .join()
        .map_err(|_| "7-Zip error reader failed".to_owned())?
        .map_err(|error| format!("Could not read 7-Zip output: {error}"))?;

    if !status.success() {
        return Err(format!(
            "7-Zip could not inspect archive '{}': {}",
            archive.file_name().unwrap_or_default().to_string_lossy(),
            process_detail(&stderr).unwrap_or_else(|| format!("process exited with {status}"))
        ));
    }
    listing_result.map(|_| ())
}

fn validate_listing_stream<R: Read>(reader: R, destination: &Path) -> Result<usize, String> {
    let mut reader = BufReader::new(reader);
    let mut line = Vec::new();
    let mut saw_first_block = false;
    let mut current_path: Option<String> = None;
    let mut current_is_link = false;
    let mut current_has_type = false;
    let mut current_has_physical_size = false;
    let mut entries = 0usize;
    let mut first_error = None;

    loop {
        let (bytes_read, line_too_long) = read_listing_line(&mut reader, &mut line)
            .map_err(|error| format!("Could not read 7-Zip archive listing: {error}"))?;
        if bytes_read == 0 {
            break;
        }
        if line_too_long && first_error.is_none() {
            first_error = Some("Archive contains an excessively long listing line".to_owned());
        }
        if line_too_long {
            continue;
        }
        let line = String::from_utf8_lossy(&line).into_owned();

        if let Some(path) = line.strip_prefix("Path = ") {
            if let Some(previous_path) = current_path.take() {
                if !saw_first_block && current_has_type && current_has_physical_size {
                    saw_first_block = true;
                } else {
                    saw_first_block = true;
                    entries += 1;
                    if first_error.is_none() {
                        first_error =
                            validate_archive_entry(&previous_path, current_is_link, destination)
                                .err();
                    }
                }
            }
            current_path = Some(path.to_owned());
            current_is_link = false;
            current_has_type = false;
            current_has_physical_size = false;
        } else if current_path.is_some() {
            if line.starts_with("Type = ") {
                current_has_type = true;
            }
            if line.starts_with("Physical Size = ") {
                current_has_physical_size = true;
            }
            if let Some(target) = line.strip_prefix("Symbolic Link = ") {
                if !target.trim().is_empty() {
                    current_is_link = true;
                }
            } else if let Some(target) = line.strip_prefix("Hard Link = ") {
                if !target.trim().is_empty() {
                    current_is_link = true;
                }
            } else if let Some(target) = line.strip_prefix("Reparse Point = ") {
                if !target.trim().is_empty() {
                    current_is_link = true;
                }
            }
        }
    }

    if let Some(path) = current_path {
        if !saw_first_block && current_has_type && current_has_physical_size {
            saw_first_block = true;
        } else {
            saw_first_block = true;
            entries += 1;
            if first_error.is_none() {
                first_error = validate_archive_entry(&path, current_is_link, destination).err();
            }
        }
    }

    if !saw_first_block {
        return Err("7-Zip returned an invalid archive listing".to_owned());
    }
    if let Some(error) = first_error {
        return Err(error);
    }
    Ok(entries)
}

fn read_listing_line<R: BufRead>(reader: &mut R, line: &mut Vec<u8>) -> io::Result<(usize, bool)> {
    line.clear();
    let mut total = 0usize;
    let mut exceeded_limit = false;
    loop {
        let (consumed, has_newline, chunk) = {
            let buffer = reader.fill_buf()?;
            if buffer.is_empty() {
                return Ok((total, exceeded_limit));
            }
            let newline = buffer.iter().position(|byte| *byte == b'\n');
            let consumed = newline.map(|index| index + 1).unwrap_or(buffer.len());
            (consumed, newline.is_some(), buffer[..consumed].to_vec())
        };
        total = total.saturating_add(consumed);
        let remaining = MAX_LISTING_LINE_BYTES.saturating_sub(line.len());
        let retained = chunk.len().min(remaining);
        line.extend_from_slice(&chunk[..retained]);
        if retained < chunk.len() {
            exceeded_limit = true;
        }
        reader.consume(consumed);
        if has_newline {
            if line.last() == Some(&b'\n') {
                line.pop();
            }
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            return Ok((total, exceeded_limit));
        }
    }
}

fn validate_archive_entry(path: &str, is_link: bool, destination: &Path) -> Result<(), String> {
    if is_link {
        return Err(format!(
            "Archive entry '{}' is a link; link entries are not extracted",
            path
        ));
    }
    if path.is_empty()
        || path.starts_with('/')
        || path.starts_with('\\')
        || path.contains(':')
        || path.chars().any(char::is_control)
    {
        return Err(format!("Archive contains an unsafe entry path: '{path}'"));
    }

    let normalized = path.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(format!("Archive contains an unsafe entry path: '{path}'"));
    }

    let mut output_path = destination.to_path_buf();
    let components = trimmed.split('/').collect::<Vec<_>>();
    for (index, component) in components.iter().enumerate() {
        if component.is_empty() || *component == ".." {
            return Err(format!("Archive contains an unsafe entry path: '{path}'"));
        }
        if *component == "." {
            continue;
        }
        validate_filename_component(component)
            .map_err(|()| format!("Archive contains an unsafe entry path: '{path}'"))?;
        output_path.push(component);

        match fs::symlink_metadata(&output_path) {
            Ok(metadata) => {
                if is_link_or_reparse_point(&metadata) {
                    return Err(format!(
                        "Archive entry '{}' would pass through an existing link",
                        path
                    ));
                }
                let is_last = index + 1 == components.len();
                if !is_last && !metadata.is_dir() {
                    return Err(format!(
                        "Archive entry '{}' has an existing non-folder parent",
                        path
                    ));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "Could not inspect the destination for archive entry '{}': {error}",
                    path
                ));
            }
        }
    }
    Ok(())
}

fn validate_filename_component(component: &str) -> Result<(), ()> {
    if component.is_empty()
        || component == "."
        || component == ".."
        || component.ends_with('.')
        || component.ends_with(' ')
        || component.encode_utf16().count() > 255
        || component.chars().any(|character| {
            character.is_control() || matches!(character, '<' | '>' | ':' | '"' | '|' | '?' | '*')
        })
    {
        return Err(());
    }
    let basename = component
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(basename.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (basename.len() == 4
            && (basename.starts_with("COM") || basename.starts_with("LPT"))
            && basename.as_bytes()[3].is_ascii_digit()
            && basename.as_bytes()[3] != b'0');
    if reserved {
        return Err(());
    }
    Ok(())
}

fn is_link_or_reparse_point(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return metadata.file_attributes() & 0x400 != 0;
    }
    #[cfg(not(windows))]
    false
}

fn run_process(command: &mut Command, description: &str) -> Result<ProcessOutput, String> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not {description}: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not read 7-Zip output".to_owned())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Could not read 7-Zip errors".to_owned())?;
    let stdout_reader = thread::spawn(move || read_capped(stdout));
    let stderr_reader = thread::spawn(move || read_capped(stderr));
    let status = child
        .wait()
        .map_err(|error| format!("Could not wait for 7-Zip: {error}"))?;
    let stdout = stdout_reader
        .join()
        .map_err(|_| "7-Zip output reader failed".to_owned())?
        .map_err(|error| format!("Could not read 7-Zip output: {error}"))?;
    let stderr = stderr_reader
        .join()
        .map_err(|_| "7-Zip error reader failed".to_owned())?
        .map_err(|error| format!("Could not read 7-Zip errors: {error}"))?;
    Ok(ProcessOutput {
        status,
        stdout,
        stderr,
    })
}

fn read_capped<R: Read>(mut reader: R) -> io::Result<Vec<u8>> {
    let mut retained = Vec::with_capacity(MAX_PROCESS_OUTPUT_BYTES);
    let mut buffer = [0u8; 8192];
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        let remaining = MAX_PROCESS_OUTPUT_BYTES.saturating_sub(retained.len());
        retained.extend_from_slice(&buffer[..count.min(remaining)]);
    }
    Ok(retained)
}

fn format_process_failure(action: &str, archive: &Path, output: &ProcessOutput) -> String {
    let name = archive.file_name().unwrap_or_default().to_string_lossy();
    let detail = process_detail(&output.stderr)
        .or_else(|| process_detail(&output.stdout))
        .unwrap_or_else(|| format!("7-Zip exited with {}", output.status));
    format!("{action} archive '{name}': {detail}")
}

fn process_detail(output: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(output);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut chars = trimmed.chars().collect::<Vec<_>>();
    if chars.len() > 2000 {
        chars.drain(..chars.len() - 2000);
        Some(format!("…{}", chars.into_iter().collect::<String>()))
    } else {
        Some(trimmed.to_owned())
    }
}

pub const ONLINE_FIX_MARKER_FILE: &str = ".deadstream_onlinefix";

pub fn write_online_fix_marker(
    destination: &Path,
    app_id: u32,
    game_title: &str,
    file_name: &str,
) {
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let marker_json = serde_json::json!({
        "appId": app_id,
        "gameTitle": game_title,
        "file": file_name,
        "appliedAtSecs": now_secs,
    });
    let serialized = marker_json.to_string();
    let _ = fs::write(destination.join(".deadstream_onlinefix.json"), &serialized);
    let _ = fs::write(destination.join(ONLINE_FIX_MARKER_FILE), &serialized);
}

pub async fn check_online_fix_impl(game_title: String) -> Result<OnlineFixInfo, String> {
    let title = game_title.trim();
    if title.is_empty() {
        return Err("A valid game title is required to check for an Online-Fix.".to_owned());
    }

    let base_url = get_backend_api_url();
    let sanitized_base = base_url.replace("deadsteam-backend.unt1tletalks.workers.dev", "deadstream-backend.unt1tletalks.workers.dev");
    let base = sanitized_base.trim().trim_end_matches('/');
    let url = if base.ends_with("/api") {
        format!("{base}/fix")
    } else {
        format!("{base}/api/fix")
    };

    let client = crate::installer::shared_http_client();

    let mut response_res = client
        .get(&url)
        .query(&[("name", title)])
        .send()
        .await;

    // Fallback to official production backend if custom URL failed
    if (response_res.is_err() || response_res.as_ref().map(|r| r.status() == reqwest::StatusCode::NOT_FOUND).unwrap_or(false))
        && !url.starts_with(crate::installer::DEFAULT_BACKEND_API_URL)
    {
        let fallback_url = format!("{}/api/fix", crate::installer::DEFAULT_BACKEND_API_URL);
        if let Ok(fallback_resp) = client.get(&fallback_url).query(&[("name", title)]).send().await {
            if fallback_resp.status().is_success() {
                response_res = Ok(fallback_resp);
            }
        }
    }

    let response = response_res.map_err(|e| format!("Failed to query Online-Fix API at {url}: {e}"))?;

    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        if let Ok(info) = response.json::<OnlineFixInfo>().await {
            return Ok(info);
        }
        return Ok(OnlineFixInfo {
            success: false,
            has_fix: false,
            name: Some(title.to_string()),
            direct_url: None,
            raw_file_name: None,
            version: None,
            generic: false,
            message: Some(format!("No Online-Fix repair pack available for '{title}'.")),
        });
    }

    if !status.is_success() {
        return Err(format!("Online-Fix API returned HTTP {status}"));
    }

    let info = response
        .json::<OnlineFixInfo>()
        .await
        .map_err(|e| format!("Failed to parse Online-Fix API response: {e}"))?;

    Ok(info)
}

pub fn is_online_fix_applied_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<bool, String> {
    if app_id == 0 {
        return Ok(false);
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => match crate::game_runtime::installed_game_directory(app_id, steam_folder) {
            Ok(dir) => dir,
            Err(_) => return Ok(false),
        },
    };

    if !target.is_dir() {
        return Ok(false);
    }

    let target = fs::canonicalize(&target).unwrap_or(target);

    let marker = target.join(ONLINE_FIX_MARKER_FILE);
    let alt_marker = target.join(".deadstream_onlinefix.json");
    let legacy_marker = target.join(".deadsteam_onlinefix");
    let legacy_alt_marker = target.join(".deadsteam_onlinefix.json");
    let of_dll64 = target.join("OnlineFix64.dll");
    let of_dll = target.join("OnlineFix.dll");
    let of_ini = target.join("OnlineFix.ini");

    if marker.is_file()
        || alt_marker.is_file()
        || legacy_marker.is_file()
        || legacy_alt_marker.is_file()
        || of_dll64.is_file()
        || of_dll.is_file()
        || of_ini.is_file()
    {
        return Ok(true);
    }

    // Check one level of subdirectories in case the archive extracted with a root folder
    if let Ok(entries) = fs::read_dir(&target) {
        for entry in entries.flatten() {
            let sub = entry.path();
            if sub.is_dir() {
                if sub.join(ONLINE_FIX_MARKER_FILE).is_file()
                    || sub.join(".deadstream_onlinefix.json").is_file()
                    || sub.join("OnlineFix64.dll").is_file()
                    || sub.join("OnlineFix.dll").is_file()
                    || sub.join("OnlineFix.ini").is_file()
                {
                    return Ok(true);
                }
            }
        }
    }

    Ok(false)
}

pub async fn install_online_fix_impl(
    app: AppHandle,
    app_id: u32,
    game_title: String,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<GameBypassInstallReceipt, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required to install an Online-Fix.".to_owned());
    }

    let _ = crate::game_runtime::stop_game_sync(app_id, steam_folder.clone(), custom_target_folder.clone());

    let fix_info = check_online_fix_impl(game_title.clone()).await?;
    if !fix_info.success || !fix_info.has_fix || fix_info.direct_url.is_none() {
        return Err(fix_info.message.unwrap_or_else(|| {
            format!("No Online-Fix files are available for '{game_title}'.")
        }));
    }

    let download_url = fix_info.direct_url.unwrap();
    let file_name = fix_info.raw_file_name.unwrap_or_else(|| {
        format!("{}_Repair_Steam.rar", game_title.replace(' ', "_"))
    });

    let target_folder_path = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => crate::game_runtime::installed_game_directory(app_id, steam_folder)?,
    };

    let destination = fs::canonicalize(&target_folder_path).map_err(|e| {
        format!("Could not resolve destination folder '{}': {e}", target_folder_path.display())
    })?;

    let seven_zip = resolve_bundled_7zip(&app)?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(30 * 60))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("Could not create download client: {e}"))?;

    let archive_path = destination.join(&file_name);
    let mut cleanup_guard = DownloadCleanupGuard::new(1);
    cleanup_guard.track(archive_path.clone());

    let download_file_obj = GameBypassFile {
        name: file_name.clone(),
        url: download_url,
        size: None,
    };

    emit_progress(
        &app,
        app_id,
        "downloading",
        1,
        1,
        &file_name,
        0,
        None,
        0,
        &format!("Downloading Online-Fix: {file_name}..."),
    );

    let download_result = download_file(
        &app,
        app_id,
        &client,
        &download_file_obj,
        &archive_path,
        1,
        1,
    ).await;

    if let Err(err) = download_result {
        let _ = cleanup_guard.cleanup_all();
        emit_progress(&app, app_id, "error", 1, 1, &file_name, 0, None, 0, &err);
        return Err(format!("Could not download Online-Fix '{file_name}': {err}"));
    }

    emit_progress(
        &app,
        app_id,
        "extracting",
        1,
        1,
        &file_name,
        0,
        None,
        100,
        "Extracting Online-Fix multiplayer files...",
    );

    let destination_for_extract = destination.clone();
    let archive_path_for_extract = archive_path.clone();
    let seven_zip_path = seven_zip.clone();

    let extraction = tauri::async_runtime::spawn_blocking(move || {
        extract_archive(&seven_zip_path, &archive_path_for_extract, &destination_for_extract)
    })
    .await
    .map_err(|e| format!("Extraction task failed: {e}"))?;

    if let Err(err) = extraction {
        let _ = cleanup_guard.cleanup_all();
        emit_progress(&app, app_id, "error", 1, 1, &file_name, 0, None, 0, &err);
        return Err(format!("Failed to extract Online-Fix '{file_name}': {err}"));
    }

    write_online_fix_marker(&destination, app_id, &game_title, &file_name);

    let _ = cleanup_guard.cleanup_all();

    emit_progress(
        &app,
        app_id,
        "complete",
        1,
        1,
        &file_name,
        0,
        None,
        100,
        "Online-Fix installed successfully!",
    );

    Ok(GameBypassInstallReceipt {
        app_id,
        target_folder: destination.to_string_lossy().into_owned(),
        downloaded_file_count: 1,
        extracted_archives: vec![file_name],
        kept_loose_file_count: 0,
        deleted_archive_file_count: 1,
        message: format!("Online-Fix applied successfully for '{game_title}'."),
    })
}

pub fn remove_online_fix_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required to remove an Online-Fix.".to_owned());
    }

    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => crate::game_runtime::installed_game_directory(app_id, steam_folder)?,
    };

    if !target.is_dir() {
        return Err(format!("Destination folder does not exist: {}", target.display()));
    }

    let target = fs::canonicalize(&target).unwrap_or(target);

    let backup_dir = target.join(".deadstream_backup");
    let mut restored = 0;
    if backup_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&backup_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let file_name = path.file_name().unwrap_or_default();
                let dest_file = target.join(file_name);
                if path.is_file() {
                    if fs::copy(&path, &dest_file).is_ok() {
                        restored += 1;
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&backup_dir);
    }

    let files_to_clean = [
        "OnlineFix64.dll",
        "OnlineFix.dll",
        "SteamOverlay64.dll",
        "SteamOverlay.dll",
        "winmm.dll",
        "OnlineFix.ini",
        "OnlineFix.url",
        "dlllist.txt",
        ONLINE_FIX_MARKER_FILE,
        ".deadstream_onlinefix.json",
        ".deadsteam_onlinefix",
        ".deadsteam_onlinefix.json",
    ];

    for name in files_to_clean {
        let path = target.join(name);
        if path.is_file() {
            let _ = fs::remove_file(path);
        }
    }

    if let Ok(entries) = fs::read_dir(&target) {
        for entry in entries.flatten() {
            let sub = entry.path();
            if sub.is_dir() {
                for name in files_to_clean {
                    let sub_file = sub.join(name);
                    if sub_file.is_file() {
                        let _ = fs::remove_file(sub_file);
                    }
                }
            }
        }
    }

    Ok(format!(
        "Online-Fix removed for App ID {app_id} (restored {restored} original file(s))."
    ))
}

pub const GOLDBERG_MARKER_FILE: &str = ".deadstream_goldberg";
pub const GOLDBERG_MARKER_JSON: &str = ".deadstream_goldberg.json";

fn resolve_bundled_goldberg(app: &AppHandle, is_64bit: bool) -> Result<PathBuf, String> {
    let file_name = if is_64bit { "steam_api64.dll" } else { "steam_api.dll" };
    let resource_subpath = format!("resources/goldberg/{file_name}");
    let resource_path = app
        .path()
        .resolve(&resource_subpath, BaseDirectory::Resource)
        .ok();
    let development_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("goldberg")
        .join(file_name);
    let dll_path = resource_path
        .filter(|p| p.is_file())
        .unwrap_or(development_path);
    if !dll_path.is_file() {
        return Err(format!("Bundled Goldberg file '{file_name}' not found"));
    }
    Ok(dll_path)
}

pub fn is_goldberg_applied_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<bool, String> {
    if app_id == 0 {
        return Ok(false);
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => match crate::game_runtime::installed_game_directory(app_id, steam_folder) {
            Ok(dir) => normalize_target_folder(&dir),
            Err(_) => return Ok(false),
        },
    };

    if !target.is_dir() {
        return Ok(false);
    }

    let target = fs::canonicalize(&target).unwrap_or(target);

    let marker = target.join(GOLDBERG_MARKER_FILE);
    let marker_json = target.join(GOLDBERG_MARKER_JSON);

    if marker.is_file() || marker_json.is_file() {
        return Ok(true);
    }

    // Check one level of subdirectories
    if let Ok(entries) = fs::read_dir(&target) {
        for entry in entries.flatten() {
            let sub = entry.path();
            if sub.is_dir() {
                if sub.join(GOLDBERG_MARKER_FILE).is_file() || sub.join(GOLDBERG_MARKER_JSON).is_file() {
                    return Ok(true);
                }
            }
        }
    }

    Ok(false)
}

pub async fn install_goldberg_bypass_impl(
    app: AppHandle,
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    nickname: Option<String>,
) -> Result<GameBypassInstallReceipt, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required to install a Goldberg bypass.".to_owned());
    }

    let _ = crate::game_runtime::stop_game_sync(app_id, steam_folder.clone(), custom_target_folder.clone());

    let target_folder_path = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => {
            let dir = crate::game_runtime::installed_game_directory(app_id, steam_folder)?;
            normalize_target_folder(&dir)
        }
    };

    let destination = fs::canonicalize(&target_folder_path).map_err(|e| {
        format!("Could not resolve destination folder '{}': {e}", target_folder_path.display())
    })?;

    if !destination.is_dir() {
        return Err(format!("Destination folder does not exist: {}", destination.display()));
    }

    // Determine 64-bit or 32-bit:
    // If destination has steam_api.dll and NOT steam_api64.dll, it's 32-bit.
    // Otherwise default to 64-bit.
    let is_32bit = destination.join("steam_api.dll").is_file() && !destination.join("steam_api64.dll").is_file();
    let is_64bit = !is_32bit;
    let target_dll_name = if is_64bit { "steam_api64.dll" } else { "steam_api.dll" };

    let bundled_dll = resolve_bundled_goldberg(&app, is_64bit)?;

    // Backup existing vanilla dll if it exists and hasn't been backed up yet
    let target_dll = destination.join(target_dll_name);
    let backup_dir = destination.join(".deadstream_backup");
    if target_dll.is_file() {
        let backup_file = backup_dir.join(target_dll_name);
        if !backup_file.is_file() {
            let _ = fs::create_dir_all(&backup_dir);
            let _ = fs::copy(&target_dll, &backup_file);
        }
    }

    // Copy Goldberg DLL
    fs::copy(&bundled_dll, &target_dll).map_err(|e| {
        format!("Failed to copy Goldberg DLL '{target_dll_name}': {e}")
    })?;

    // Write steam_appid.txt
    let appid_file = destination.join("steam_appid.txt");
    fs::write(&appid_file, app_id.to_string()).map_err(|e| {
        format!("Failed to write steam_appid.txt: {e}")
    })?;

    // Create steam_settings directory and write configs
    let settings_dir = destination.join("steam_settings");
    let _ = fs::create_dir_all(&settings_dir);

    let clean_nick = nickname
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("DeadStream Player");
    let _ = fs::write(settings_dir.join("steam_user_name.txt"), clean_nick);
    let _ = fs::write(settings_dir.join("language.txt"), "english");

    // Write Goldberg marker files
    let marker_data = serde_json::json!({
        "type": "goldberg",
        "appId": app_id,
        "is64bit": is_64bit,
        "nickname": clean_nick,
        "installedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    });
    let serialized = marker_data.to_string();
    let _ = fs::write(destination.join(GOLDBERG_MARKER_FILE), &serialized);
    let _ = fs::write(destination.join(GOLDBERG_MARKER_JSON), &serialized);
    // Also mark .deadstream_bypass.json so generic bypass detection sees it
    let _ = fs::write(destination.join(".deadstream_bypass.json"), &serialized);
    let _ = fs::write(destination.join(GAME_BYPASS_MARKER_FILE), &serialized);

    Ok(GameBypassInstallReceipt {
        app_id,
        target_folder: destination.to_string_lossy().into_owned(),
        downloaded_file_count: 0,
        extracted_archives: vec![],
        kept_loose_file_count: 1,
        deleted_archive_file_count: 0,
        message: format!("Goldberg Steam emulator deployed successfully for App ID {app_id}."),
    })
}

pub fn remove_goldberg_bypass_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required to remove a Goldberg bypass.".to_owned());
    }

    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => {
            let dir = crate::game_runtime::installed_game_directory(app_id, steam_folder)?;
            normalize_target_folder(&dir)
        }
    };

    if !target.is_dir() {
        return Err(format!("Destination folder does not exist: {}", target.display()));
    }

    let target = fs::canonicalize(&target).unwrap_or(target);

    // Restore from backup
    let backup_dir = target.join(".deadstream_backup");
    let mut restored = 0;
    if backup_dir.is_dir() {
        for dll_name in &["steam_api64.dll", "steam_api.dll"] {
            let backup_file = backup_dir.join(dll_name);
            let dest_file = target.join(dll_name);
            if backup_file.is_file() {
                if fs::copy(&backup_file, &dest_file).is_ok() {
                    restored += 1;
                }
            }
        }
        let _ = fs::remove_dir_all(&backup_dir);
    }

    // Clean Goldberg files
    let _ = fs::remove_file(target.join("steam_appid.txt"));
    let _ = fs::remove_dir_all(target.join("steam_settings"));
    let _ = fs::remove_file(target.join(GOLDBERG_MARKER_FILE));
    let _ = fs::remove_file(target.join(GOLDBERG_MARKER_JSON));
    let _ = fs::remove_file(target.join(".deadstream_bypass.json"));
    let _ = fs::remove_file(target.join(GAME_BYPASS_MARKER_FILE));

    Ok(format!(
        "Goldberg bypass removed for App ID {app_id} (restored {restored} original file(s))."
    ))
}

pub fn get_goldberg_nickname_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    if app_id == 0 {
        return Ok("DeadStream Player".to_owned());
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => match crate::game_runtime::installed_game_directory(app_id, steam_folder) {
            Ok(dir) => normalize_target_folder(&dir),
            Err(_) => return Ok("DeadStream Player".to_owned()),
        },
    };
    let target = fs::canonicalize(&target).unwrap_or(target);
    let name_file = target.join("steam_settings").join("steam_user_name.txt");
    if name_file.is_file() {
        if let Ok(name) = fs::read_to_string(&name_file) {
            let trimmed = name.trim().to_string();
            if !trimmed.is_empty() {
                return Ok(trimmed);
            }
        }
    }
    Ok("DeadStream Player".to_owned())
}

pub fn set_goldberg_nickname_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    nickname: String,
) -> Result<String, String> {
    if app_id == 0 {
        return Err("A valid App ID is required.".to_owned());
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => {
            let dir = crate::game_runtime::installed_game_directory(app_id, steam_folder)?;
            normalize_target_folder(&dir)
        }
    };
    let target = fs::canonicalize(&target).unwrap_or(target);
    let clean_nick = nickname.trim();
    if clean_nick.is_empty() {
        return Err("Nickname cannot be empty.".to_owned());
    }
    let settings_dir = target.join("steam_settings");
    let _ = fs::create_dir_all(&settings_dir);
    let name_file = settings_dir.join("steam_user_name.txt");
    fs::write(&name_file, clean_nick).map_err(|e| format!("Failed to write nickname: {e}"))?;
    Ok(clean_nick.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoldbergGameSettings {
    pub nickname: String,
    pub user_steam_id: String,
    pub language: String,
    pub listen_port: u16,
    pub offline: bool,
}

pub fn get_goldberg_game_settings_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<GoldbergGameSettings, String> {
    if app_id == 0 {
        return Err("A valid App ID is required.".to_owned());
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => {
            let dir = crate::game_runtime::installed_game_directory(app_id, steam_folder)?;
            normalize_target_folder(&dir)
        }
    };
    let target = fs::canonicalize(&target).unwrap_or(target);
    let settings_dir = target.join("steam_settings");

    let nickname = fs::read_to_string(settings_dir.join("steam_user_name.txt"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            get_global_goldberg_config_sync()
                .map(|g| g.account_name)
                .unwrap_or_else(|_| "DeadStream Player".to_string())
        });

    let user_steam_id = fs::read_to_string(settings_dir.join("user_steam_id.txt"))
        .or_else(|_| fs::read_to_string(settings_dir.join("steam_user_steam_id.txt")))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "76561197960287930".to_string());

    let language = fs::read_to_string(settings_dir.join("language.txt"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "english".to_string());

    let listen_port = fs::read_to_string(settings_dir.join("listen_port.txt"))
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .unwrap_or(4788);

    let offline = settings_dir.join("offline.txt").is_file();

    Ok(GoldbergGameSettings {
        nickname,
        user_steam_id,
        language,
        listen_port,
        offline,
    })
}

pub fn set_goldberg_game_settings_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    settings: GoldbergGameSettings,
) -> Result<GoldbergGameSettings, String> {
    if app_id == 0 {
        return Err("A valid App ID is required.".to_owned());
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => {
            let dir = crate::game_runtime::installed_game_directory(app_id, steam_folder)?;
            normalize_target_folder(&dir)
        }
    };
    let target = fs::canonicalize(&target).unwrap_or(target);
    let settings_dir = target.join("steam_settings");
    fs::create_dir_all(&settings_dir).map_err(|e| format!("Failed to create steam_settings: {e}"))?;

    let clean_nick = if settings.nickname.trim().is_empty() {
        "DeadStream Player"
    } else {
        settings.nickname.trim()
    };
    let _ = fs::write(settings_dir.join("steam_user_name.txt"), clean_nick);

    let clean_id = if settings.user_steam_id.trim().is_empty() {
        "76561197960287930"
    } else {
        settings.user_steam_id.trim()
    };
    let _ = fs::write(settings_dir.join("user_steam_id.txt"), clean_id);

    let clean_lang = if settings.language.trim().is_empty() {
        "english"
    } else {
        settings.language.trim()
    };
    let _ = fs::write(settings_dir.join("language.txt"), clean_lang);

    let port = if settings.listen_port == 0 { 4788 } else { settings.listen_port };
    let _ = fs::write(settings_dir.join("listen_port.txt"), port.to_string());

    let offline_file = settings_dir.join("offline.txt");
    if settings.offline {
        let _ = fs::write(&offline_file, "");
    } else if offline_file.exists() {
        let _ = fs::remove_file(&offline_file);
    }

    Ok(settings)
}

pub fn open_goldberg_game_settings_folder_sync(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    if app_id == 0 {
        return Err("A valid App ID is required.".to_owned());
    }
    let target = match custom_target_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
    {
        Some(folder) => normalize_target_folder(&folder),
        None => {
            let dir = crate::game_runtime::installed_game_directory(app_id, steam_folder)?;
            normalize_target_folder(&dir)
        }
    };
    let target = fs::canonicalize(&target).unwrap_or(target);
    let settings_dir = target.join("steam_settings");
    let _ = fs::create_dir_all(&settings_dir);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&settings_dir).spawn();
    }
    Ok(settings_dir.to_string_lossy().to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrmCheckResult {
    pub has_third_party_drm: bool,
    pub drm_name: Option<String>,
    pub drm_details: Option<String>,
    pub is_goldberg_compatible: bool,
}

pub async fn check_game_drm_impl(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<DrmCheckResult, String> {
    let mut detected_drm: Option<String> = None;

    // 1. Query Steam store API for official DRM notice
    if app_id != 0 {
        let store_url = format!("https://store.steampowered.com/api/appdetails?appids={app_id}&l=english");
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_default();
        if let Ok(res) = client.get(&store_url).send().await {
            if let Ok(json) = res.json::<serde_json::Value>().await {
                if let Some(app_data) = json.get(&app_id.to_string()).and_then(|v| v.get("data")) {
                    if let Some(notice) = app_data.get("drm_notice").and_then(|v| v.as_str()) {
                        let lower = notice.to_lowercase();
                        if lower.contains("denuvo") {
                            detected_drm = Some("Denuvo Anti-Tamper".to_string());
                        } else if lower.contains("ea") || lower.contains("origin") {
                            detected_drm = Some("EA App / Origin".to_string());
                        } else if lower.contains("ubisoft") || lower.contains("uplay") {
                            detected_drm = Some("Ubisoft Connect".to_string());
                        } else if lower.contains("rockstar") {
                            detected_drm = Some("Rockstar Games Launcher".to_string());
                        } else if lower.contains("vmprotect") {
                            detected_drm = Some("VMProtect".to_string());
                        } else if lower.contains("easy anti-cheat") || lower.contains("battleye") {
                            detected_drm = Some("Anti-Cheat System".to_string());
                        } else if !notice.trim().is_empty() {
                            detected_drm = Some(notice.trim().to_string());
                        }
                    }
                }
            }
        }
    }

    // 2. If not detected via store, check local files in the game folder
    if detected_drm.is_none() {
        let target = match custom_target_folder
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
        {
            Some(folder) => Some(normalize_target_folder(&folder)),
            None => {
                if app_id != 0 {
                    crate::game_runtime::installed_game_directory(app_id, steam_folder)
                        .ok()
                        .map(|d| normalize_target_folder(&d))
                } else {
                    None
                }
            }
        };

        if let Some(dir) = target {
            if dir.is_dir() {
                fn check_dir_for_drm(p: &Path, depth: usize) -> Option<String> {
                    if depth > 2 {
                        return None;
                    }
                    if let Ok(rd) = fs::read_dir(p) {
                        for e in rd.flatten() {
                            let ep = e.path();
                            let name = e.file_name().to_string_lossy().to_lowercase();
                            if name.contains("dbdata") {
                                return Some("Denuvo Anti-Tamper".to_string());
                            } else if name == "uplay_r164.dll" || name == "uplay_r1.dll" || name == "upc.exe" {
                                return Some("Ubisoft Connect DRM".to_string());
                            } else if name == "eawebkit.dll" || name == "activation64.dll" {
                                return Some("EA DRM".to_string());
                            } else if name.contains("easyanticheat") || name.contains("beservice.exe") {
                                return Some("Anti-Cheat System".to_string());
                            }
                            if ep.is_dir() {
                                if let Some(found) = check_dir_for_drm(&ep, depth + 1) {
                                    return Some(found);
                                }
                            }
                        }
                    }
                    None
                }
                detected_drm = check_dir_for_drm(&dir, 0);
            }
        }
    }

    if let Some(drm) = detected_drm {
        Ok(DrmCheckResult {
            has_third_party_drm: true,
            drm_name: Some(drm.clone()),
            drm_details: Some(format!(
                "This game incorporates third-party DRM ({drm}). Goldberg Steam emulator only emulates Steamworks and cannot bypass third-party DRM. Please use the Offline DRM Bypass section to apply a dedicated community crack."
            )),
            is_goldberg_compatible: false,
        })
    } else {
        Ok(DrmCheckResult {
            has_third_party_drm: false,
            drm_name: None,
            drm_details: None,
            is_goldberg_compatible: true,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalGoldbergConfig {
    pub account_name: String,
    pub user_steam_id: String,
    pub language: String,
    pub listen_port: u16,
    pub offline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoldbergSaveEntry {
    pub app_id: String,
    pub path: String,
    pub modified_timestamp: u64,
    pub size_bytes: u64,
}

pub fn get_goldberg_saves_dir() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        PathBuf::from(appdata).join("Goldberg SteamEmu Saves")
    } else {
        PathBuf::from(".").join("Goldberg SteamEmu Saves")
    }
}

pub fn get_global_goldberg_config_sync() -> Result<GlobalGoldbergConfig, String> {
    let base = get_goldberg_saves_dir().join("settings");
    let account_name = fs::read_to_string(base.join("account_name.txt"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "DeadStream Player".to_string());
    let user_steam_id = fs::read_to_string(base.join("user_steam_id.txt"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "76561197960287930".to_string());
    let language = fs::read_to_string(base.join("language.txt"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "english".to_string());
    let listen_port = fs::read_to_string(base.join("listen_port.txt"))
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .unwrap_or(4788);
    let offline = base.join("offline.txt").is_file();

    Ok(GlobalGoldbergConfig {
        account_name,
        user_steam_id,
        language,
        listen_port,
        offline,
    })
}

pub fn set_global_goldberg_config_sync(config: GlobalGoldbergConfig) -> Result<(), String> {
    let base = get_goldberg_saves_dir().join("settings");
    fs::create_dir_all(&base).map_err(|e| format!("Failed to create settings directory: {e}"))?;

    let account_name = if config.account_name.trim().is_empty() {
        "DeadStream Player"
    } else {
        config.account_name.trim()
    };
    fs::write(base.join("account_name.txt"), account_name)
        .map_err(|e| format!("Failed to write account_name: {e}"))?;

    let user_steam_id = if config.user_steam_id.trim().is_empty() {
        "76561197960287930"
    } else {
        config.user_steam_id.trim()
    };
    fs::write(base.join("user_steam_id.txt"), user_steam_id)
        .map_err(|e| format!("Failed to write user_steam_id: {e}"))?;

    let language = if config.language.trim().is_empty() {
        "english"
    } else {
        config.language.trim()
    };
    fs::write(base.join("language.txt"), language)
        .map_err(|e| format!("Failed to write language: {e}"))?;

    let port = if config.listen_port == 0 { 4788 } else { config.listen_port };
    fs::write(base.join("listen_port.txt"), port.to_string())
        .map_err(|e| format!("Failed to write listen_port: {e}"))?;

    let offline_file = base.join("offline.txt");
    if config.offline {
        let _ = fs::write(&offline_file, "");
    } else if offline_file.exists() {
        let _ = fs::remove_file(&offline_file);
    }

    Ok(())
}

pub fn open_goldberg_saves_folder_sync() -> Result<String, String> {
    let dir = get_goldberg_saves_dir();
    let _ = fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&dir).spawn();
    }
    Ok(dir.to_string_lossy().to_string())
}

pub fn get_goldberg_saves_list_sync() -> Result<Vec<GoldbergSaveEntry>, String> {
    let dir = get_goldberg_saves_dir();
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    if let Ok(read_dir) = fs::read_dir(&dir) {
        for entry in read_dir.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name == "settings" {
                    continue;
                }
                if name.chars().all(|c| c.is_ascii_digit()) {
                    let mut size_bytes = 0u64;
                    let mut latest_mod = 0u64;
                    if let Ok(meta) = entry.metadata() {
                        if let Ok(modified) = meta.modified() {
                            if let Ok(duration) = modified.duration_since(std::time::UNIX_EPOCH) {
                                latest_mod = duration.as_secs();
                            }
                        }
                    }
                    fn calc_dir_size(p: &Path, size: &mut u64) {
                        if let Ok(rd) = fs::read_dir(p) {
                            for e in rd.flatten() {
                                let ep = e.path();
                                if ep.is_dir() {
                                    calc_dir_size(&ep, size);
                                } else if let Ok(m) = e.metadata() {
                                    *size += m.len();
                                }
                            }
                        }
                    }
                    calc_dir_size(&path, &mut size_bytes);

                    entries.push(GoldbergSaveEntry {
                        app_id: name,
                        path: path.to_string_lossy().to_string(),
                        modified_timestamp: latest_mod,
                        size_bytes,
                    });
                }
            }
        }
    }
    entries.sort_by(|a, b| b.modified_timestamp.cmp(&a.modified_timestamp));
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_archive_container() {
        assert!(is_archive_container("Portal 2 - bypass.zip"));
        assert!(is_archive_container("fix.rar"));
        assert!(is_archive_container("package.7z"));
        assert!(is_archive_container("setup.exe"));
        assert!(is_archive_container("part.z01"));
        assert!(is_archive_container("part.z15"));
        assert!(is_archive_container("archive.001"));
        assert!(is_archive_container("archive.002"));
        assert!(is_archive_container("part.r00"));
        assert!(is_archive_container("part.r01"));

        // Loose files must NOT be treated as archive containers
        assert!(!is_archive_container("steam_api64.dll"));
        assert!(!is_archive_container("config.ini"));
        assert!(!is_archive_container("binkw32.dll"));
        assert!(!is_archive_container("README.txt"));
    }

    #[test]
    fn test_is_extractable_primary_archive() {
        // Primary archives
        assert!(is_extractable_primary_archive("Portal 2 - bypass.zip"));
        assert!(is_extractable_primary_archive("game.rar"));
        assert!(is_extractable_primary_archive("game.part1.rar"));
        assert!(is_extractable_primary_archive("game.001"));

        // Split companion volumes should not be extracted directly (7-Zip loads them automatically)
        assert!(!is_extractable_primary_archive("COD - bypass.z01"));
        assert!(!is_extractable_primary_archive("COD - bypass.z02"));
        assert!(!is_extractable_primary_archive("game.002"));
        assert!(!is_extractable_primary_archive("game.part2.rar"));
        assert!(!is_extractable_primary_archive("game.part3.rar"));
    }

    #[test]
    fn test_loose_file_preservation_and_archive_cleanup() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_bypass_cleanup_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let archive_path = temp_dir.join("bypass.zip");
        let loose_dll = temp_dir.join("steam_api64.dll");
        let loose_cfg = temp_dir.join("config.ini");

        fs::write(&archive_path, b"dummy archive content").unwrap();
        fs::write(&loose_dll, b"dummy dll content").unwrap();
        fs::write(&loose_cfg, b"dummy cfg content").unwrap();

        let mut guard = DownloadCleanupGuard::new(3);
        guard.track(archive_path.clone());
        guard.track(loose_dll.clone());
        guard.track(loose_cfg.clone());

        // Cleanup archives only (successful extraction scenario)
        let (deleted, kept) = guard.cleanup_archives_only().unwrap();
        assert_eq!(deleted, 1);
        assert_eq!(kept, 2);

        // The archive container must be deleted
        assert!(!archive_path.exists());
        // The loose files must be PRESERVED
        assert!(loose_dll.exists());
        assert_eq!(fs::read_to_string(&loose_dll).unwrap(), "dummy dll content");
        assert!(loose_cfg.exists());
        assert_eq!(fs::read_to_string(&loose_cfg).unwrap(), "dummy cfg content");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_bypass_marker_lifecycle() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_bypass_marker_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let folder_str = temp_dir.to_str().unwrap().to_string();

        // 1. Initially no marker file -> returns false
        assert_eq!(is_game_bypass_applied_sync(620, None, Some(folder_str.clone())).unwrap(), false);

        // 2. Write marker
        let archives = vec!["Portal 2 - bypass.zip".to_string()];
        write_bypass_marker(&temp_dir, 620, 1, &archives);

        // 3. Now marker exists -> returns true
        assert_eq!(is_game_bypass_applied_sync(620, None, Some(folder_str.clone())).unwrap(), true);

        // 4. Verify marker contents
        let marker_file = temp_dir.join(GAME_BYPASS_MARKER_FILE);
        assert!(marker_file.is_file());
        let content: serde_json::Value = serde_json::from_str(&fs::read_to_string(&marker_file).unwrap()).unwrap();
        assert_eq!(content["appId"], 620);
        assert_eq!(content["filesCount"], 1);

        // 5. Test removal
        let remove_res = remove_game_bypass_sync(620, None, Some(folder_str.clone()));
        assert!(remove_res.is_ok());
        assert_eq!(is_game_bypass_applied_sync(620, None, Some(folder_str)).unwrap(), false);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_normalize_target_folder() {
        let temp_file = std::env::temp_dir().join(format!("ds_test_file_{}.exe", std::process::id()));
        fs::write(&temp_file, b"test").unwrap();

        // File path should normalize to its parent folder
        let normalized = normalize_target_folder(&temp_file);
        assert_eq!(normalized, std::env::temp_dir());

        // Directory path should remain as directory
        let normalized_dir = normalize_target_folder(&std::env::temp_dir());
        assert_eq!(normalized_dir, std::env::temp_dir());

        let _ = fs::remove_file(temp_file);
    }

    #[test]
    fn test_filename_validation() {
        assert!(validate_filename("Portal 2 - bypass.zip").is_ok());
        assert!(validate_filename("steam_api64.dll").is_ok());

        // Reserved Windows names
        assert!(validate_filename("CON.zip").is_err());
        assert!(validate_filename("prn.dll").is_err());
        assert!(validate_filename("aux").is_err());
        assert!(validate_filename("com1.txt").is_err());

        // Forbidden characters
        assert!(validate_filename("bad:name.zip").is_err());
        assert!(validate_filename("../escape.zip").is_err());
        assert!(validate_filename("folder/file.zip").is_err());
        assert!(validate_filename("trailing_space .zip").is_ok());
        assert!(validate_filename("trailing_dot.").is_err());
    }

    #[test]
    fn test_check_game_bypass_against_live_api() {
        tauri::async_runtime::block_on(async {
            // Portal 2 has app_id 620 in inventory.json
            if let Ok(info) = check_game_bypass_impl(620).await {
                assert!(info.success);
                assert_eq!(info.appid.as_deref(), Some("620"));
                assert!(!info.files.is_empty());
                assert!(info.files[0].name.ends_with(".zip"));
            }
        });
    }

    #[test]
    fn test_online_fix_marker_lifecycle() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_of_marker_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let folder_str = temp_dir.to_str().unwrap().to_string();

        // 1. Initially no marker file or DLLs -> returns false
        assert_eq!(is_online_fix_applied_sync(1966720, None, Some(folder_str.clone())).unwrap(), false);

        // 2. Write marker
        write_online_fix_marker(&temp_dir, 1966720, "Lethal Company", "Lethal_Company_Fix_Repair_Steam.rar");

        // 3. Now marker exists -> returns true
        assert_eq!(is_online_fix_applied_sync(1966720, None, Some(folder_str.clone())).unwrap(), true);

        // 4. Verify marker contents
        let marker_file = temp_dir.join(ONLINE_FIX_MARKER_FILE);
        assert!(marker_file.is_file());
        let content: serde_json::Value = serde_json::from_str(&fs::read_to_string(&marker_file).unwrap()).unwrap();
        assert_eq!(content["appId"], 1966720);
        assert_eq!(content["gameTitle"], "Lethal Company");
        assert_eq!(content["file"], "Lethal_Company_Fix_Repair_Steam.rar");

        // 5. Test removal cleans marker
        let remove_res = remove_online_fix_sync(1966720, None, Some(folder_str.clone()));
        assert!(remove_res.is_ok());
        assert_eq!(is_online_fix_applied_sync(1966720, None, Some(folder_str.clone())).unwrap(), false);

        // 6. Test detection by presence of OnlineFix64.dll
        let dummy_dll = temp_dir.join("OnlineFix64.dll");
        fs::write(&dummy_dll, b"dummy dll").unwrap();
        assert_eq!(is_online_fix_applied_sync(1966720, None, Some(folder_str.clone())).unwrap(), true);

        let remove_res2 = remove_online_fix_sync(1966720, None, Some(folder_str.clone()));
        assert!(remove_res2.is_ok());
        assert_eq!(is_online_fix_applied_sync(1966720, None, Some(folder_str)).unwrap(), false);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_validate_listing_stream_with_empty_and_non_empty_links() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_listing_{}", std::process::id()));
        let _ = fs::create_dir_all(&temp_dir);

        // 1. Listing with standard empty 7-Zip link attributes (e.g. Rar5 output for dlllist.txt)
        let listing_empty_links = b"\
Path = test.rar\n\
Type = Rar5\n\
Physical Size = 12345\n\
\n\
Path = dlllist.txt\n\
Folder = -\n\
Size = 15\n\
Symbolic Link = \n\
Hard Link = \n\
Copy Link = \n\
\n\
Path = OnlineFix64.dll\n\
Folder = -\n\
Size = 1000\n\
Symbolic Link = \n\
Hard Link = \n\
\n";

        let result = validate_listing_stream(&listing_empty_links[..], &temp_dir);
        assert!(result.is_ok(), "Expected valid listing with empty link attributes to succeed, got: {:?}", result);
        assert_eq!(result.unwrap(), 2);

        // 2. Listing with an actual non-empty Symbolic Link
        let listing_real_link = b"\
Path = test.rar\n\
Type = Rar5\n\
Physical Size = 12345\n\
\n\
Path = dlllist.txt\n\
Folder = -\n\
Size = 15\n\
Symbolic Link = evil_target\n\
\n";

        let err_result = validate_listing_stream(&listing_real_link[..], &temp_dir);
        assert!(err_result.is_err(), "Expected non-empty symbolic link to fail validation");
        assert!(err_result.unwrap_err().contains("is a link; link entries are not extracted"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_goldberg_marker_and_nickname_lifecycle() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_gb_marker_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let folder_str = temp_dir.to_str().unwrap().to_string();

        // 1. Initially false
        assert_eq!(is_goldberg_applied_sync(620, None, Some(folder_str.clone())).unwrap(), false);

        // 2. Default nickname
        assert_eq!(get_goldberg_nickname_sync(620, None, Some(folder_str.clone())).unwrap(), "DeadStream Player");

        // 3. Set nickname
        let set_res = set_goldberg_nickname_sync(620, None, Some(folder_str.clone()), "Slayer99".to_string());
        assert!(set_res.is_ok());
        assert_eq!(get_goldberg_nickname_sync(620, None, Some(folder_str.clone())).unwrap(), "Slayer99");

        // 4. Mark as applied
        fs::write(temp_dir.join(GOLDBERG_MARKER_FILE), b"test").unwrap();
        assert_eq!(is_goldberg_applied_sync(620, None, Some(folder_str.clone())).unwrap(), true);

        // 5. Test removal
        let remove_res = remove_goldberg_bypass_sync(620, None, Some(folder_str.clone()));
        assert!(remove_res.is_ok());
        assert_eq!(is_goldberg_applied_sync(620, None, Some(folder_str.clone())).unwrap(), false);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_drm_check_and_local_detection() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("ds_test_drm_check_{}", std::process::id()));
            let _ = fs::remove_dir_all(&temp_dir);
            fs::create_dir_all(&temp_dir).unwrap();
            let folder_str = temp_dir.to_str().unwrap().to_string();

            // 1. Clean folder -> no DRM
            let res = check_game_drm_impl(0, None, Some(folder_str.clone())).await.unwrap();
            assert_eq!(res.has_third_party_drm, false);
            assert_eq!(res.is_goldberg_compatible, true);

            // 2. Add dbdata.dll (Denuvo)
            fs::write(temp_dir.join("dbdata64.dll"), b"denuvo_data").unwrap();
            let res_denuvo = check_game_drm_impl(0, None, Some(folder_str.clone())).await.unwrap();
            assert_eq!(res_denuvo.has_third_party_drm, true);
            assert_eq!(res_denuvo.is_goldberg_compatible, false);
            assert!(res_denuvo.drm_name.unwrap().contains("Denuvo"));

            let _ = fs::remove_dir_all(&temp_dir);
        });
    }
}
