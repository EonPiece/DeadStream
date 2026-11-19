use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

mod game_bypasses;
mod game_runtime;
mod installer;
mod aria2_engine;
mod storage;

static STEAM_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static ARTWORK_CACHE_WRITE_LOCK: Mutex<()> = Mutex::new(());
const ARTWORK_CACHE_TTL_SECS: u64 = 24 * 60 * 60;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamAppStats {
    app_id: u32,
    playtime_minutes: u64,
    playtime_two_weeks_minutes: u64,
    last_played_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamLibrarySnapshot {
    steam_found: bool,
    steam_root: Option<String>,
    lua_folder_found: bool,
    account_name: Option<String>,
    lua_app_ids: Vec<u32>,
    library_app_ids: Vec<u32>,
    installed_app_ids: Vec<u32>,
    game_stats: Vec<SteamAppStats>,
    recent_games: Vec<SteamAppStats>,
    scanned_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamRemovalReceipt {
    steam_files_removed: usize,
    game_directories_removed: usize,
    app_manifests_removed: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamArtworkLinks {
    app_id: u32,
    name: Option<String>,
    header_url: Option<String>,
    cover_url: Option<String>,
    local_cover_path: Option<String>,
    local_header_path: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArtworkCacheMetadata {
    source_url: String,
    cached_at: u64,
    content_type: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamSearchGame {
    app_id: u32,
    name: String,
}

#[derive(Debug)]
pub(crate) enum VdfValue {
    Scalar(String),
    Object(Vec<(String, VdfValue)>),
}

#[derive(Debug)]
enum VdfToken {
    Text(String),
    Open,
    Close,
}

fn tokenize_vdf(source: &str) -> Vec<VdfToken> {
    let chars = source.chars().collect::<Vec<_>>();
    let mut cursor = 0;
    let mut tokens = Vec::new();

    while cursor < chars.len() {
        match chars[cursor] {
            ch if ch.is_whitespace() => cursor += 1,
            '/' if chars.get(cursor + 1) == Some(&'/') => {
                cursor += 2;
                while cursor < chars.len() && chars[cursor] != '\n' {
                    cursor += 1;
                }
            }
            '{' => {
                tokens.push(VdfToken::Open);
                cursor += 1;
            }
            '}' => {
                tokens.push(VdfToken::Close);
                cursor += 1;
            }
            '"' => {
                cursor += 1;
                let mut value = String::new();
                while cursor < chars.len() {
                    match chars[cursor] {
                        '"' => {
                            cursor += 1;
                            break;
                        }
                        '\\' if cursor + 1 < chars.len() => {
                            let next = chars[cursor + 1];
                            if next == '\\' || next == '"' {
                                value.push(next);
                                cursor += 2;
                            } else {
                                value.push('\\');
                                cursor += 1;
                            }
                        }
                        ch => {
                            value.push(ch);
                            cursor += 1;
                        }
                    }
                }
                tokens.push(VdfToken::Text(value));
            }
            _ => {
                let start = cursor;
                while cursor < chars.len()
                    && !chars[cursor].is_whitespace()
                    && chars[cursor] != '{'
                    && chars[cursor] != '}'
                {
                    cursor += 1;
                }
                tokens.push(VdfToken::Text(chars[start..cursor].iter().collect()));
            }
        }
    }

    tokens
}

fn parse_vdf_object(tokens: &[VdfToken], cursor: &mut usize) -> Vec<(String, VdfValue)> {
    let mut values = Vec::new();
    while *cursor < tokens.len() {
        if matches!(tokens.get(*cursor), Some(VdfToken::Close)) {
            *cursor += 1;
            break;
        }
        let Some(VdfToken::Text(key)) = tokens.get(*cursor) else {
            *cursor += 1;
            continue;
        };
        let key = key.clone();
        *cursor += 1;

        match tokens.get(*cursor) {
            Some(VdfToken::Open) => {
                *cursor += 1;
                values.push((key, VdfValue::Object(parse_vdf_object(tokens, cursor))));
            }
            Some(VdfToken::Text(value)) => {
                values.push((key, VdfValue::Scalar(value.clone())));
                *cursor += 1;
            }
            _ => break,
        }
    }
    values
}

pub(crate) fn parse_vdf(source: &str) -> Vec<(String, VdfValue)> {
    // Steam's VDF files may be saved with a UTF-8 byte order mark. Ignore it
    // before tokenizing so root keys like "libraryfolders" still match.
    let tokens = tokenize_vdf(source.trim_start_matches('\u{feff}'));
    let mut cursor = 0;
    let mut values = Vec::new();
    while cursor < tokens.len() {
        let Some(VdfToken::Text(key)) = tokens.get(cursor) else {
            cursor += 1;
            continue;
        };
        let key = key.clone();
        cursor += 1;
        match tokens.get(cursor) {
            Some(VdfToken::Open) => {
                cursor += 1;
                values.push((
                    key,
                    VdfValue::Object(parse_vdf_object(&tokens, &mut cursor)),
                ));
            }
            Some(VdfToken::Text(value)) => {
                values.push((key, VdfValue::Scalar(value.clone())));
                cursor += 1;
            }
            _ => break,
        }
    }
    values
}

fn find_value<'a>(values: &'a [(String, VdfValue)], key: &str) -> Option<&'a VdfValue> {
    values
        .iter()
        .rev()
        .find(|(candidate, _)| candidate.eq_ignore_ascii_case(key))
        .map(|(_, value)| value)
}

fn object(value: &VdfValue) -> Option<&[(String, VdfValue)]> {
    match value {
        VdfValue::Object(values) => Some(values),
        VdfValue::Scalar(_) => None,
    }
}

pub(crate) fn scalar<'a>(values: &'a [(String, VdfValue)], key: &str) -> Option<&'a str> {
    match find_value(values, key)? {
        VdfValue::Scalar(value) => Some(value.as_str()),
        VdfValue::Object(_) => None,
    }
}

pub(crate) fn child_object<'a>(
    values: &'a [(String, VdfValue)],
    key: &str,
) -> Option<&'a [(String, VdfValue)]> {
    object(find_value(values, key)?)
}

fn path_key(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn push_steam_root(roots: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !candidate.join("steamapps").is_dir() {
        return;
    }
    let key = path_key(&candidate);
    if roots.iter().all(|root| path_key(root) != key) {
        roots.push(candidate);
    }
}

pub(crate) fn discover_steam_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(target_os = "windows")]
    {
        use winreg::{HKCU, HKLM};

        for (root, subkey, value_name) in [
            (&HKCU, r"Software\DeadSteam", "SteamPath"),
            (&HKLM, r"Software\DeadSteam", "SteamPath"),
            (&HKCU, r"Software\Valve\Steam", "SteamPath"),
            (&HKLM, r"Software\WOW6432Node\Valve\Steam", "InstallPath"),
            (&HKLM, r"Software\Valve\Steam", "InstallPath"),
        ] {
            let Ok(registry_key) = root.open_subkey(subkey) else {
                continue;
            };
            let Ok(path) = registry_key.get_value::<String, _>(value_name) else {
                continue;
            };
            push_steam_root(&mut roots, PathBuf::from(path.trim()));
        }
    }

    if let Some(program_files) = std::env::var_os("ProgramFiles(x86)") {
        push_steam_root(&mut roots, PathBuf::from(program_files).join("Steam"));
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        push_steam_root(&mut roots, PathBuf::from(program_files).join("Steam"));
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        push_steam_root(&mut roots, PathBuf::from(local_app_data).join("Steam"));
    }
    roots
}

pub(crate) fn discover_steam_root() -> Option<PathBuf> {
    discover_steam_roots().into_iter().next()
}

fn read_text(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

fn lua_app_ids(steam_root: &Path) -> (bool, Vec<u32>) {
    let config = steam_root.join("config");
    let folders = [config.join("lua"), config.join("stplug-in")];
    let mut folder_found = false;
    let mut app_ids = BTreeSet::new();
    for folder in &folders {
        folder_found |= folder.is_dir();
        let Ok(entries) = fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if !file_type.is_file()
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
    (folder_found, app_ids.into_iter().collect())
}

pub(crate) fn library_roots(steam_root: &Path) -> Vec<PathBuf> {
    let mut roots = vec![steam_root.to_path_buf()];
    let folders_path = steam_root.join("steamapps").join("libraryfolders.vdf");
    if let Some(contents) = read_text(&folders_path) {
        let parsed = parse_vdf(&contents);
        let folders = child_object(&parsed, "libraryfolders").unwrap_or(&parsed);
        for (_, value) in folders {
            let path = match value {
                VdfValue::Scalar(path) => Some(path.as_str()),
                VdfValue::Object(folder) => scalar(folder, "path"),
            };
            if let Some(path) = path {
                let candidate = PathBuf::from(path);
                push_steam_root(&mut roots, candidate);
            }
        }
    }
    roots
}

fn collect_library_roots(steam_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for steam_root in steam_roots {
        for library_root in library_roots(steam_root) {
            push_steam_root(&mut roots, library_root);
        }
    }
    roots
}

fn manifest_app_ids(roots: &[PathBuf]) -> (Vec<u32>, Vec<u32>) {
    let mut app_ids = BTreeSet::new();
    let mut installed_app_ids = BTreeSet::new();
    for root in roots {
        let steamapps = root.join("steamapps");
        let Ok(entries) = fs::read_dir(&steamapps) else {
            continue;
        };
        for entry in entries.flatten() {
            let filename = entry.file_name().to_string_lossy().to_ascii_lowercase();
            let Some(app_id) = filename
                .strip_prefix("appmanifest_")
                .and_then(|filename| filename.strip_suffix(".acf"))
                .and_then(|app_id| app_id.parse::<u32>().ok())
                .filter(|app_id| *app_id > 0)
            else {
                continue;
            };
            app_ids.insert(app_id);
            let Some(contents) = read_text(&entry.path()) else {
                continue;
            };
            let parsed = parse_vdf(&contents);
            let app_state = child_object(&parsed, "AppState").unwrap_or(&parsed);
            let Some(install_dir) = scalar(app_state, "installdir")
                .map(str::trim)
                .filter(|value| !value.is_empty())
            else {
                continue;
            };
            if steamapps.join("common").join(install_dir).is_dir() {
                installed_app_ids.insert(app_id);
            }
        }
    }
    (app_ids.into_iter().collect(), installed_app_ids.into_iter().collect())
}

fn libraryfolder_app_ids(steam_root: &Path) -> Vec<u32> {
    let folders_path = steam_root.join("steamapps").join("libraryfolders.vdf");
    let Some(contents) = read_text(&folders_path) else {
        return Vec::new();
    };
    let parsed = parse_vdf(&contents);
    let folders = child_object(&parsed, "libraryfolders").unwrap_or(&parsed);
    let mut app_ids = BTreeSet::new();
    for (_, value) in folders {
        let Some(folder) = object(value) else {
            continue;
        };
        if let Some(apps) = child_object(folder, "apps") {
            app_ids.extend(apps.iter().filter_map(|(app_id, _)| app_id.parse::<u32>().ok()).filter(|app_id| *app_id > 0));
        }
    }
    app_ids.into_iter().collect()
}

fn account_details(steam_root: &Path) -> (Option<String>, Option<PathBuf>) {
    let login_users = steam_root.join("config").join("loginusers.vdf");
    let Some(contents) = read_text(&login_users) else {
        return (None, None);
    };
    let parsed = parse_vdf(&contents);
    let users = child_object(&parsed, "users").unwrap_or(&parsed);
    let mut accounts: Vec<(bool, u64, u32, Option<String>)> = users
        .iter()
        .filter_map(|(steam_id, value)| {
            let user = object(value)?;
            let id = steam_id.parse::<u64>().ok()?;
            let account_id = id.checked_sub(76_561_197_960_265_728)?;
            let account_id = u32::try_from(account_id).ok()?;
            let timestamp = scalar(user, "timestamp")
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(0);
            let most_recent = scalar(user, "MostRecent")
                .map(|value| value == "1")
                .unwrap_or(false);
            let persona = scalar(user, "PersonaName").map(str::to_owned);
            Some((most_recent, timestamp, account_id, persona))
        })
        .collect::<Vec<_>>();
    accounts.sort_by_key(|(most_recent, timestamp, _, _)| (*most_recent, *timestamp));
    let Some((_, _, account_id, persona)) = accounts.pop() else {
        return (None, None);
    };
    let local_config = steam_root
        .join("userdata")
        .join(account_id.to_string())
        .join("config")
        .join("localconfig.vdf");
    (persona, local_config.exists().then_some(local_config))
}

fn game_stats(local_config: Option<&Path>) -> Vec<SteamAppStats> {
    let Some(path) = local_config else {
        return Vec::new();
    };
    let Some(contents) = read_text(path) else {
        return Vec::new();
    };
    let parsed = parse_vdf(&contents);
    let Some(user_store) = child_object(&parsed, "UserLocalConfigStore") else {
        return Vec::new();
    };
    let Some(software) = child_object(user_store, "Software") else {
        return Vec::new();
    };
    let Some(valve) = child_object(software, "Valve") else {
        return Vec::new();
    };
    let Some(steam) = child_object(valve, "Steam") else {
        return Vec::new();
    };
    let Some(apps) = child_object(steam, "Apps") else {
        return Vec::new();
    };

    let mut stats = apps
        .iter()
        .filter_map(|(app_id, value)| {
            let app_id = app_id.parse::<u32>().ok()?;
            let app = object(value)?;
            let last_played_at = scalar(app, "LastPlayed")
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(0);
            let playtime_minutes = scalar(app, "Playtime")
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(0);
            let playtime_two_weeks_minutes = scalar(app, "Playtime2wks")
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(0);
            if last_played_at == 0 && playtime_minutes == 0 && playtime_two_weeks_minutes == 0 {
                return None;
            }
            Some(SteamAppStats {
                app_id,
                playtime_minutes,
                playtime_two_weeks_minutes,
                last_played_at,
            })
        })
        .collect::<Vec<_>>();
    stats.sort_by_key(|game| std::cmp::Reverse(game.last_played_at));
    stats
}

fn scan_steam_library_sync(custom_folder: Option<String>) -> SteamLibrarySnapshot {
    let scanned_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    let requested_root = custom_folder
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from);
    let mut steam_roots = Vec::new();
    if let Some(requested_root) = requested_root {
        push_steam_root(&mut steam_roots, requested_root);
    }
    for detected_root in discover_steam_roots() {
        push_steam_root(&mut steam_roots, detected_root);
    }
    let Some(steam_root) = steam_roots.first().cloned() else {
        return SteamLibrarySnapshot {
            steam_found: false,
            steam_root: None,
            lua_folder_found: false,
            account_name: None,
            lua_app_ids: Vec::new(),
            library_app_ids: Vec::new(),
            installed_app_ids: Vec::new(),
            game_stats: Vec::new(),
            recent_games: Vec::new(),
            scanned_at,
        };
    };

    // Ensure OpenSteamTool has valid manifest resolver settings configured
    let _ = installer::ensure_opensteamtool_manifest_config(&steam_root);

    let mut lua_folder_found = false;
    let mut lua_ids = BTreeSet::new();
    let mut library_ids = BTreeSet::new();
    for root in &steam_roots {
        let (folder_found, ids) = lua_app_ids(root);
        lua_folder_found |= folder_found;
        lua_ids.extend(ids);
        library_ids.extend(libraryfolder_app_ids(root));
    }
    let roots = collect_library_roots(&steam_roots);
    // Automatically synchronize depotcache manifests: mirror any manifests in config/depotcache
    // to root depotcache (and secondary library folders) so Steam accurately calculates game sizes!
    let _ = installer::auto_sync_depotcache_manifests(&steam_root, &roots);
    let (manifest_app_ids, installed_app_ids) = manifest_app_ids(&roots);
    library_ids.extend(manifest_app_ids);
    let (account_name, local_config) = account_details(&steam_root);
    let game_stats = game_stats(local_config.as_deref());
    let recent_games = game_stats
        .iter()
        .filter(|game| game.last_played_at > 0)
        .take(20)
        .cloned()
        .collect();

    SteamLibrarySnapshot {
        steam_found: true,
        steam_root: Some(steam_root.to_string_lossy().into_owned()),
        lua_folder_found,
        account_name,
        lua_app_ids: lua_ids.into_iter().collect(),
        library_app_ids: library_ids.into_iter().collect(),
        installed_app_ids,
        game_stats,
        recent_games,
        scanned_at,
    }
}

#[tauri::command]
async fn scan_steam_library(steam_folder: Option<String>) -> Result<SteamLibrarySnapshot, String> {
    // Steam discovery reads registry values, walks library folders, and parses
    // localconfig.vdf. Keep that synchronous disk work off Tauri's UI thread so
    // the window can render and respond while the local library is scanned.
    tauri::async_runtime::spawn_blocking(move || scan_steam_library_sync(steam_folder))
        .await
        .map_err(|error| format!("Steam library scan task failed: {error}"))
}

#[tauri::command]
async fn launch_game(
    app_id: u32,
    steam_folder: Option<String>,
    game_name: Option<String>,
    launch_options: Option<String>,
    custom_path: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_runtime::launch_game_sync(app_id, steam_folder, game_name, launch_options, custom_path)
    })
    .await
    .map_err(|error| format!("Game launch task failed: {error}"))?
}

#[tauri::command]
async fn stop_game(
    app_id: u32,
    steam_folder: Option<String>,
    custom_path: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_runtime::stop_game_sync(app_id, steam_folder, custom_path)
    })
    .await
    .map_err(|error| format!("Game stop task failed: {error}"))?
}

#[tauri::command]
async fn get_running_game_ids(
    candidates: Option<Vec<game_runtime::GameCandidate>>,
    steam_folder: Option<String>,
) -> Result<Vec<u32>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_runtime::running_game_ids_sync(candidates, steam_folder)
    })
    .await
    .map_err(|error| format!("Running game scan task failed: {error}"))?
}

#[tauri::command]
async fn check_installed_games(
    app_ids: Vec<u32>,
    steam_folder: Option<String>,
) -> Result<Vec<u32>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_runtime::installed_game_ids_sync(app_ids, steam_folder)
    })
    .await
    .map_err(|error| format!("Installed game check failed: {error}"))
}

#[tauri::command]
fn open_steam_install(app_id: u32) -> Result<(), String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &format!("steam://install/{app_id}")])
            .creation_flags(0x08000000)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not open the Steam install page: {error}"))
    }
    #[cfg(not(windows))]
    {
        Err("Opening Steam installs is currently supported on Windows only.".to_owned())
    }
}

#[tauri::command]
async fn open_game_folder(
    app_id: u32,
    steam_folder: Option<String>,
    custom_path: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let game_directory = if let Some(path) = custom_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = std::path::PathBuf::from(path);
            if p.is_dir() {
                p
            } else if p.is_file() {
                p.parent().map(|p| p.to_path_buf()).unwrap_or(p)
            } else {
                return Err(format!("Direct game folder not found at '{}'", path));
            }
        } else {
            if app_id == 0 {
                return Err("A valid Steam App ID is required.".to_owned());
            }
            game_runtime::installed_game_directory(app_id, steam_folder)?
        };
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("explorer.exe")
                .arg(&game_directory)
                .creation_flags(0x08000000)
                .spawn()
                .map(|_| ())
                .map_err(|error| format!("Could not open the game folder: {error}"))
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&game_directory)
                .spawn()
                .map(|_| ())
                .map_err(|error| format!("Could not open the game folder: {error}"))
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&game_directory)
                .spawn()
                .map(|_| ())
                .map_err(|error| format!("Could not open the game folder: {error}"))
        }
    })
    .await
    .map_err(|error| format!("Open game folder task failed: {error}"))?
}

#[tauri::command]
async fn create_game_desktop_shortcut(
    app_id: u32,
    game_name: String,
    steam_folder: Option<String>,
    custom_path: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (game_directory, explicit_executable) = if let Some(path) = custom_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = std::path::PathBuf::from(path);
            if p.is_file() {
                (p.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| p.clone()), Some(p))
            } else if p.is_dir() {
                (p, None)
            } else {
                return Err(format!("Direct game folder not found at '{}'", path));
            }
        } else {
            if app_id == 0 {
                return Err("A valid Steam App ID is required.".to_owned());
            }
            (game_runtime::installed_game_directory(app_id, steam_folder)?, None)
        };
        let game_name = game_name.trim();
        let executable = match explicit_executable {
            Some(exe) => exe,
            None => game_runtime::find_game_executable(
                &game_directory,
                (!game_name.is_empty()).then_some(game_name),
            )?,
        };

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;

            let shortcut_name = game_name
                .chars()
                .map(|character| {
                    if character.is_control() || "<>:\"/\\|?*".contains(character) {
                        '_'
                    } else {
                        character
                    }
                })
                .collect::<String>()
                .trim()
                .trim_end_matches(['.', ' '])
                .to_owned();
            let shortcut_name = if shortcut_name.is_empty() {
                format!("Steam game {app_id}")
            } else {
                shortcut_name
            };
            let executable_path = executable.to_string_lossy();
            let working_directory = game_directory.to_string_lossy();
            let description = if game_name.is_empty() {
                format!("Launch Steam game {app_id}")
            } else {
                format!("Launch {game_name}")
            };
            let script = format!(
                "$shell = New-Object -ComObject WScript.Shell; $desktop = $shell.SpecialFolders('Desktop'); $shortcut = $shell.CreateShortcut([IO.Path]::Combine($desktop, {})); $shortcut.TargetPath = {}; $shortcut.WorkingDirectory = {}; $shortcut.Description = {}; $shortcut.Save()",
                powershell_literal(&format!("{shortcut_name}.lnk")),
                powershell_literal(&executable_path),
                powershell_literal(&working_directory),
                powershell_literal(&description),
            );
            let output = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", &script])
                .creation_flags(0x08000000)
                .output()
                .map_err(|error| format!("Could not create the desktop shortcut: {error}"))?;
            if !output.status.success() {
                let detail = String::from_utf8_lossy(&output.stderr).trim().to_owned();
                return Err(if detail.is_empty() {
                    "Windows could not create the desktop shortcut.".to_owned()
                } else {
                    format!("Windows could not create the desktop shortcut: {detail}")
                });
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = (executable, game_directory, game_name);
            Err("Desktop shortcuts are currently supported on Windows only.".to_owned())
        }
    })
    .await
    .map_err(|error| format!("Desktop shortcut task failed: {error}"))?
}

#[cfg(windows)]
fn powershell_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub(crate) fn steam_library_cover_url(header_url: &str) -> Option<String> {
    let (path, query) = header_url.split_once('?').unwrap_or((header_url, ""));
    let (directory, filename) = path.rsplit_once('/')?;
    if filename != "header.jpg"
        || !header_url.starts_with("https://")
        || !header_url.contains(".steamstatic.com/store_item_assets/steam/apps/")
    {
        return None;
    }
    let suffix = if query.is_empty() {
        String::new()
    } else {
        format!("?{query}")
    };
    Some(format!("{directory}/library_600x900.jpg{suffix}"))
}

#[tauri::command]
async fn fetch_steam_artwork_links(
    app_id: u32,
    steam_folder: Option<String>,
) -> Result<SteamArtworkLinks, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }

    let detected_root = discover_steam_root();
    let requested_root = steam_folder
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from);
    let steam_root = requested_root.or(detected_root);

    let (local_cover_path, local_header_path) = match steam_root.as_deref() {
        Some(root) => (
            installer::find_local_cover_art(root, app_id).map(|p| p.to_string_lossy().into_owned()),
            installer::find_local_header_art(root, app_id)
                .map(|p| p.to_string_lossy().into_owned()),
        ),
        None => (None, None),
    };

    let client = STEAM_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("DeadSteam/0.1")
            .build()
            .expect("valid Steam HTTP client configuration")
    });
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
    let entry = &payload[app_id.to_string()];
    let name = entry["data"]["name"].as_str().map(str::to_owned);
    let header_url = entry["data"]["header_image"]
        .as_str()
        .filter(|url| {
            url.starts_with("https://")
                && url.contains(".steamstatic.com/store_item_assets/steam/apps/")
        })
        .map(str::to_owned);
    let cover_url = header_url.as_deref().and_then(steam_library_cover_url);

    Ok(SteamArtworkLinks {
        app_id,
        name,
        header_url,
        cover_url,
        local_cover_path,
        local_header_path,
    })
}

fn artwork_extension(content_type: &str) -> Option<&'static str> {
    match content_type
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/webp" => Some("webp"),
        "image/avif" => Some("avif"),
        _ => None,
    }
}

fn is_cacheable_artwork_source(url: &reqwest::Url) -> bool {
    match url.scheme() {
        "https" => true,
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1")),
        _ => false,
    }
}

fn artwork_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|path| path.join("artwork"))
        .map_err(|error| format!("Could not locate the artwork cache: {error}"))
}

fn artwork_source_hash(source_url: &str) -> String {
    let hash = source_url
        .bytes()
        .fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)
        });
    format!("{hash:016x}")
}

fn remove_cached_artwork_files(cache_dir: &Path, app_id: u32) -> Result<usize, String> {
    if !cache_dir.exists() {
        return Ok(0);
    }
    let prefix = format!("{app_id}-");
    let mut removed = 0;
    for entry in fs::read_dir(cache_dir)
        .map_err(|error| format!("Could not read the artwork cache: {error}"))?
        .flatten()
    {
        let path = entry.path();
        let matches_app = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(&prefix));
        let is_file = fs::symlink_metadata(&path)
            .map(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
            .unwrap_or(false);
        if matches_app && is_file {
            fs::remove_file(&path).map_err(|error| {
                format!(
                    "Could not remove cached artwork {}: {error}",
                    path.display()
                )
            })?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[tauri::command]
async fn cache_artwork_image(
    app: AppHandle,
    app_id: u32,
    kind: String,
    source_url: String,
) -> Result<String, String> {
    if app_id == 0 || !matches!(kind.as_str(), "cover" | "header" | "hero") {
        return Err("A valid game artwork request is required.".to_owned());
    }

    let local_file = if let Ok(url) = reqwest::Url::parse(&source_url) {
        if url.scheme() == "file" {
            url.to_file_path().ok()
        } else {
            None
        }
    } else {
        let p = PathBuf::from(&source_url);
        if p.is_file() {
            Some(p)
        } else {
            None
        }
    };

    let cache_dir = artwork_cache_dir(&app)?;
    fs::create_dir_all(&cache_dir)
        .map_err(|error| format!("Could not create the artwork cache: {error}"))?;

    if let Some(file_path) = local_file {
        if file_path.is_file() {
            let ext = file_path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("jpg")
                .to_ascii_lowercase();
            let source_hash = artwork_source_hash(&source_url);
            let cache_stem = format!("{app_id}-{kind}-{source_hash}");
            let target_path = cache_dir.join(format!("{cache_stem}.{ext}"));
            if !target_path.is_file() {
                let _ = fs::copy(&file_path, &target_path);
            }
            return Ok(target_path.to_string_lossy().into_owned());
        }
    }

    let source = reqwest::Url::parse(&source_url)
        .map_err(|error| format!("Invalid artwork URL: {error}"))?;
    if !is_cacheable_artwork_source(&source) {
        return Err("This artwork URL cannot be cached by DeadSteam.".to_owned());
    }

    let source_hash = artwork_source_hash(&source_url);
    let cache_stem = format!("{app_id}-{kind}-{source_hash}");
    let metadata_path = cache_dir.join(format!("{cache_stem}.json"));
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    if let Ok(metadata_bytes) = fs::read(&metadata_path) {
        if let Ok(metadata) = serde_json::from_slice::<ArtworkCacheMetadata>(&metadata_bytes) {
            if metadata.source_url == source_url
                && now.saturating_sub(metadata.cached_at) < ARTWORK_CACHE_TTL_SECS
            {
                if let Some(extension) = artwork_extension(&metadata.content_type) {
                    let image_path = cache_dir.join(format!("{cache_stem}.{extension}"));
                    if image_path.is_file() {
                        return Ok(image_path.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }

    let client = STEAM_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("DeadSteam/0.1")
            .build()
            .expect("valid Steam HTTP client configuration")
    });
    let response = client
        .get(source)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Artwork request failed: {error}"))?;
    if !is_cacheable_artwork_source(response.url()) {
        return Err("Artwork redirected to a URL that cannot be cached.".to_owned());
    }
    if response
        .content_length()
        .is_some_and(|length| length > 20 * 1024 * 1024)
    {
        return Err("Artwork image is larger than the cache limit.".to_owned());
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    let extension = artwork_extension(&content_type)
        .ok_or_else(|| "The artwork response was not a supported image.".to_owned())?;
    let image_bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Could not read artwork image: {error}"))?;
    if image_bytes.is_empty() || image_bytes.len() > 20 * 1024 * 1024 {
        return Err("The artwork response had an invalid image size.".to_owned());
    }

    let image_path = cache_dir.join(format!("{cache_stem}.{extension}"));
    let temp_path = cache_dir.join(format!("{cache_stem}.tmp"));
    let metadata = ArtworkCacheMetadata {
        source_url,
        cached_at: now,
        content_type,
    };
    let _write_guard = ARTWORK_CACHE_WRITE_LOCK
        .lock()
        .map_err(|error| format!("Artwork cache lock failed: {error}"))?;
    fs::write(&temp_path, &image_bytes)
        .map_err(|error| format!("Could not write artwork cache: {error}"))?;
    for old_extension in ["jpg", "png", "webp", "avif"] {
        let old_path = cache_dir.join(format!("{cache_stem}.{old_extension}"));
        if old_path != image_path && old_path.is_file() {
            let _ = fs::remove_file(old_path);
        }
    }
    if image_path.is_file() {
        let _ = fs::remove_file(&image_path);
    }
    fs::rename(&temp_path, &image_path)
        .map_err(|error| format!("Could not finalize artwork cache: {error}"))?;
    let metadata_json = serde_json::to_vec(&metadata)
        .map_err(|error| format!("Could not encode artwork cache metadata: {error}"))?;
    fs::write(&metadata_path, metadata_json)
        .map_err(|error| format!("Could not save artwork cache metadata: {error}"))?;

    Ok(image_path.to_string_lossy().into_owned())
}

#[tauri::command]
fn remove_artwork_cache_for_game(app: AppHandle, app_id: u32) -> Result<usize, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }
    let cache_dir = artwork_cache_dir(&app)?;
    let _write_guard = ARTWORK_CACHE_WRITE_LOCK
        .lock()
        .map_err(|error| format!("Artwork cache lock failed: {error}"))?;
    remove_cached_artwork_files(&cache_dir, app_id)
}

#[tauri::command]
async fn clear_artwork_cache(app: AppHandle) -> Result<usize, String> {
    let cache_dir = artwork_cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _write_guard = ARTWORK_CACHE_WRITE_LOCK
            .lock()
            .map_err(|error| format!("Artwork cache lock failed: {error}"))?;
        if !cache_dir.exists() {
            return Ok(0);
        }
        let removed_files = fs::read_dir(&cache_dir)
            .map_err(|error| format!("Could not read the artwork cache: {error}"))?
            .filter_map(Result::ok)
            .filter(|entry| entry.path().is_file())
            .count();
        fs::remove_dir_all(&cache_dir)
            .map_err(|error| format!("Could not clear the artwork cache: {error}"))?;
        Ok(removed_files)
    })
    .await
    .map_err(|error| format!("Artwork cache clear task failed: {error}"))?
}

#[tauri::command]
async fn search_steam_games(query: String) -> Result<Vec<SteamSearchGame>, String> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let query = query.chars().take(100).collect::<String>();

    let client = STEAM_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("DeadSteam/0.1")
            .build()
            .expect("valid Steam HTTP client configuration")
    });
    let response = client
        .get("https://store.steampowered.com/api/storesearch/")
        .query(&[
            ("term", query),
            ("l", "english".to_owned()),
            ("cc", "us".to_owned()),
        ])
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Steam search request failed: {error}"))?;
    let payload = response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| format!("Steam returned invalid search data: {error}"))?;

    let mut seen = BTreeSet::new();
    let results = payload["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["type"].as_str() == Some("app"))
        .filter_map(|item| {
            let app_id = item["id"]
                .as_u64()
                .and_then(|value| u32::try_from(value).ok())?;
            let name = item["name"].as_str()?.trim();
            if app_id == 0 || name.is_empty() || !seen.insert(app_id) {
                return None;
            }
            Some(SteamSearchGame {
                app_id,
                name: name.chars().take(120).collect(),
            })
        })
        .take(40)
        .collect();

    Ok(results)
}

fn clean_path_str(path: &Path) -> String {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        stripped.to_owned()
    } else {
        s.into_owned()
    }
}

fn is_path_within(child: &Path, parent: &Path) -> bool {
    let child_s = clean_path_str(child)
        .to_ascii_lowercase()
        .replace('/', "\\");
    let parent_s = clean_path_str(parent)
        .to_ascii_lowercase()
        .replace('/', "\\");
    let parent_trimmed = parent_s.trim_end_matches('\\');
    if child_s == parent_trimmed {
        return true;
    }
    if child_s.starts_with(parent_trimmed) {
        let remainder = &child_s[parent_trimmed.len()..];
        return remainder.starts_with('\\');
    }
    false
}

fn remove_file_if_present(path: &Path, allowed_root: &Path) -> Result<bool, String> {
    let Some(parent) = path.parent() else {
        return Err(format!("Invalid Steam file path: {}", path.display()));
    };
    if !parent.exists() {
        return Ok(false);
    }
    let canonical_parent = parent
        .canonicalize()
        .map_err(|error| format!("Could not access {}: {error}", parent.display()))?;
    if !is_path_within(&canonical_parent, allowed_root) {
        return Err(format!(
            "Refusing to remove a file outside the Steam folder: {}",
            path.display()
        ));
    }

    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("Could not inspect {}: {error}", path.display())),
    };
    if metadata.is_dir() && !metadata.file_type().is_symlink() {
        return Err(format!(
            "Expected a file but found a directory: {}",
            path.display()
        ));
    }
    fs::remove_file(path)
        .map_err(|error| format!("Could not remove {}: {error}", path.display()))?;
    Ok(true)
}

fn validated_install_directory(
    common_dir: &Path,
    steamapps_root: &Path,
    install_dir: &str,
) -> Result<Option<PathBuf>, String> {
    let mut components = Path::new(install_dir.trim()).components();
    let Some(std::path::Component::Normal(directory_name)) = components.next() else {
        return Err("Steam reported an invalid game installation folder.".to_owned());
    };
    if components.next().is_some() {
        return Err("Steam reported a game folder outside its common directory.".to_owned());
    }

    let target = common_dir.join(directory_name);
    let metadata = match fs::symlink_metadata(&target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Could not inspect game folder {}: {error}",
                target.display()
            ))
        }
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(format!(
            "Refusing to remove an unsafe game folder: {}",
            target.display()
        ));
    }

    let common_root = common_dir
        .canonicalize()
        .map_err(|error| format!("Could not verify Steam's common folder: {error}"))?;
    if !is_path_within(&common_root, steamapps_root) {
        return Err("Refusing to remove a game folder outside this Steam library.".to_owned());
    }
    let canonical_target = target
        .canonicalize()
        .map_err(|error| format!("Could not verify game folder {}: {error}", target.display()))?;
    if !is_path_within(&canonical_target, &common_root) {
        return Err(format!(
            "Refusing to remove a game folder outside Steam: {}",
            target.display()
        ));
    }
    Ok(Some(canonical_target))
}

fn remove_steam_game_sync(
    app_id: u32,
    steam_folder: Option<String>,
    keep_lua: bool,
) -> Result<SteamRemovalReceipt, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }

    let detected_root = discover_steam_root();
    let requested_root = steam_folder
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from);
    let root = requested_root
        .or(detected_root)
        .ok_or_else(|| "Could not find the configured Steam installation folder.".to_owned())?;
    let steam_root = root
        .canonicalize()
        .map_err(|error| format!("Could not access Steam folder {}: {error}", root.display()))?;
    if !steam_root.join("steamapps").is_dir() || !steam_root.join("steam.exe").is_file() {
        return Err("The configured folder does not look like a Steam installation.".to_owned());
    }

    let mut config_paths = Vec::new();
    if !keep_lua {
        let exact_lua = format!("{app_id}.lua").to_ascii_lowercase();
        let prefix_lua = format!("{app_id}_").to_ascii_lowercase();
        let mut associated_depot_ids = std::collections::HashSet::new();
        associated_depot_ids.insert(app_id);

        for folder_name in ["stplug-in", "lua"] {
            let dir = steam_root.join("config").join(folder_name);
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if !path.is_file() {
                        continue;
                    }
                    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                        continue;
                    };
                    let lower = name.to_ascii_lowercase();
                    let is_app_file = lower == exact_lua
                        || lower == format!("{app_id}.key")
                        || lower == format!("{app_id}.vdf")
                        || (lower.starts_with(&prefix_lua)
                            && (lower.ends_with(".lua")
                                || lower.ends_with(".key")
                                || lower.ends_with(".vdf")));

                    if is_app_file {
                        // Inspect file to collect any referenced depot IDs
                        if let Ok(content) = fs::read_to_string(&path) {
                            for line in content.lines() {
                                let line_lower = line.trim().to_ascii_lowercase();
                                if line_lower.starts_with("addappid")
                                    || line_lower.starts_with("setmanifestid")
                                {
                                    if let Some(open) = line_lower.find('(') {
                                        let after_paren = &line_lower[open + 1..];
                                        if let Some(depot_str) =
                                            after_paren.split(&[',', ')'][..]).next()
                                        {
                                            let cleaned = depot_str
                                                .trim()
                                                .trim_matches(|c| c == '"' || c == '\'');
                                            if let Ok(depot_id) = cleaned.parse::<u32>() {
                                                associated_depot_ids.insert(depot_id);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        config_paths.push(path);
                    }
                }
            }
        }

        let mut depot_dirs = vec![
            steam_root.join("config").join("depotcache"),
            steam_root.join("depotcache"),
        ];
        for library_root in library_roots(&steam_root) {
            if let Ok(canonical_library) = library_root.canonicalize() {
                depot_dirs.push(canonical_library.join("depotcache"));
                depot_dirs.push(canonical_library.join("steamapps").join("depotcache"));
            }
        }

        for depot_dir in depot_dirs {
            if let Ok(entries) = fs::read_dir(&depot_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if !path.is_file() {
                        continue;
                    }
                    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                        continue;
                    };
                    let lower = name.to_ascii_lowercase();
                    if lower.ends_with(".manifest") {
                        let stem = lower.trim_end_matches(".manifest");
                        let prefix = stem.split('_').next().unwrap_or("");
                        if let Ok(depot_id) = prefix.parse::<u32>() {
                            if associated_depot_ids.contains(&depot_id) {
                                config_paths.push(path);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut manifest_paths = Vec::new();
    let mut game_directories = Vec::new();
    for library_root in library_roots(&steam_root) {
        let canonical_library = match library_root.canonicalize() {
            Ok(c) => c,
            Err(_) => continue,
        };
        let steamapps = canonical_library.join("steamapps");
        if !steamapps.is_dir() {
            continue;
        }

        let downloading_path = steamapps.join("downloading").join(app_id.to_string());
        if downloading_path.is_dir() {
            let _ = fs::remove_dir_all(&downloading_path);
        }
        let temp_path = steamapps.join("temp").join(app_id.to_string());
        if temp_path.is_dir() {
            let _ = fs::remove_dir_all(&temp_path);
        }

        let manifest_path = steamapps.join(format!("appmanifest_{app_id}.acf"));
        let metadata = match fs::symlink_metadata(&manifest_path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                return Err(format!(
                    "Could not inspect {}: {error}",
                    manifest_path.display()
                ))
            }
        };
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!(
                "Refusing to use an unsafe Steam app manifest: {}",
                manifest_path.display()
            ));
        }

        if let Some(contents) = read_text(&manifest_path) {
            let parsed = parse_vdf(&contents);
            let app_state = child_object(&parsed, "AppState").unwrap_or(&parsed);
            if let Some(install_dir) = scalar(app_state, "installdir") {
                if let Some(game_directory) =
                    validated_install_directory(&steamapps.join("common"), &steamapps, install_dir)?
                {
                    game_directories.push(game_directory);
                }
            }
        } else {
            return Err(format!(
                "Could not read Steam app manifest: {}",
                manifest_path.display()
            ));
        }
        manifest_paths.push((manifest_path, canonical_library));
    }

    let mut failures = Vec::new();
    let mut steam_files_removed = 0;
    let mut game_directories_removed = 0;
    let mut app_manifests_removed = 0;
    for path in config_paths {
        match remove_file_if_present(&path, &steam_root) {
            Ok(true) => steam_files_removed += 1,
            Ok(false) => {}
            Err(error) => failures.push(error),
        }
    }
    for path in game_directories {
        if !path.exists() {
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(()) => game_directories_removed += 1,
            Err(error) => failures.push(format!(
                "Could not remove game folder {}: {error}",
                path.display()
            )),
        }
    }
    for (path, allowed_root) in manifest_paths {
        match remove_file_if_present(&path, &allowed_root) {
            Ok(true) => app_manifests_removed += 1,
            Ok(false) => {}
            Err(error) => failures.push(error),
        }
    }
    if !failures.is_empty() {
        return Err(format!("Removal was incomplete: {}", failures.join("; ")));
    }

    Ok(SteamRemovalReceipt {
        steam_files_removed,
        game_directories_removed,
        app_manifests_removed,
    })
}

#[tauri::command]
async fn remove_steam_game(
    app_id: u32,
    steam_folder: Option<String>,
    custom_path: Option<String>,
    keep_lua: Option<bool>,
) -> Result<SteamRemovalReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let keep_lua_files = keep_lua.unwrap_or(true);
        if let Some(path) = custom_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = std::path::PathBuf::from(path);
            let mut removed_dirs = 0;
            if p.exists() {
                if p.is_dir() {
                    let _ = std::fs::remove_dir_all(&p);
                    removed_dirs = 1;
                } else if p.is_file() {
                    let _ = std::fs::remove_file(&p);
                    removed_dirs = 1;
                }
            }
            if !keep_lua_files {
                let _ = remove_steam_game_sync(app_id, steam_folder, false);
            }
            return Ok(SteamRemovalReceipt {
                steam_files_removed: 0,
                game_directories_removed: removed_dirs,
                app_manifests_removed: 0,
            });
        }
        remove_steam_game_sync(app_id, steam_folder, keep_lua_files)
    })
    .await
    .map_err(|error| format!("Game removal task failed: {error}"))?
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct GameExecutableCheck {
    found: bool,
    executable: Option<String>,
    directory: Option<String>,
    error: Option<String>,
}

#[tauri::command]
async fn check_game_executable(
    app_id: u32,
    steam_folder: Option<String>,
    custom_path: Option<String>,
    game_name: Option<String>,
) -> Result<GameExecutableCheck, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dir, explicit_exe) = if let Some(path) = custom_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(path);
            if p.is_file() {
                (p.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| p.clone()), Some(p))
            } else if p.is_dir() {
                (p, None)
            } else {
                return Ok(GameExecutableCheck {
                    found: false,
                    executable: None,
                    directory: None,
                    error: Some("Installation folder does not exist.".to_string()),
                });
            }
        } else {
            match game_runtime::installed_game_directory(app_id, steam_folder) {
                Ok(d) => (d, None),
                Err(e) => {
                    return Ok(GameExecutableCheck {
                        found: false,
                        executable: None,
                        directory: None,
                        error: Some(e),
                    });
                }
            }
        };

        if let Some(ref exe) = explicit_exe {
            if exe.is_file() {
                return Ok(GameExecutableCheck {
                    found: true,
                    executable: Some(clean_path_str(exe)),
                    directory: Some(clean_path_str(&dir)),
                    error: None,
                });
            }
        }

        match game_runtime::find_game_executable(&dir, game_name.as_deref()) {
            Ok(exe) => Ok(GameExecutableCheck {
                found: true,
                executable: Some(clean_path_str(&exe)),
                directory: Some(clean_path_str(&dir)),
                error: None,
            }),
            Err(e) => Ok(GameExecutableCheck {
                found: false,
                executable: None,
                directory: Some(clean_path_str(&dir)),
                error: Some(e),
            }),
        }
    })
    .await
    .map_err(|e| format!("Check game executable failed: {e}"))?
}


#[tauri::command]
async fn install_steam_game(
    app_id: u32,
    steam_folder: Option<String>,
    include_manifests: Option<bool>,
    repositories: Option<Vec<String>>,
    backend_url: Option<String>,
) -> Result<installer::SteamInstallReceipt, String> {
    installer::install_steam_game_impl(
        app_id,
        steam_folder,
        include_manifests,
        repositories,
        backend_url,
    )
    .await
}

#[tauri::command]
async fn repair_steam_download_cache(
    app_id: u32,
    steam_folder: Option<String>,
) -> Result<installer::SteamRepairReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        installer::repair_steam_download_cache_impl(app_id, steam_folder)
    })
    .await
    .map_err(|e| format!("Worker thread failed: {e}"))?
}

#[tauri::command]
async fn check_game_bypass(app_id: u32) -> Result<game_bypasses::GameBypassInfo, String> {
    game_bypasses::check_game_bypass_impl(app_id).await
}

#[tauri::command]
async fn is_game_bypass_applied(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::is_game_bypass_applied_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Check game bypass status failed: {e}"))?
}

#[tauri::command]
async fn remove_game_bypass(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::remove_game_bypass_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Remove game bypass failed: {e}"))?
}

#[tauri::command]
async fn install_game_bypass(
    app: AppHandle,
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<game_bypasses::GameBypassInstallReceipt, String> {
    game_bypasses::install_game_bypass_impl(app, app_id, steam_folder, custom_target_folder).await
}

#[tauri::command]
async fn install_game_bypass_files(
    app: AppHandle,
    app_id: u32,
    files: Vec<game_bypasses::GameBypassFile>,
    target_folder: String,
) -> Result<game_bypasses::GameBypassInstallReceipt, String> {
    game_bypasses::install_game_bypass_files_impl(app, app_id, files, target_folder).await
}

#[tauri::command]
async fn install_game_fix_files(
    app: AppHandle,
    files: Vec<game_bypasses::GameBypassFile>,
    target_folder: String,
) -> Result<game_bypasses::GameBypassInstallReceipt, String> {
    game_bypasses::install_game_bypass_files_impl(app, 0, files, target_folder).await
}

#[tauri::command]
async fn check_online_fix(game_title: String) -> Result<game_bypasses::OnlineFixInfo, String> {
    game_bypasses::check_online_fix_impl(game_title).await
}

#[tauri::command]
async fn is_online_fix_applied(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::is_online_fix_applied_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Check Online-Fix status failed: {e}"))?
}

#[tauri::command]
async fn install_online_fix(
    app: AppHandle,
    app_id: u32,
    game_title: String,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<game_bypasses::GameBypassInstallReceipt, String> {
    game_bypasses::install_online_fix_impl(app, app_id, game_title, steam_folder, custom_target_folder).await
}

#[tauri::command]
async fn remove_online_fix(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::remove_online_fix_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Remove Online-Fix failed: {e}"))?
}

#[tauri::command]
async fn get_lua_game_cards(
    steam_folder: Option<String>,
) -> Result<Vec<installer::LuaGameCardItem>, String> {
    tauri::async_runtime::spawn_blocking(move || installer::scan_lua_game_cards_sync(steam_folder))
        .await
        .map_err(|e| format!("Lua game cards scan failed: {e}"))?
}

#[tauri::command]
async fn fetch_steam_game_details(
    app_id: u32,
    steam_folder: Option<String>,
) -> Result<installer::SteamGameDetails, String> {
    installer::fetch_steam_game_details_impl(app_id, steam_folder).await
}

#[tauri::command]
fn get_configured_repositories() -> Vec<String> {
    installer::get_configured_repositories_list()
}

#[tauri::command]
fn set_configured_repositories(repositories: Vec<String>) -> Result<Vec<String>, String> {
    installer::set_configured_repositories_list(repositories)
}

#[tauri::command]
fn get_backend_api_url() -> String {
    installer::get_backend_api_url()
}

#[tauri::command]
async fn install_better_steam_tools(
    steam_folder: Option<String>,
    zip_url: Option<String>,
    expected_sha256: Option<String>,
) -> Result<installer::BetterSteamToolsReceipt, String> {
    installer::install_better_steam_tools_impl(steam_folder, zip_url, expected_sha256).await
}

#[tauri::command]
async fn clear_steam_download_cache(
    steam_folder: Option<String>,
) -> Result<installer::ClearSteamDownloadCacheReceipt, String> {
    installer::clear_steam_download_cache_impl(steam_folder)
}

#[tauri::command]
fn get_better_steam_tools_url() -> String {
    installer::get_better_steam_tools_url()
}

#[tauri::command]
fn set_better_steam_tools_url(url: String) -> Result<String, String> {
    installer::set_better_steam_tools_url(url)
}

#[tauri::command]
fn set_backend_api_url(url: String) -> Result<String, String> {
    installer::set_backend_api_url(url)
}

#[tauri::command]
fn set_window_frosted_vibrancy(window: tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if enabled {
            // Real frosted glass: Windows Acrylic blur revealing desktop and windows behind DeadSteam
            if window_vibrancy::apply_acrylic(&window, Some((16, 16, 18, 110))).is_err() {
                let _ = window_vibrancy::apply_blur(&window, Some((16, 16, 18, 110)));
            }
        } else {
            let _ = window_vibrancy::clear_acrylic(&window);
            let _ = window_vibrancy::clear_blur(&window);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if enabled {
            let _ = window_vibrancy::apply_vibrancy(&window, window_vibrancy::NSVisualEffectMaterial::Sidebar, None, None);
        }
    }
    Ok(())
}

#[tauri::command]
fn validate_steam_folder(path: String) -> Result<String, String> {
    let canonical = installer::resolve_steam_root(Some(&path))?;
    Ok(clean_path_str(&canonical))
}

#[tauri::command]
fn detect_steam_folder() -> Result<String, String> {
    let canonical = installer::resolve_steam_root(None)?;
    Ok(clean_path_str(&canonical))
}

#[tauri::command]
fn set_steam_folder_registry(path: String) -> Result<String, String> {
    let canonical = installer::resolve_steam_root(Some(&path))?;
    let clean = clean_path_str(&canonical);
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(r"Software\DeadSteam")
            .map_err(|e| format!("Failed to create registry key: {e}"))?;
        key.set_value("SteamPath", &clean)
            .map_err(|e| format!("Failed to write SteamPath to registry: {e}"))?;
    }
    Ok(clean)
}

#[tauri::command]
fn take_pending_show_installed_games() -> Option<bool> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey(r"Software\DeadSteam") {
            if let Ok(enabled) = key.get_value::<u32, _>("PendingShowInstalledGames") {
                let _ = key.delete_value("PendingShowInstalledGames");
                return Some(enabled != 0);
            }
        }
    }
    None
}

#[tauri::command]
fn set_show_installed_games_preference(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(r"Software\DeadSteam")
            .map_err(|error| format!("Failed to save installed-games preference: {error}"))?;
        key.set_value("ShowInstalledGames", &u32::from(enabled))
            .map_err(|error| format!("Failed to save installed-games preference: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
fn pick_steam_folder() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("Select Steam Installation Directory")
        .pick_folder()
        .map(|path| clean_path_str(&path))
}

#[tauri::command]
fn pick_game_directory(default_path: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new().set_title("Select Game Installation Folder");
    if let Some(ref path) = default_path {
        let p = Path::new(path);
        if p.is_dir() {
            dialog = dialog.set_directory(p);
        } else if let Some(parent) = p.parent() {
            if parent.is_dir() {
                dialog = dialog.set_directory(parent);
            }
        }
    }
    dialog.pick_folder().map(|path| clean_path_str(&path))
}

#[tauri::command]
fn pick_game_executable(default_path: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new()
        .set_title("Select Game Executable")
        .add_filter("Executable (*.exe)", &["exe"]);
    if let Some(ref path) = default_path {
        let p = Path::new(path);
        if p.is_dir() {
            dialog = dialog.set_directory(p);
        } else if let Some(parent) = p.parent() {
            if parent.is_dir() {
                dialog = dialog.set_directory(parent);
            }
        }
    }
    dialog.pick_file().map(|path| clean_path_str(&path))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallerDefaultPaths {
    pub default_install_dir: String,
    pub source_dir: String,
    pub detected_steam_dir: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSetupPayload {
    pub target_dir: String,
    pub source_dir: Option<String>,
    pub steam_path: Option<String>,
    pub show_installed_games: bool,
    pub install_better_steam_tools: bool,
    pub create_desktop_shortcut: bool,
    pub create_start_menu_shortcut: bool,
}

#[tauri::command]
fn is_installer_mode() -> bool {
    std::env::args().any(|arg| arg == "--installer" || arg == "--setup")
}

#[tauri::command]
fn get_installer_default_paths() -> InstallerDefaultPaths {
    let args: Vec<String> = std::env::args().collect();
    let explicit_source = args
        .iter()
        .position(|arg| arg == "--installer" || arg == "--setup")
        .and_then(|idx| args.get(idx + 1))
        .filter(|arg| !arg.starts_with('-'))
        .cloned();

    let current_exe = std::env::current_exe().ok();
    let current_exe_dir = current_exe
        .as_ref()
        .and_then(|p| p.parent().map(|p| p.to_string_lossy().to_string()))
        .unwrap_or_else(|| ".".to_string());

    let source_dir = explicit_source.unwrap_or(current_exe_dir);

    let local_appdata = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| "C:\\Users".to_string());
    let default_install_dir = format!("{}\\Programs\\DeadSteam", local_appdata);
    let detected_steam_dir = discover_steam_root().map(|p| p.to_string_lossy().to_string());

    InstallerDefaultPaths {
        default_install_dir,
        source_dir,
        detected_steam_dir,
    }
}

#[tauri::command]
fn pick_install_directory(default_path: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new().set_title("Select DeadSteam Installation Directory");
    if let Some(ref path) = default_path {
        let p = Path::new(path);
        if p.is_dir() {
            dialog = dialog.set_directory(p);
        }
    }
    dialog.pick_folder().map(|path| clean_path_str(&path))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if !dst.exists() {
        fs::create_dir_all(dst).map_err(|e| format!("Failed to create directory '{}': {e}", dst.display()))?;
    }
    let entries = fs::read_dir(src).map_err(|e| format!("Failed to read directory '{}': {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Directory entry error: {e}"))?;
        let entry_path = entry.path();
        let file_name = entry.file_name();
        let target_item = dst.join(&file_name);

        if entry_path.is_dir() {
            copy_dir_recursive(&entry_path, &target_item)?;
        } else if entry_path.is_file() {
            let _ = fs::copy(&entry_path, &target_item);
        }
    }
    Ok(())
}

#[tauri::command]
async fn perform_installation(payload: InstallSetupPayload) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target_path = PathBuf::from(&payload.target_dir);
        let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let source_path = payload
            .source_dir
            .map(PathBuf::from)
            .unwrap_or_else(|| current_exe.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from(".")));

        // 1. Create target directory and copy payload files if source is different
        fs::create_dir_all(&target_path)
            .map_err(|e| format!("Could not create install directory '{}': {e}", target_path.display()))?;

        if source_path != target_path && source_path.exists() {
            let _ = copy_dir_recursive(&source_path, &target_path);
        }

        let installed_exe = if target_path.join("DeadSteam.exe").exists() {
            target_path.join("DeadSteam.exe")
        } else {
            target_path.join("deadsteam.exe")
        };

        // 2. Steam directory configuration in registry
        if let Some(ref steam_folder) = payload.steam_path {
            if !steam_folder.trim().is_empty() {
                #[cfg(target_os = "windows")]
                {
                    use winreg::enums::HKEY_CURRENT_USER;
                    use winreg::RegKey;
                    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
                    if let Ok((key, _)) = hkcu.create_subkey(r"Software\DeadSteam") {
                        let _ = key.set_value("SteamPath", &steam_folder.trim());
                    }
                }
            }
        }

        // 3. Save library preference and install path in registry
        #[cfg(target_os = "windows")]
        {
            use winreg::enums::HKEY_CURRENT_USER;
            use winreg::RegKey;
            let hkcu = RegKey::predef(HKEY_CURRENT_USER);
            if let Ok((key, _)) = hkcu.create_subkey(r"Software\DeadSteam") {
                let _ = key.set_value("ShowInstalledGames", &u32::from(payload.show_installed_games));
                let _ = key.set_value("PendingShowInstalledGames", &u32::from(payload.show_installed_games));
                let _ = key.set_value("InstallPath", &target_path.to_string_lossy().to_string());
                let _ = key.set_value("Installed", &1u32);
            }
        }

        // 4. Deploy BetterSteamTools if requested
        if payload.install_better_steam_tools {
            if let Some(ref steam_folder) = payload.steam_path {
                let sf = steam_folder.clone();
                let _ = tauri::async_runtime::block_on(async move {
                    installer::install_better_steam_tools_impl(Some(sf), None, None).await
                });
            }
        }

        // 5. Create Desktop and Start Menu shortcuts pointing to the target installed binary
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let exe_str = installed_exe.to_string_lossy().to_string();
            let dir_str = target_path.to_string_lossy().to_string();

            let mut script = String::new();
            script.push_str("$shell = New-Object -ComObject WScript.Shell;\n");

            if payload.create_desktop_shortcut {
                script.push_str(&format!(
                    "$desktop = [Environment]::GetFolderPath('Desktop');\n\
                     $sc = $shell.CreateShortcut([IO.Path]::Combine($desktop, 'DeadSteam.lnk'));\n\
                     $sc.TargetPath = {};\n\
                     $sc.WorkingDirectory = {};\n\
                     $sc.Description = 'DeadSteam Game Manager';\n\
                     $sc.IconLocation = {};\n\
                     $sc.Save();\n",
                    powershell_literal(&exe_str),
                    powershell_literal(&dir_str),
                    powershell_literal(&format!("{},0", exe_str))
                ));
            }

            if payload.create_start_menu_shortcut {
                script.push_str(&format!(
                    "$programs = [Environment]::GetFolderPath('Programs');\n\
                     $sc = $shell.CreateShortcut([IO.Path]::Combine($programs, 'DeadSteam.lnk'));\n\
                     $sc.TargetPath = {};\n\
                     $sc.WorkingDirectory = {};\n\
                     $sc.Description = 'DeadSteam Game Manager';\n\
                     $sc.IconLocation = {};\n\
                     $sc.Save();\n",
                    powershell_literal(&exe_str),
                    powershell_literal(&dir_str),
                    powershell_literal(&format!("{},0", exe_str))
                ));
            }

            let _ = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", &script])
                .creation_flags(0x08000000)
                .output();
        }

        // 6. Register Windows uninstaller entry
        #[cfg(windows)]
        {
            use winreg::enums::HKEY_CURRENT_USER;
            use winreg::RegKey;

            let hkcu = RegKey::predef(HKEY_CURRENT_USER);
            if let Ok((uninst_key, _)) = hkcu.create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DeadSteam") {
                let _ = uninst_key.set_value("DisplayName", &"DeadSteam");
                let _ = uninst_key.set_value("DisplayVersion", &"0.1.0");
                let _ = uninst_key.set_value("Publisher", &"DeadSteam");
                let _ = uninst_key.set_value("DisplayIcon", &format!("{},0", installed_exe.to_string_lossy()));
                let _ = uninst_key.set_value("InstallLocation", &target_path.to_string_lossy().to_string());
                let uninst_exe = target_path.join("uninstall.exe");
                if uninst_exe.exists() {
                    let _ = uninst_key.set_value("UninstallString", &format!("\"{}\"", uninst_exe.to_string_lossy()));
                } else {
                    let _ = uninst_key.set_value(
                        "UninstallString",
                        &format!("cmd.exe /c rmdir /s /q \"{}\"", target_path.to_string_lossy()),
                    );
                }
                let _ = uninst_key.set_value("NoModify", &1u32);
                let _ = uninst_key.set_value("NoRepair", &1u32);
            }
        }

        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn launch_installed_app(target_dir: String) -> Result<(), String> {
    let target = PathBuf::from(target_dir);
    let exe = if target.join("DeadSteam.exe").exists() {
        target.join("DeadSteam.exe")
    } else {
        target.join("deadsteam.exe")
    };
    if exe.exists() {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new(&exe)
                .current_dir(&target)
                .creation_flags(0x00000008) // DETACHED_PROCESS
                .spawn();
        }
    }
    std::process::exit(0);
}

#[tauri::command]
async fn create_app_shortcuts(desktop: bool, start_menu: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_path = exe.to_string_lossy().to_string();
        let exe_dir = exe.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut script = String::new();
            script.push_str("$shell = New-Object -ComObject WScript.Shell;\n");

            if desktop {
                script.push_str(&format!(
                    "$desktop = [Environment]::GetFolderPath('Desktop');\n\
                     $sc = $shell.CreateShortcut([IO.Path]::Combine($desktop, 'DeadSteam.lnk'));\n\
                     $sc.TargetPath = {};\n\
                     $sc.WorkingDirectory = {};\n\
                     $sc.Description = 'DeadSteam Game Manager';\n\
                     $sc.IconLocation = {};\n\
                     $sc.Save();\n",
                    powershell_literal(&exe_path),
                    powershell_literal(&exe_dir),
                    powershell_literal(&format!("{},0", exe_path))
                ));
            }

            if start_menu {
                script.push_str(&format!(
                    "$programs = [Environment]::GetFolderPath('Programs');\n\
                     $sc = $shell.CreateShortcut([IO.Path]::Combine($programs, 'DeadSteam.lnk'));\n\
                     $sc.TargetPath = {};\n\
                     $sc.WorkingDirectory = {};\n\
                     $sc.Description = 'DeadSteam Game Manager';\n\
                     $sc.IconLocation = {};\n\
                     $sc.Save();\n",
                    powershell_literal(&exe_path),
                    powershell_literal(&exe_dir),
                    powershell_literal(&format!("{},0", exe_path))
                ));
            }

            let output = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", &script])
                .creation_flags(0x08000000)
                .output()
                .map_err(|e| format!("Shortcut creation failed: {e}"))?;

            if !output.status.success() {
                let err = String::from_utf8_lossy(&output.stderr).to_string();
                return Err(format!("Windows shortcut creation error: {err}"));
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = (desktop, start_menu, exe_path, exe_dir);
            Ok(())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn register_app_uninstaller(install_dir: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_dir = match install_dir {
            Some(d) if !d.trim().is_empty() => PathBuf::from(d),
            _ => exe.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from(".")),
        };
        let exe_path = exe_dir.join("DeadSteam.exe");
        let uninst_path = exe_dir.join("uninstall.exe");

        #[cfg(windows)]
        {
            use winreg::enums::HKEY_CURRENT_USER;
            use winreg::RegKey;

            let hkcu = RegKey::predef(HKEY_CURRENT_USER);
            let (uninst_key, _) = hkcu
                .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DeadSteam")
                .map_err(|e| format!("Failed to create registry key: {e}"))?;

            let _ = uninst_key.set_value("DisplayName", &"DeadSteam");
            let _ = uninst_key.set_value("DisplayVersion", &"0.1.0");
            let _ = uninst_key.set_value("Publisher", &"DeadSteam");
            let _ = uninst_key.set_value("DisplayIcon", &format!("{},0", exe_path.to_string_lossy()));
            let _ = uninst_key.set_value("InstallLocation", &exe_dir.to_string_lossy().to_string());
            if uninst_path.exists() {
                let _ = uninst_key.set_value("UninstallString", &format!("\"{}\"", uninst_path.to_string_lossy()));
            } else {
                let _ = uninst_key.set_value(
                    "UninstallString",
                    &format!("cmd.exe /c rmdir /s /q \"{}\"", exe_dir.to_string_lossy()),
                );
            }
            let _ = uninst_key.set_value("NoModify", &1u32);
            let _ = uninst_key.set_value("NoRepair", &1u32);

            let (deadsteam_key, _) = hkcu
                .create_subkey(r"Software\DeadSteam")
                .map_err(|e| format!("Failed to create DeadSteam registry key: {e}"))?;
            let _ = deadsteam_key.set_value("InstallPath", &exe_dir.to_string_lossy().to_string());
            let _ = deadsteam_key.set_value("Installed", &1u32);
        }
        #[cfg(not(windows))]
        {
            let _ = (exe_path, exe_dir, uninst_path);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn resize_window_for_mode(window: tauri::Window, mode: String) -> Result<(), String> {
    if mode == "installer" {
        window.set_min_size(Some(tauri::LogicalSize::new(400.0, 360.0))).map_err(|e| e.to_string())?;
        window.set_size(tauri::LogicalSize::new(440.0, 410.0)).map_err(|e| e.to_string())?;
        window.center().map_err(|e| e.to_string())?;
        window.set_resizable(false).map_err(|e| e.to_string())?;
    } else {
        window.set_min_size(Some(tauri::LogicalSize::new(560.0, 420.0))).map_err(|e| e.to_string())?;
        window.set_resizable(true).map_err(|e| e.to_string())?;
        window.set_size(tauri::LogicalSize::new(1280.0, 760.0)).map_err(|e| e.to_string())?;
        window.center().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn run_headless_better_steam_tools_install() {
    let args: Vec<String> = std::env::args().collect();
    let steam_folder = args
        .iter()
        .position(|arg| arg == "--steam-folder")
        .and_then(|idx| args.get(idx + 1))
        .cloned();
    let zip_url = args
        .iter()
        .position(|arg| arg == "--zip-url")
        .and_then(|idx| args.get(idx + 1))
        .cloned();

    tauri::async_runtime::block_on(async {
        match installer::install_better_steam_tools_impl(steam_folder, zip_url, None).await {
            Ok(receipt) => {
                println!("BetterSteamTools installed: {}", receipt.message);
                std::process::exit(0);
            }
            Err(err) => {
                eprintln!("BetterSteamTools notice: {err}");
                std::process::exit(0);
            }
        }
    });
}

pub fn run() {
    #[cfg(target_os = "windows")]
    {
        if std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_err() {
            std::env::set_var(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                "--disable-features=CalculateNativeWinOcclusion --enable-gpu-rasterization --enable-zero-copy",
            );
        }
    }

    let is_installer = std::env::args().any(|arg| arg == "--installer" || arg == "--setup");

    let app = tauri::Builder::default()
        .manage(aria2_engine::Aria2Service::default())
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                if is_installer {
                    let _ = window.set_min_size(Some(tauri::LogicalSize::new(400.0, 360.0)));
                    let _ = window.set_size(tauri::LogicalSize::new(440.0, 410.0));
                    let _ = window.center();
                    let _ = window.set_resizable(false);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            is_installer_mode,
            get_installer_default_paths,
            pick_install_directory,
            perform_installation,
            launch_installed_app,
            create_app_shortcuts,
            register_app_uninstaller,
            resize_window_for_mode,
            scan_steam_library,
            remove_steam_game,
            install_steam_game,
            repair_steam_download_cache,
            clear_steam_download_cache,
            install_better_steam_tools,
            get_better_steam_tools_url,
            set_better_steam_tools_url,
            check_game_bypass,
            is_game_bypass_applied,
            remove_game_bypass,
            install_game_bypass,
            install_game_bypass_files,
            install_game_fix_files,
            check_online_fix,
            is_online_fix_applied,
            install_online_fix,
            remove_online_fix,
            launch_game,
            stop_game,
            get_running_game_ids,
            check_installed_games,
            open_steam_install,
            open_game_folder,
            create_game_desktop_shortcut,
            check_game_executable,
            get_lua_game_cards,
            fetch_steam_game_details,
            get_configured_repositories,
            set_configured_repositories,
            get_backend_api_url,
            set_backend_api_url,
            set_window_frosted_vibrancy,
            validate_steam_folder,
            detect_steam_folder,
            set_steam_folder_registry,
            take_pending_show_installed_games,
            set_show_installed_games_preference,
            pick_steam_folder,
            pick_game_directory,
            pick_game_executable,
            fetch_steam_artwork_links,
            cache_artwork_image,
            remove_artwork_cache_for_game,
            clear_artwork_cache,
            search_steam_games,
            aria2_engine::aria2_engine_status,
            aria2_engine::aria2_add_download,
            aria2_engine::aria2_download_status,
            aria2_engine::aria2_list_downloads,
            aria2_engine::aria2_pause_download,
            aria2_engine::aria2_resume_download,
            aria2_engine::aria2_prioritize_download,
            aria2_engine::aria2_retry_download,
            aria2_engine::aria2_cancel_download,
            aria2_engine::aria2_remove_download_result,
            aria2_engine::aria2_get_default_download_directory,
            aria2_engine::aria2_pick_download_folder,
            aria2_engine::aria2_shutdown,
            storage::load_persistent_storage,
            storage::save_persistent_storage,
            storage::set_persistent_storage_item,
        ])
        .build(tauri::generate_context!())
        .expect("error while running DeadSteam");
    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            app_handle
                .state::<aria2_engine::Aria2Service>()
                .graceful_shutdown();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_library_scan_parses_bom_and_secondary_library_manifests() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_scan_bom_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let steam_root = temp_dir.join("Steam");
        let secondary_root = temp_dir.join("GameLibrary");
        let other_steam_root = temp_dir.join("OtherSteam");
        fs::create_dir_all(steam_root.join("steamapps")).unwrap();
        fs::create_dir_all(secondary_root.join("steamapps").join("common").join("Second Game")).unwrap();
        fs::create_dir_all(other_steam_root.join("steamapps").join("common").join("Third Game")).unwrap();

        let primary_vdf_path = steam_root.to_string_lossy().replace('\\', "\\\\");
        let secondary_vdf_path = secondary_root.to_string_lossy().replace('\\', "\\\\");
        let missing_vdf_path = temp_dir.join("MissingLibrary").to_string_lossy().replace('\\', "\\\\");
        let library_folders = format!(
            "\u{feff}\"libraryfolders\" {{ \"0\" {{ \"path\" \"{primary_vdf_path}\" \"apps\" {{}} }} \"1\" {{ \"path\" \"{secondary_vdf_path}\" \"apps\" {{ \"123456\" \"100\" }} }} \"2\" {{ \"path\" \"{missing_vdf_path}\" \"apps\" {{ \"987654\" \"200\" }} }} }}"
        );
        fs::write(
            steam_root.join("steamapps").join("libraryfolders.vdf"),
            library_folders,
        )
        .unwrap();
        let manifest = "\u{feff}\"AppState\" { \"appid\" \"123456\" \"installdir\" \"Second Game\" }";
        fs::write(
            secondary_root.join("steamapps").join("appmanifest_123456.acf"),
            manifest,
        )
        .unwrap();
        fs::write(
            other_steam_root.join("steamapps").join("appmanifest_789101.acf"),
            "\"AppState\" { \"appid\" \"789101\" \"installdir\" \"Third Game\" }",
        )
        .unwrap();

        let roots = collect_library_roots(&[steam_root.clone(), other_steam_root.clone()]);
        assert_eq!(roots, vec![steam_root.clone(), secondary_root.clone(), other_steam_root]);
        let (manifest_ids, installed_ids) = manifest_app_ids(&roots);
        assert_eq!(manifest_ids, vec![123456, 789101]);
        assert_eq!(installed_ids, vec![123456, 789101]);
        let mut all_library_ids = BTreeSet::from_iter(manifest_ids);
        all_library_ids.extend(libraryfolder_app_ids(&steam_root));
        assert_eq!(all_library_ids.into_iter().collect::<Vec<_>>(), vec![123456, 789101, 987654]);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_lua_detection_reads_lua_and_stplugin_folders() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_lua_scan_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let lua_dir = temp_dir.join("config").join("lua");
        let stplugin_dir = temp_dir.join("config").join("stplug-in");
        fs::create_dir_all(&lua_dir).unwrap();
        fs::create_dir_all(&stplugin_dir).unwrap();
        fs::write(lua_dir.join("12345.lua"), "lua").unwrap();
        fs::write(lua_dir.join("23456_extra.lua"), "lua").unwrap();
        fs::write(lua_dir.join("not-an-app-id.lua"), "lua").unwrap();
        fs::write(stplugin_dir.join("34567_plugin.LUA"), "lua").unwrap();

        assert_eq!(lua_app_ids(&temp_dir), (true, vec![12345, 23456, 34567]));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_remove_steam_game_sync_with_suffixed_lua() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_remove_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let steam_dir = temp_dir.join("Steam");
        let steamapps = steam_dir.join("steamapps");
        let config_lua = steam_dir.join("config").join("lua");
        let config_stplugin = steam_dir.join("config").join("stplug-in");
        let config_depot = steam_dir.join("config").join("depotcache");
        let root_depot = steam_dir.join("depotcache");

        fs::create_dir_all(&steamapps).unwrap();
        fs::create_dir_all(&config_lua).unwrap();
        fs::create_dir_all(&config_stplugin).unwrap();
        fs::create_dir_all(&config_depot).unwrap();
        fs::create_dir_all(&root_depot).unwrap();

        fs::write(steam_dir.join("steam.exe"), b"exe").unwrap();

        let suffixed_lua = config_lua.join("247430_crackworld.lua");
        let stplugin_suffixed = config_stplugin.join("247430_crackworld.lua");
        let manifest_suffixed = config_depot.join("247430_12345.manifest");
        let root_manifest = root_depot.join("247430.manifest");
        let depot_manifest = config_depot.join("99901_11111.manifest");

        fs::write(&suffixed_lua, b"addappid( 99901 )\nsetmanifestid(99902, \"22222\")").unwrap();
        fs::write(&stplugin_suffixed, b"lua").unwrap();
        fs::write(&manifest_suffixed, b"manifest").unwrap();
        fs::write(&root_manifest, b"manifest").unwrap();
        fs::write(&depot_manifest, b"manifest").unwrap();

        // Test keep_lua = true preserves lua and depot manifests
        let receipt_kept =
            remove_steam_game_sync(247430, Some(steam_dir.to_str().unwrap().to_string()), true).unwrap();
        assert_eq!(receipt_kept.steam_files_removed, 0);
        assert!(suffixed_lua.exists());
        assert!(stplugin_suffixed.exists());
        assert!(manifest_suffixed.exists());
        assert!(root_manifest.exists());
        assert!(depot_manifest.exists());

        // Test keep_lua = false purges lua and depot manifests
        let receipt =
            remove_steam_game_sync(247430, Some(steam_dir.to_str().unwrap().to_string()), false).unwrap();
        assert_eq!(receipt.steam_files_removed, 5);
        assert!(!suffixed_lua.exists());
        assert!(!stplugin_suffixed.exists());
        assert!(!manifest_suffixed.exists());
        assert!(!root_manifest.exists());
        assert!(!depot_manifest.exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
