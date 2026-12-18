use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

mod backup_sync;
mod discord_rpc;
mod drive_sync;
mod game_bypasses;
mod game_runtime;
mod gta6_runner;
mod installer;
mod lobbies;
mod aria2_engine;
mod single_instance;
mod storage;
mod updater;

static STEAM_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static ARTWORK_CACHE_WRITE_LOCK: Mutex<()> = Mutex::new(());
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);
static ALLOW_APP_EXIT: AtomicBool = AtomicBool::new(false);
const ARTWORK_CACHE_TTL_SECS: u64 = 24 * 60 * 60;

fn show_and_focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

static SHUTDOWN_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) struct SingleInstanceState(
    std::sync::Mutex<Option<single_instance::SingleInstanceGuard>>,
);

impl SingleInstanceState {
    pub(crate) fn release(&self) -> Option<single_instance::SingleInstanceGuard> {
        self.0.lock().ok().and_then(|mut g| g.take())
    }
}

pub(crate) fn shutdown_auxiliary_services(app_handle: &AppHandle) {
    app_handle
        .state::<discord_rpc::DiscordRpcService>()
        .clear();
    app_handle
        .state::<aria2_engine::Aria2Service>()
        .graceful_shutdown();
    if let Some(state) = app_handle.try_state::<SingleInstanceState>() {
        drop(state.release());
    }
    for (win_label, window) in app_handle.webview_windows() {
        if win_label != "main" {
            let _ = window.close();
        }
    }
}

pub(crate) fn shutdown_app_services(app_handle: &AppHandle) {
    if SHUTDOWN_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    shutdown_auxiliary_services(app_handle);
    if tokio::runtime::Handle::try_current().is_err() {
        app_handle
            .state::<lobbies::LobbyService>()
            .shutdown_blocking();
    }
}

pub(crate) fn trigger_clean_exit_from_async(app_handle: &AppHandle) {
    ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
    for (_, window) in app_handle.webview_windows() {
        let _ = window.destroy();
    }
    if !SHUTDOWN_STARTED.swap(true, Ordering::SeqCst) {
        shutdown_auxiliary_services(app_handle);
    }
    app_handle.exit(0);
}

#[cfg(windows)]
fn parse_relaunch_wait_pid_from_args<I>(args: I) -> Option<u32>
where
    I: IntoIterator<Item = String>,
{
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        if let Some(rest) = arg.strip_prefix("--relaunch-wait-pid=") {
            if let Ok(pid) = rest.trim().parse::<u32>() {
                return (pid > 0).then_some(pid);
            }
        } else if arg == "--relaunch-wait-pid" {
            if let Some(next) = iter.next() {
                if let Ok(pid) = next.trim().parse::<u32>() {
                    return (pid > 0).then_some(pid);
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn wait_for_parent_relaunch_exit(pid: u32, timeout_ms: u32) {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };

    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !handle.is_null() {
            let waited = WaitForSingleObject(handle, timeout_ms);
            CloseHandle(handle);
            if waited == WAIT_OBJECT_0 {
                // Allow out-of-process WebView2 helpers a moment to flush and release locks.
                std::thread::sleep(std::time::Duration::from_millis(600));
            }
        }
    }
}

fn log_fatal_startup_error(message: &str) {
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let dir = std::path::PathBuf::from(local_app_data).join("DeadStream");
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("startup.log"), message);
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let title: Vec<u16> = "DeadStream Startup Error\0".encode_utf16().collect();
        let body: Vec<u16> = std::ffi::OsStr::new(message)
            .encode_wide()
            .chain(Some(0))
            .collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                body.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
}

#[tauri::command]
fn set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
fn quit_deadstream(app: AppHandle) {
    ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
    shutdown_app_services(&app);
    app.exit(0);
}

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
    manifest_game_names: BTreeMap<u32, String>,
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
    header_url: Option<String>,
    cover_url: Option<String>,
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
            (&HKCU, r"Software\DeadStream", "SteamPath"),
            (&HKLM, r"Software\DeadStream", "SteamPath"),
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

pub(crate) const SPACEWAR_APP_ID: u32 = 480;
pub(crate) const STEAMWORKS_REDIST_APP_ID: u32 = 228980;

pub(crate) fn is_ignored_steam_app_id(app_id: u32) -> bool {
    app_id == 0 || app_id == SPACEWAR_APP_ID || app_id == STEAMWORKS_REDIST_APP_ID
}

pub(crate) fn lua_app_ids(steam_root: &Path) -> (bool, Vec<u32>, BTreeMap<u32, String>) {
    let config = steam_root.join("config");
    let folders = [config.join("lua"), config.join("stplug-in")];
    let mut folder_found = false;
    let mut app_ids = BTreeSet::new();
    let mut titles = BTreeMap::new();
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
                .filter(|app_id| !is_ignored_steam_app_id(*app_id))
            else {
                continue;
            };
            app_ids.insert(app_id);

            if let Ok(content) = fs::read_to_string(&path) {
                if let Some(title) = installer::extract_game_title_from_lua(&content) {
                    titles.entry(app_id).or_insert(title);
                }
            }
        }
    }
    (folder_found, app_ids.into_iter().collect(), titles)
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

pub(crate) fn collect_library_roots(steam_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for steam_root in steam_roots {
        for library_root in library_roots(steam_root) {
            push_steam_root(&mut roots, library_root);
        }
    }
    roots
}

pub(crate) fn manifest_app_ids(roots: &[PathBuf]) -> (Vec<u32>, Vec<u32>, BTreeMap<u32, String>) {
    let mut app_ids = BTreeSet::new();
    let mut installed_app_ids = BTreeSet::new();
    let mut manifest_names = BTreeMap::new();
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
                .filter(|app_id| !is_ignored_steam_app_id(*app_id))
            else {
                continue;
            };
            app_ids.insert(app_id);
            let Some(contents) = read_text(&entry.path()) else {
                continue;
            };
            let parsed = parse_vdf(&contents);
            let app_state = child_object(&parsed, "AppState").unwrap_or(&parsed);
            if let Some(name) = scalar(app_state, "name") {
                let trimmed = name.trim();
                if !trimmed.is_empty() {
                    manifest_names.insert(app_id, trimmed.to_string());
                }
            }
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
    (app_ids.into_iter().collect(), installed_app_ids.into_iter().collect(), manifest_names)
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
            app_ids.extend(
                apps.iter()
                    .filter_map(|(app_id, _)| app_id.parse::<u32>().ok())
                    .filter(|app_id| !is_ignored_steam_app_id(*app_id)),
            );
        }
    }
    app_ids.into_iter().collect()
}

fn active_steam_account_summary(steam_root: &Path) -> Option<(u32, Option<String>)> {
    let login_users = steam_root.join("config").join("loginusers.vdf");
    let contents = read_text(&login_users)?;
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
    accounts
        .pop()
        .map(|(_, _, account_id, persona)| (account_id, persona))
}

pub(crate) fn active_steam_account_id(steam_root: &Path) -> Option<u32> {
    active_steam_account_summary(steam_root).map(|(account_id, _)| account_id)
}

fn account_details(steam_root: &Path) -> (Option<String>, Option<PathBuf>) {
    let Some((account_id, persona)) = active_steam_account_summary(steam_root) else {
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
            if is_ignored_steam_app_id(app_id) {
                return None;
            }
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
    stats.sort_by(|left, right| {
        right
            .last_played_at
            .cmp(&left.last_played_at)
            .then_with(|| right.playtime_minutes.cmp(&left.playtime_minutes))
            .then_with(|| left.app_id.cmp(&right.app_id))
    });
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
            manifest_game_names: BTreeMap::new(),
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
    let mut lua_titles = BTreeMap::new();
    for root in &steam_roots {
        let (folder_found, ids, titles) = lua_app_ids(root);
        lua_folder_found |= folder_found;
        lua_ids.extend(ids);
        library_ids.extend(libraryfolder_app_ids(root));
        for (id, title) in titles {
            lua_titles.entry(id).or_insert(title);
        }
    }
    let roots = collect_library_roots(&steam_roots);
    // Automatically synchronize depotcache manifests: mirror any manifests in config/depotcache
    // to root depotcache (and secondary library folders) so Steam accurately calculates game sizes!
    let _ = installer::auto_sync_depotcache_manifests(&steam_root, &roots);
    let (manifest_app_ids, installed_app_ids, mut manifest_game_names) = manifest_app_ids(&roots);
    library_ids.extend(manifest_app_ids);
    library_ids.extend(lua_ids.iter().copied());

    for (id, title) in lua_titles {
        manifest_game_names.entry(id).or_insert(title);
    }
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
        manifest_game_names,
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
    let custom_exe_rel = game_bypasses::get_custom_game_exe_path(app_id).await;
    tauri::async_runtime::spawn_blocking(move || {
        game_runtime::launch_game_sync(
            app_id,
            steam_folder,
            game_name,
            launch_options,
            custom_path,
            custom_exe_rel,
        )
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
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Only HTTP/HTTPS URLs are allowed.".to_owned());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(0x08000000)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not open the URL: {error}"))
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not open the URL: {error}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not open the URL: {error}"))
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
    let custom_exe_rel = game_bypasses::get_custom_game_exe_path(app_id).await;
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
            None => game_runtime::find_game_executable_with_override(
                &game_directory,
                (!game_name.is_empty()).then_some(game_name),
                custom_exe_rel.as_deref(),
            )?
            .0,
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

fn steam_http_client() -> &'static reqwest::Client {
    STEAM_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("DeadStream/0.1")
            .build()
            .expect("valid Steam HTTP client configuration")
    })
}

pub(crate) fn resolve_store_browse_asset_url(
    format_str: &str,
    filename: Option<&str>,
) -> Option<String> {
    let fmt = format_str.trim();
    let file = filename.map(str::trim).filter(|value| !value.is_empty())?;
    if fmt.is_empty() {
        return None;
    }
    let resolved = if fmt.contains("${FILENAME}") {
        fmt.replace("${FILENAME}", file)
    } else {
        format!("{}/{}", fmt.trim_end_matches('/'), file)
    };
    if resolved.starts_with("https://") {
        Some(resolved)
    } else {
        Some(format!(
            "https://shared.akamai.steamstatic.com/store_item_assets/{}",
            resolved.trim_start_matches('/')
        ))
    }
}

async fn fetch_store_browse_artwork_map(
    app_ids: &[u32],
) -> std::collections::HashMap<u32, (Option<String>, Option<String>, Option<String>)> {
    use std::collections::HashMap;

    let unique_ids: Vec<u32> = app_ids
        .iter()
        .copied()
        .filter(|id| *id > 0)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();

    let mut out = HashMap::new();
    if unique_ids.is_empty() {
        return out;
    }

    let client = steam_http_client();
    for chunk in unique_ids.chunks(50) {
        let ids_json: Vec<serde_json::Value> =
            chunk.iter().map(|id| serde_json::json!({ "appid": id })).collect();
        let input_json = serde_json::json!({
            "ids": ids_json,
            "context": {
                "language": "english",
                "country_code": "US",
            },
            "data_request": {
                "include_assets": true,
            }
        })
        .to_string();

        let Ok(resp) = client
            .get("https://api.steampowered.com/IStoreBrowseService/GetItems/v1")
            .query(&[("input_json", input_json)])
            .send()
            .await
        else {
            continue;
        };
        let Ok(resp) = resp.error_for_status() else {
            continue;
        };
        let Ok(payload) = resp.json::<serde_json::Value>().await else {
            continue;
        };

        for item in payload["response"]["store_items"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let Some(id) = item["appid"]
                .as_u64()
                .or_else(|| item["id"].as_u64())
                .and_then(|v| u32::try_from(v).ok())
            else {
                continue;
            };
            if id == 0 {
                continue;
            }
            let name = item["name"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let assets = &item["assets"];
            let fmt = assets["asset_url_format"].as_str().unwrap_or("");
            let header_url = resolve_store_browse_asset_url(fmt, assets["header"].as_str())
                .or_else(|| resolve_store_browse_asset_url(fmt, assets["header_2x"].as_str()));
            let cover_url = resolve_store_browse_asset_url(
                fmt,
                assets["library_capsule"].as_str(),
            )
            .or_else(|| {
                resolve_store_browse_asset_url(fmt, assets["library_capsule_2x"].as_str())
            });
            out.insert(id, (name, header_url, cover_url));
        }
    }

    out
}

fn build_artwork_links_entry(
    app_id: u32,
    name: Option<String>,
    header_url: Option<String>,
    cover_url: Option<String>,
    steam_root: Option<&Path>,
) -> SteamArtworkLinks {
    let (local_cover_path, local_header_path) = match steam_root {
        Some(root) => (
            installer::find_local_cover_art(root, app_id).map(|p| p.to_string_lossy().into_owned()),
            installer::find_local_header_art(root, app_id)
                .map(|p| p.to_string_lossy().into_owned()),
        ),
        None => (None, None),
    };

    SteamArtworkLinks {
        app_id,
        name,
        header_url,
        cover_url,
        local_cover_path,
        local_header_path,
    }
}

#[tauri::command]
async fn fetch_steam_artwork_links_batch(
    app_ids: Vec<u32>,
    steam_folder: Option<String>,
) -> Result<Vec<SteamArtworkLinks>, String> {
    let unique_ids: Vec<u32> = app_ids
        .into_iter()
        .filter(|id| *id > 0)
        .take(200)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();

    if unique_ids.is_empty() {
        return Ok(Vec::new());
    }

    let detected_root = discover_steam_root();
    let requested_root = steam_folder
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from);
    let steam_root = requested_root.or(detected_root);

    let browse_map = fetch_store_browse_artwork_map(&unique_ids).await;
    Ok(unique_ids
        .into_iter()
        .map(|app_id| {
            let (name, header_url, cover_url) =
                browse_map.get(&app_id).cloned().unwrap_or((None, None, None));
            build_artwork_links_entry(app_id, name, header_url, cover_url, steam_root.as_deref())
        })
        .collect())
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

    if let Some((name, header_url, cover_url)) = fetch_store_browse_artwork_map(&[app_id])
        .await
        .remove(&app_id)
        .filter(|(_, header, cover)| header.is_some() || cover.is_some())
    {
        return Ok(build_artwork_links_entry(
            app_id,
            name,
            header_url,
            cover_url,
            steam_root.as_deref(),
        ));
    }

    let client = steam_http_client();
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
    let mut name = entry["data"]["name"].as_str().map(str::to_owned);
    if name.is_none() {
        if let Ok(search_resp) = client
            .get("https://store.steampowered.com/api/storesearch/")
            .query(&[
                ("term", app_id.to_string()),
                ("l", "english".to_owned()),
                ("cc", "us".to_owned()),
            ])
            .send()
            .await
        {
            if let Ok(search_json) = search_resp.json::<serde_json::Value>().await {
                if let Some(first_match) = search_json["items"].as_array().and_then(|items| {
                    items.iter().find(|item| item["id"].as_u64() == Some(app_id as u64))
                }) {
                    name = first_match["name"].as_str().map(str::to_owned);
                }
            }
        }
    }
    let header_url = entry["data"]["header_image"]
        .as_str()
        .filter(|url| {
            url.starts_with("https://")
                && url.contains(".steamstatic.com/store_item_assets/steam/apps/")
        })
        .map(str::to_owned);
    let cover_url = header_url.as_deref().and_then(steam_library_cover_url);

    Ok(build_artwork_links_entry(
        app_id,
        name,
        header_url,
        cover_url,
        steam_root.as_deref(),
    ))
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

    if let Some(file_path) = local_file {
        let source_url_clone = source_url.clone();
        let cache_dir_clone = cache_dir.clone();
        let kind_clone = kind.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            let meta = fs::symlink_metadata(&file_path)
                .map_err(|e| format!("Artwork file could not be accessed: {e}"))?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("Local artwork path must be a regular image file.".to_owned());
            }
            if meta.len() == 0 || meta.len() > 20 * 1024 * 1024 {
                return Err("Artwork image is larger than the cache limit.".to_owned());
            }
            let ext = file_path
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .filter(|s| matches!(s.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif" | "avif" | "bmp" | "ico"))
                .ok_or_else(|| "Only image files can be cached as artwork.".to_owned())?;
            fs::create_dir_all(&cache_dir_clone)
                .map_err(|error| format!("Could not create the artwork cache: {error}"))?;
            let source_hash = artwork_source_hash(&source_url_clone);
            let cache_stem = format!("{app_id}-{kind_clone}-{source_hash}");
            let target_path = cache_dir_clone.join(format!("{cache_stem}.{ext}"));
            let _write_guard = ARTWORK_CACHE_WRITE_LOCK
                .lock()
                .map_err(|error| format!("Artwork cache lock failed: {error}"))?;
            if !target_path.is_file() {
                fs::copy(&file_path, &target_path)
                    .map_err(|error| format!("Could not copy local artwork file: {error}"))?;
            }
            Ok(target_path.to_string_lossy().into_owned())
        })
        .await
        .map_err(|e| format!("Artwork caching task failed: {e}"))?;
    }

    let source = reqwest::Url::parse(&source_url)
        .map_err(|error| format!("Invalid artwork URL: {error}"))?;
    if !is_cacheable_artwork_source(&source) {
        return Err("This artwork URL cannot be cached by DeadStream.".to_owned());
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

    let client = steam_http_client();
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
    tauri::async_runtime::spawn_blocking(move || {
        fs::create_dir_all(&cache_dir)
            .map_err(|error| format!("Could not create the artwork cache: {error}"))?;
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
    })
    .await
    .map_err(|e| format!("Artwork cache write task failed: {e}"))?
}

#[tauri::command]
async fn remove_artwork_cache_for_game(app: AppHandle, app_id: u32) -> Result<usize, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }
    let cache_dir = artwork_cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _write_guard = ARTWORK_CACHE_WRITE_LOCK
            .lock()
            .map_err(|error| format!("Artwork cache lock failed: {error}"))?;
        remove_cached_artwork_files(&cache_dir, app_id)
    })
    .await
    .map_err(|e| format!("Artwork removal task failed: {e}"))?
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

    let client = steam_http_client();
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
    let mut results: Vec<SteamSearchGame> = payload["items"]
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
                header_url: None,
                cover_url: None,
            })
        })
        .take(40)
        .collect();

    if !results.is_empty() {
        let app_ids: Vec<u32> = results.iter().map(|g| g.app_id).collect();
        let browse_map = fetch_store_browse_artwork_map(&app_ids).await;
        for game in &mut results {
            if let Some((_, header_url, cover_url)) = browse_map.get(&game.app_id) {
                game.header_url = header_url.clone();
                game.cover_url = cover_url.clone();
            }
        }
    }

    Ok(results)
}

#[tauri::command]
async fn resolve_steam_app_titles(
    app_ids: Vec<u32>,
) -> Result<std::collections::HashMap<u32, String>, String> {
    use std::collections::HashMap;

    let unique_ids: Vec<u32> = app_ids
        .into_iter()
        .filter(|id| *id > 0)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();

    if unique_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let client = steam_http_client();

    let mut results = HashMap::new();

    // Query in concurrent chunks of 16 to prevent socket saturation while maximizing throughput
    for chunk in unique_ids.chunks(16) {
        let mut handles = Vec::new();
        for &app_id in chunk {
            let client = client.clone();
            handles.push(tauri::async_runtime::spawn(async move {
                // 1. Try store.steampowered.com/api/appdetails
                let url = format!("https://store.steampowered.com/api/appdetails?appids={app_id}&filters=basic&l=english&cc=us");
                if let Ok(resp) = client.get(&url).send().await {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        let entry = &json[app_id.to_string()];
                        if entry["success"].as_bool() == Some(true) {
                            if let Some(name) = entry["data"]["name"].as_str() {
                                let trimmed = name.trim();
                                if !trimmed.is_empty() {
                                    return Some((app_id, trimmed.to_string()));
                                }
                            }
                        }
                    }
                }

                // 2. Fallback to storesearch if appdetails was age-gated or restricted
                let search_url = format!("https://store.steampowered.com/api/storesearch/?term={app_id}&l=english&cc=us");
                if let Ok(resp) = client.get(&search_url).send().await {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(items) = json["items"].as_array() {
                            for item in items {
                                if item["id"].as_u64() == Some(app_id as u64) {
                                    if let Some(name) = item["name"].as_str() {
                                        let trimmed = name.trim();
                                        if !trimmed.is_empty() {
                                            return Some((app_id, trimmed.to_string()));
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                None
            }));
        }

        for handle in handles {
            if let Ok(Some((app_id, name))) = handle.await {
                results.insert(app_id, name);
            }
        }
    }

    Ok(results)
}

pub(crate) fn clean_path_str(path: &Path) -> String {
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
    aria2_engine::force_remove_file(path)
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
                    let is_supported_ext = lower.ends_with(".lua")
                        || lower.ends_with(".lua.disabled")
                        || lower.ends_with(".key")
                        || lower.ends_with(".vdf");
                    let is_app_file = lower == exact_lua
                        || lower == format!("{app_id}.lua.disabled")
                        || lower == format!("{app_id}.key")
                        || lower == format!("{app_id}.vdf")
                        || (lower.starts_with(&prefix_lua) && is_supported_ext)
                        || ((lower.ends_with(".lua") || lower.ends_with(".lua.disabled"))
                            && installer::detect_app_id_from_lua(&path) == Some(app_id));

                    if is_app_file {
                        // Inspect file to collect any referenced depot IDs
                        if let Ok(content) = fs::read_to_string(&path) {
                            for raw_line in content.lines() {
                                let code_line = raw_line.split("--").next().unwrap_or("");
                                for stmt in code_line.split(';') {
                                    let stmt_lower = stmt.trim().to_ascii_lowercase();
                                    if stmt_lower.starts_with("addappid")
                                        || stmt_lower.starts_with("setmanifestid")
                                    {
                                        if let Some(open) = stmt_lower.find('(') {
                                            let after_paren = &stmt_lower[open + 1..];
                                            if let Some(depot_str) =
                                                after_paren.split(&[',', ')'][..]).next()
                                            {
                                                let cleaned = depot_str
                                                    .trim()
                                                    .trim_matches(|c| c == '"' || c == '\'');
                                                if let Ok(depot_id) = cleaned.parse::<u32>() {
                                                    if depot_id > 0 {
                                                        associated_depot_ids.insert(depot_id);
                                                    }
                                                }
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
    let mut failures = Vec::new();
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
            if let Err(error) = aria2_engine::force_remove_dir_all(&downloading_path) {
                failures.push(error);
            }
        }
        let temp_path = steamapps.join("temp").join(app_id.to_string());
        if temp_path.is_dir() {
            if let Err(error) = aria2_engine::force_remove_dir_all(&temp_path) {
                failures.push(error);
            }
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
        match aria2_engine::force_remove_dir_all(&path) {
            Ok(true) => game_directories_removed += 1,
            Ok(false) => {}
            Err(error) => failures.push(error),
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

    if !keep_lua {
        installer::unmark_app_as_deadstream_installed(&steam_root, app_id);
        installer::purge_staging_cache_for_app(&steam_root, app_id);
        if steam_files_removed > 0 || app_manifests_removed > 0 {
            let _ = fs::remove_file(steam_root.join("appcache").join("appinfo.vdf"));
        }
    }

    Ok(SteamRemovalReceipt {
        steam_files_removed,
        game_directories_removed,
        app_manifests_removed,
    })
}

#[tauri::command]
async fn remove_steam_game(
    app: AppHandle,
    service: tauri::State<'_, aria2_engine::Aria2Service>,
    app_id: u32,
    steam_folder: Option<String>,
    custom_path: Option<String>,
    custom_dir: Option<String>,
    gid: Option<String>,
    download_url: Option<String>,
    keep_lua: Option<bool>,
) -> Result<SteamRemovalReceipt, String> {
    let keep_lua_files = keep_lua.unwrap_or(true);
    let custom_dir_clean = custom_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    let custom_path_clean = custom_path.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    let gid_clean = gid.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    let url_clean = download_url.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);

    if gid_clean.is_some() || custom_dir_clean.is_some() || custom_path_clean.is_some() || url_clean.is_some() {
        let purge_dir = custom_dir_clean.as_deref().or(custom_path_clean.as_deref());
        aria2_engine::purge_matching_downloads(
            &app,
            &service,
            gid_clean.as_deref(),
            purge_dir,
            url_clean.as_deref(),
            true,
        )
        .await?;
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut custom_removed = 0usize;
        if let Some(ref dir_str) = custom_dir_clean {
            let dir_path = PathBuf::from(dir_str);
            if dir_path.exists() {
                if aria2_engine::is_safe_to_remove_directory(&dir_path, &app_handle) {
                    if aria2_engine::force_remove_dir_all(&dir_path)? {
                        custom_removed += 1;
                    }
                } else {
                    return Err(format!(
                        "Refusing to remove unsafe folder path: {}",
                        dir_path.display()
                    ));
                }
            }
        }
        if let Some(ref path_str) = custom_path_clean {
            let p = PathBuf::from(path_str);
            if p.exists() {
                if p.is_dir() {
                    if aria2_engine::is_safe_to_remove_directory(&p, &app_handle) {
                        if aria2_engine::force_remove_dir_all(&p)? {
                            custom_removed += 1;
                        }
                    } else {
                        return Err(format!(
                            "Refusing to remove unsafe folder path: {}",
                            p.display()
                        ));
                    }
                } else if p.is_file() {
                    let is_symlink = fs::symlink_metadata(&p)
                        .map(|m| m.file_type().is_symlink())
                        .unwrap_or(true);
                    let safe_parent = p
                        .parent()
                        .is_some_and(|parent| aria2_engine::is_safe_to_remove_directory(parent, &app_handle));
                    if !is_symlink && safe_parent {
                        if aria2_engine::force_remove_file(&p)? {
                            custom_removed += 1;
                        }
                    } else {
                        return Err(format!(
                            "Refusing to remove unsafe file path: {}",
                            p.display()
                        ));
                    }
                }
            }
        }

        let has_custom_target = custom_dir_clean.is_some() || custom_path_clean.is_some();
        if !keep_lua_files || !has_custom_target {
            match remove_steam_game_sync(app_id, steam_folder, keep_lua_files) {
                Ok(mut receipt) => {
                    receipt.game_directories_removed += custom_removed;
                    return Ok(receipt);
                }
                Err(err) if !has_custom_target || custom_removed == 0 => return Err(err),
                Err(_) => {}
            }
        } else if let Ok(mut receipt) = remove_steam_game_sync(app_id, steam_folder, true) {
            receipt.game_directories_removed += custom_removed;
            return Ok(receipt);
        }

        Ok(SteamRemovalReceipt {
            steam_files_removed: 0,
            game_directories_removed: custom_removed,
            app_manifests_removed: 0,
        })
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
    from_custom_mapping: bool,
    custom_game_exe_path: Option<String>,
}

#[tauri::command]
async fn check_game_executable(
    app_id: u32,
    steam_folder: Option<String>,
    custom_path: Option<String>,
    game_name: Option<String>,
) -> Result<GameExecutableCheck, String> {
    let custom_exe_rel = game_bypasses::get_custom_game_exe_path(app_id).await;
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
                    from_custom_mapping: false,
                    custom_game_exe_path: custom_exe_rel,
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
                        from_custom_mapping: false,
                        custom_game_exe_path: custom_exe_rel,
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
                    from_custom_mapping: false,
                    custom_game_exe_path: custom_exe_rel,
                });
            }
        }

        match game_runtime::find_game_executable_with_override(
            &dir,
            game_name.as_deref(),
            custom_exe_rel.as_deref(),
        ) {
            Ok((exe, from_custom_mapping)) => Ok(GameExecutableCheck {
                found: true,
                executable: Some(clean_path_str(&exe)),
                directory: Some(clean_path_str(&dir)),
                error: None,
                from_custom_mapping,
                custom_game_exe_path: custom_exe_rel,
            }),
            Err(e) => Ok(GameExecutableCheck {
                found: false,
                executable: None,
                directory: Some(clean_path_str(&dir)),
                error: Some(e),
                from_custom_mapping: false,
                custom_game_exe_path: custom_exe_rel,
            }),
        }
    })
    .await
    .map_err(|e| format!("Check game executable failed: {e}"))?
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSourceInfo {
    pub is_custom_import: bool,
    pub is_deadstream_import: bool,
    pub has_lua_file: bool,
    pub has_manifest: bool,
    pub lua_file_path: Option<String>,
    pub manifest_count: usize,
    pub source_type: String,
    pub source_label: String,
}

#[tauri::command]
async fn check_game_source(
    app_id: u32,
    steam_folder: Option<String>,
) -> Result<GameSourceInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let steam_roots = installer::resolve_steam_root(steam_folder.as_deref())
            .map(|r| vec![r])
            .unwrap_or_else(|_| discover_steam_roots());

        let mut has_lua_file = false;
        let mut lua_file_path = None;
        let mut manifest_count = 0;
        let mut known_depot_ids = BTreeSet::new();
        let mut is_deadstream_import = false;

        for steam_root in &steam_roots {
            if installer::is_app_installed_by_deadstream(steam_root, app_id) {
                is_deadstream_import = true;
            }

            let candidates = [
                steam_root.join("config").join("stplug-in").join(format!("{app_id}.lua")),
                steam_root.join("config").join("stplug-in").join(format!("{app_id}_public.lua")),
                steam_root.join("config").join("lua").join(format!("{app_id}.lua")),
                steam_root.join("config").join("lua").join(format!("{app_id}_public.lua")),
            ];

            for candidate in candidates {
                if candidate.is_file() {
                    has_lua_file = true;
                    if lua_file_path.is_none() {
                        lua_file_path = Some(candidate.to_string_lossy().into_owned());
                    }
                    if let Ok(content) = fs::read_to_string(&candidate) {
                        for line in content.lines() {
                            let trimmed = line.trim();
                            if trimmed.starts_with("addappid(") || trimmed.starts_with("setManifestid(") {
                                if let Some(open) = trimmed.find('(') {
                                    let after = &trimmed[open + 1..];
                                    let end = after.find([',', ')']).unwrap_or(after.len());
                                    let id_str = after[..end].trim().trim_matches(|c| c == '"' || c == '\'');
                                    if let Ok(id) = id_str.parse::<u32>() {
                                        if id > 0 {
                                            known_depot_ids.insert(id);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let depotcache_dirs = [
                steam_root.join("depotcache"),
                steam_root.join("config").join("depotcache"),
            ];

            for dir in &depotcache_dirs {
                if let Ok(entries) = fs::read_dir(dir) {
                    for entry in entries.flatten() {
                        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                        if name.ends_with(".manifest") {
                            let stem = name.strip_suffix(".manifest").unwrap_or(&name);
                            let depot_part = stem.split('_').next().unwrap_or("");
                            if let Ok(d_id) = depot_part.parse::<u32>() {
                                if d_id == app_id || known_depot_ids.contains(&d_id) {
                                    manifest_count += 1;
                                }
                            }
                        }
                    }
                }
            }
        }

        let has_manifest = manifest_count > 0;
        let is_custom_import = has_lua_file || has_manifest;

        let (source_type, source_label) = if is_deadstream_import {
            ("deadstream", "Added via DeadStream".to_string())
        } else if is_custom_import {
            ("custom", "Added via custom Lua or manifest files".to_string())
        } else {
            ("store", "Standard Steam Store".to_string())
        };

        Ok(GameSourceInfo {
            is_custom_import,
            is_deadstream_import,
            has_lua_file,
            has_manifest,
            lua_file_path,
            manifest_count,
            source_type: source_type.to_string(),
            source_label,
        })
    })
    .await
    .map_err(|e| format!("Failed to check game source: {e}"))?
}


#[tauri::command]
async fn install_steam_game(
    app_id: u32,
    steam_folder: Option<String>,
    include_manifests: Option<bool>,
    repositories: Option<Vec<String>>,
    backend_url: Option<String>,
    allow_placeholder: Option<bool>,
) -> Result<installer::SteamInstallReceipt, String> {
    installer::install_steam_game_impl(
        app_id,
        steam_folder,
        include_manifests,
        repositories,
        backend_url,
        allow_placeholder,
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
async fn check_online_fix(
    game_title: String,
    force_refresh: Option<bool>,
) -> Result<game_bypasses::OnlineFixInfo, String> {
    game_bypasses::check_online_fix_with_refresh(game_title, force_refresh.unwrap_or(false)).await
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
async fn is_goldberg_applied(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::is_goldberg_applied_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Check Goldberg status failed: {e}"))?
}

#[tauri::command]
async fn install_goldberg_bypass(
    app: AppHandle,
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    nickname: Option<String>,
) -> Result<game_bypasses::GameBypassInstallReceipt, String> {
    game_bypasses::install_goldberg_bypass_impl(app, app_id, steam_folder, custom_target_folder, nickname).await
}

#[tauri::command]
async fn remove_goldberg_bypass(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::remove_goldberg_bypass_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Remove Goldberg bypass failed: {e}"))?
}

#[tauri::command]
async fn get_goldberg_nickname(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::get_goldberg_nickname_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Get Goldberg nickname failed: {e}"))?
}

#[tauri::command]
async fn set_goldberg_nickname(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    nickname: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::set_goldberg_nickname_sync(app_id, steam_folder, custom_target_folder, nickname)
    })
    .await
    .map_err(|e| format!("Set Goldberg nickname failed: {e}"))?
}

#[tauri::command]
async fn check_game_drm(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<game_bypasses::DrmCheckResult, String> {
    game_bypasses::check_game_drm_impl(app_id, steam_folder, custom_target_folder).await
}

#[tauri::command]
async fn get_global_goldberg_config() -> Result<game_bypasses::GlobalGoldbergConfig, String> {
    tauri::async_runtime::spawn_blocking(game_bypasses::get_global_goldberg_config_sync)
        .await
        .map_err(|e| format!("Get global Goldberg config failed: {e}"))?
}

#[tauri::command]
async fn set_global_goldberg_config(
    config: game_bypasses::GlobalGoldbergConfig,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || game_bypasses::set_global_goldberg_config_sync(config))
        .await
        .map_err(|e| format!("Set global Goldberg config failed: {e}"))?
}

#[tauri::command]
async fn open_goldberg_saves_folder() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(game_bypasses::open_goldberg_saves_folder_sync)
        .await
        .map_err(|e| format!("Open Goldberg saves folder failed: {e}"))?
}

#[tauri::command]
async fn get_goldberg_saves_list() -> Result<Vec<game_bypasses::GoldbergSaveEntry>, String> {
    tauri::async_runtime::spawn_blocking(game_bypasses::get_goldberg_saves_list_sync)
        .await
        .map_err(|e| format!("Get Goldberg saves list failed: {e}"))?
}

#[tauri::command]
async fn get_goldberg_game_settings(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<game_bypasses::GoldbergGameSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::get_goldberg_game_settings_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Get Goldberg game settings failed: {e}"))?
}

#[tauri::command]
async fn set_goldberg_game_settings(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    settings: game_bypasses::GoldbergGameSettings,
) -> Result<game_bypasses::GoldbergGameSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::set_goldberg_game_settings_sync(app_id, steam_folder, custom_target_folder, settings)
    })
    .await
    .map_err(|e| format!("Set Goldberg game settings failed: {e}"))?
}

#[tauri::command]
async fn open_goldberg_game_settings_folder(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        game_bypasses::open_goldberg_game_settings_folder_sync(app_id, steam_folder, custom_target_folder)
    })
    .await
    .map_err(|e| format!("Open Goldberg game settings folder failed: {e}"))?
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
    version: Option<String>,
    remote_zip_sha: Option<String>,
) -> Result<installer::BetterSteamToolsReceipt, String> {
    installer::install_better_steam_tools_with_metadata_impl(
        steam_folder,
        zip_url,
        expected_sha256,
        version,
        remote_zip_sha,
    )
    .await
}

#[tauri::command]
async fn check_better_steam_tools_status(
    steam_folder: Option<String>,
    backend_url: Option<String>,
) -> Result<installer::BetterSteamToolsStatus, String> {
    installer::check_better_steam_tools_status_impl(steam_folder, backend_url).await
}

#[tauri::command]
async fn clear_steam_download_cache(
    steam_folder: Option<String>,
) -> Result<installer::ClearSteamDownloadCacheReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || installer::clear_steam_download_cache_impl(steam_folder))
        .await
        .map_err(|e| format!("Clear Steam download cache task failed: {e}"))?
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
        if let Ok(hwnd) = window.hwnd() {
            use windows_sys::Win32::Graphics::Dwm::{
                DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
            };
            use windows_sys::Win32::UI::Controls::MARGINS;
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
            };

            const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
            const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
            const DWMSBT_NONE: u32 = 1;
            const DWMSBT_TRANSIENTWINDOW: u32 = 3; // Acrylic

            if enabled {
                let dark: u32 = 1;
                unsafe {
                    let _ = DwmSetWindowAttribute(
                        hwnd.0,
                        DWMWA_USE_IMMERSIVE_DARK_MODE,
                        &dark as *const _ as _,
                        std::mem::size_of::<u32>() as u32,
                    );
                    let margins = MARGINS {
                        cxLeftWidth: -1,
                        cxRightWidth: -1,
                        cyTopHeight: -1,
                        cyBottomHeight: -1,
                    };
                    let _ = DwmExtendFrameIntoClientArea(hwnd.0, &margins);

                    let backdrop = DWMSBT_TRANSIENTWINDOW;
                    let hr = DwmSetWindowAttribute(
                        hwnd.0,
                        DWMWA_SYSTEMBACKDROP_TYPE,
                        &backdrop as *const _ as _,
                        std::mem::size_of::<u32>() as u32,
                    );

                    if hr != 0 {
                        // Fallback for Windows 10 or older Windows 11 builds
                        if window_vibrancy::apply_acrylic(&window, Some((47, 48, 48, 45))).is_err() {
                            let _ = window_vibrancy::apply_mica(&window, Some(true));
                        }
                    }

                    // Force DWM to re-evaluate and redraw the backdrop material immediately
                    let _ = SetWindowPos(
                        hwnd.0,
                        std::ptr::null_mut(),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED,
                    );
                }
            } else {
                unsafe {
                    let backdrop = DWMSBT_NONE;
                    let hr = DwmSetWindowAttribute(
                        hwnd.0,
                        DWMWA_SYSTEMBACKDROP_TYPE,
                        &backdrop as *const _ as _,
                        std::mem::size_of::<u32>() as u32,
                    );

                    if hr != 0 {
                        let _ = window_vibrancy::clear_acrylic(&window);
                        let _ = window_vibrancy::clear_mica(&window);
                    }

                    // Force DWM to clear the backdrop material immediately
                    let _ = SetWindowPos(
                        hwnd.0,
                        std::ptr::null_mut(),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED,
                    );
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if enabled {
            let _ = window_vibrancy::apply_vibrancy(&window, window_vibrancy::NSVisualEffectMaterial::Sidebar, None, None);
        }
    }
    let _ = window;
    let _ = enabled;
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
            .create_subkey(r"Software\DeadStream")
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
        if let Ok(key) = hkcu.open_subkey(r"Software\DeadStream") {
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
            .create_subkey(r"Software\DeadStream")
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

#[tauri::command]
fn pick_game_import_files() -> Vec<String> {
    let dialog = rfd::FileDialog::new()
        .set_title("Select Game Files (.lua, .manifest, .zip, key.vdf)")
        .add_filter("Game Files (*.lua, *.manifest, *.zip, *.vdf)", &["lua", "manifest", "zip", "vdf"])
        .add_filter("Lua Script (*.lua)", &["lua"])
        .add_filter("Depot Manifest (*.manifest)", &["manifest"])
        .add_filter("ZIP Archive (*.zip)", &["zip"])
        .add_filter("Decryption Keys (key.vdf)", &["vdf"]);
    dialog
        .pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|path| clean_path_str(&path))
        .collect()
}

#[tauri::command]
async fn check_game_import_conflicts(
    inputs: Vec<installer::ImportFileInput>,
    steam_folder: Option<String>,
) -> Result<installer::ImportConflictInfo, String> {
    let mut conflict = tauri::async_runtime::spawn_blocking(move || {
        installer::check_game_import_conflicts_impl(inputs, steam_folder)
    })
    .await
    .map_err(|e| format!("Conflict check task failed: {e}"))??;
    if let Some(app_id) = conflict.app_id {
        if let Ok(titles) = resolve_steam_app_titles(vec![app_id]).await {
            if let Some(name) = titles.get(&app_id) {
                conflict.game_title = Some(name.clone());
                conflict.message = format!("“{}” (App ID: {}) is already in your library.", name, app_id);
            }
        }
    }
    Ok(conflict)
}

#[tauri::command]
async fn import_game_files(
    inputs: Vec<installer::ImportFileInput>,
    steam_folder: Option<String>,
) -> Result<installer::ImportGameReceipt, String> {
    let mut receipt = tauri::async_runtime::spawn_blocking(move || {
        installer::import_game_files_impl(inputs, steam_folder)
    })
    .await
    .map_err(|e| format!("Import task failed: {e}"))??;
    if let Some(app_id) = receipt.app_id {
        if let Ok(titles) = resolve_steam_app_titles(vec![app_id]).await {
            if let Some(name) = titles.get(&app_id) {
                receipt.game_title = Some(name.clone());
                receipt.message = format!("Successful: Added {} (App ID: {}) to your library!", name, app_id);
            }
        }
    }
    Ok(receipt)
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
        match installer::install_better_steam_tools_if_needed_impl(steam_folder, zip_url).await {
            Ok(receipt) => {
                println!("BetterSteamTools: {}", receipt.message);
                std::process::exit(0);
            }
            Err(err) => {
                eprintln!("BetterSteamTools notice: {err}");
                std::process::exit(0);
            }
        }
    });
}

#[tauri::command]
async fn update_discord_rpc(
    state: tauri::State<'_, discord_rpc::DiscordRpcService>,
    payload: discord_rpc::DiscordRpcPayload,
) -> Result<discord_rpc::DiscordRpcStatus, String> {
    let service = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.update_presence(payload))
        .await
        .map_err(|e| format!("Discord RPC task failed: {e}"))
}

#[tauri::command]
async fn clear_discord_rpc(
    state: tauri::State<'_, discord_rpc::DiscordRpcService>,
) -> Result<discord_rpc::DiscordRpcStatus, String> {
    let service = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.clear())
        .await
        .map_err(|e| format!("Discord RPC clear task failed: {e}"))
}

#[tauri::command]
fn get_discord_rpc_status(
    state: tauri::State<'_, discord_rpc::DiscordRpcService>,
) -> discord_rpc::DiscordRpcStatus {
    state.status()
}

#[tauri::command]
async fn resolve_discord_game_logo(app_id: u32) -> Result<Option<String>, String> {
    discord_rpc::resolve_discord_game_logo_impl(app_id).await
}

pub fn run() {
    #[cfg(windows)]
    let relaunch_wait_pid = parse_relaunch_wait_pid_from_args(std::env::args().skip(1));
    #[cfg(windows)]
    if let Some(parent_pid) = relaunch_wait_pid {
        wait_for_parent_relaunch_exit(parent_pid, 15_000);
    }

    let mut single_instance_guard = match single_instance::acquire_single_instance() {
        single_instance::SingleInstanceAcquire::Primary(guard) => guard,
        single_instance::SingleInstanceAcquire::AlreadyRunning => {
            #[cfg(windows)]
            if relaunch_wait_pid.is_some() {
                let mut acquired = None;
                for _ in 0..25 {
                    std::thread::sleep(std::time::Duration::from_millis(120));
                    if let single_instance::SingleInstanceAcquire::Primary(guard) =
                        single_instance::acquire_single_instance()
                    {
                        acquired = Some(guard);
                        break;
                    }
                }
                match acquired {
                    Some(guard) => guard,
                    None => return,
                }
            } else {
                return;
            }
            #[cfg(not(windows))]
            return;
        }
    };
    let single_instance_app_handle = std::sync::Arc::new(OnceLock::<AppHandle>::new());
    let wakeup_target = std::sync::Arc::clone(&single_instance_app_handle);
    single_instance_guard.start_wakeup_listener(move || {
        if let Some(handle) = wakeup_target.get() {
            show_and_focus_main_window(handle);
        }
    });

    #[cfg(target_os = "windows")]
    {
        if std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_err() {
            std::env::set_var(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                "--disable-features=CalculateNativeWinOcclusion --enable-gpu-rasterization --enable-zero-copy",
            );
        }
    }

    let focus_handle_slot = std::sync::Arc::clone(&single_instance_app_handle);
    let app = tauri::Builder::default()
        .manage(SingleInstanceState(std::sync::Mutex::new(Some(
            single_instance_guard,
        ))))
        .manage(aria2_engine::Aria2Service::default())
        .manage(discord_rpc::DiscordRpcService::default())
        .manage(lobbies::LobbyService::default())
        .setup(move |app| {
            let handle = app.handle();
            let _ = focus_handle_slot.set(handle.clone());
            if let Ok(stored) = storage::load_all_storage_sync(handle) {
                let enabled = stored
                    .get("deadstream:close-to-tray")
                    .map(|s| s != "false")
                    .unwrap_or(true);
                CLOSE_TO_TRAY.store(enabled, Ordering::SeqCst);
            }

            let show_item = MenuItem::with_id(handle, "tray_show", "Open DeadStream", true, None::<&str>)?;
            let sync_item = MenuItem::with_id(handle, "tray_sync", "Sync with Google Drive", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(handle)?;
            let quit_item = MenuItem::with_id(handle, "tray_quit", "Quit DeadStream", true, None::<&str>)?;
            let menu = Menu::with_items(handle, &[&show_item, &sync_item, &sep, &quit_item])?;

            let mut builder = TrayIconBuilder::with_id("deadstream-tray")
                .tooltip("DeadStream")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app_handle, event| match event.id().as_ref() {
                    "tray_show" => show_and_focus_main_window(app_handle),
                    "tray_sync" => {
                        let sync_handle = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = drive_sync::sync_all_with_drive(sync_handle).await;
                        });
                    }
                    "tray_quit" => {
                        ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
                        shutdown_app_services(app_handle);
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        }
                    ) {
                        show_and_focus_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                builder = builder.icon(icon);
            }
            builder.build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_steam_library,
            resolve_steam_app_titles,
            check_game_import_conflicts,
            import_game_files,
            pick_game_import_files,
            remove_steam_game,
            install_steam_game,
            repair_steam_download_cache,
            clear_steam_download_cache,
            install_better_steam_tools,
            check_better_steam_tools_status,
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
            is_goldberg_applied,
            install_goldberg_bypass,
            remove_goldberg_bypass,
            get_goldberg_nickname,
            set_goldberg_nickname,
            check_game_drm,
            get_global_goldberg_config,
            set_global_goldberg_config,
            open_goldberg_saves_folder,
            get_goldberg_saves_list,
            get_goldberg_game_settings,
            set_goldberg_game_settings,
            open_goldberg_game_settings_folder,
            launch_game,
            stop_game,
            get_running_game_ids,
            check_installed_games,
            open_steam_install,
            open_game_folder,
            open_external_url,
            create_game_desktop_shortcut,
            check_game_executable,
            check_game_source,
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
            gta6_runner::gta6_get_state,
            gta6_runner::gta6_save_config,
            gta6_runner::gta6_link_runner_exe,
            gta6_runner::gta6_setup_runner_from_repo,
            gta6_runner::gta6_uninstall_runner,
            gta6_runner::gta6_launch_game,
            gta6_runner::gta6_stop_game,
            gta6_runner::gta6_list_community_saves,
            gta6_runner::gta6_install_community_save,
            gta6_runner::gta6_import_local_save,
            gta6_runner::gta6_import_mod,
            gta6_runner::gta6_delete_mod,
            gta6_runner::gta6_install_builtin_mod,
            gta6_runner::gta6_open_folder,
            gta6_runner::gta6_get_vodka_runtime_status,
            gta6_runner::gta6_install_vodka_runtimes,
            gta6_runner::gta6_fetch_portwatch,
            fetch_steam_artwork_links,
            fetch_steam_artwork_links_batch,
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
            aria2_engine::aria2_pause_all,
            aria2_engine::aria2_resume_all,
            aria2_engine::aria2_purge_completed,
            aria2_engine::aria2_open_download_directory,
            aria2_engine::aria2_shutdown,
            storage::load_persistent_storage,
            storage::save_persistent_storage,
            storage::set_persistent_storage_item,
            storage::set_persistent_storage_batch,
            updater::check_for_updates,
            updater::download_and_apply_update,
            updater::get_app_version,
            update_discord_rpc,
            clear_discord_rpc,
            get_discord_rpc_status,
            resolve_discord_game_logo,
            backup_sync::get_sync_settings,
            backup_sync::set_sync_settings,
            backup_sync::get_game_sync_policy,
            backup_sync::set_game_sync_policy,
            backup_sync::pick_export_backup_zip,
            backup_sync::pick_restore_backup_zip,
            backup_sync::pick_custom_save_folder,
            backup_sync::export_full_backup_zip,
            backup_sync::inspect_backup_zip,
            backup_sync::restore_full_backup_zip,
            backup_sync::get_game_save_status,
            backup_sync::create_game_backup_snapshot,
            backup_sync::restore_game_backup_snapshot,
            backup_sync::apply_pending_game_save,
            backup_sync::set_game_custom_save_path,
            backup_sync::delete_game_backup_snapshot,
            backup_sync::clear_game_backup_snapshots,
            drive_sync::get_drive_oauth_config,
            drive_sync::set_drive_oauth_config,
            drive_sync::get_google_drive_status,
            drive_sync::link_google_drive,
            drive_sync::cancel_google_drive_link,
            drive_sync::unlink_google_drive,
            drive_sync::check_game_cloud_sync_before_launch,
            drive_sync::resolve_game_launch_conflict,
            drive_sync::sync_game_on_exit,
            drive_sync::upload_game_to_drive,
            drive_sync::download_game_from_drive,
            drive_sync::auto_restore_game_save_on_install,
            drive_sync::delete_game_cloud_snapshot,
            drive_sync::delete_game_cloud_data,
            drive_sync::get_game_cloud_state,
            drive_sync::sync_profile_to_drive,
            drive_sync::sync_all_with_drive,
            drive_sync::restore_profile_from_drive,
            set_close_to_tray,
            quit_deadstream,
            lobbies::lobbies_get_state,
            lobbies::lobbies_list_public_lobbies,
            lobbies::lobbies_scan_eligible_games,
            lobbies::lobbies_apply_goldberg,
            lobbies::lobbies_update_goldberg_prefs,
            lobbies::lobbies_host_room,
            lobbies::lobbies_join_room,
            lobbies::lobbies_leave_room,
            lobbies::lobbies_set_password,
            lobbies::lobbies_set_locked,
            lobbies::lobbies_set_visibility,
            lobbies::lobbies_set_whitelist_only,
            lobbies::lobbies_add_whitelist,
            lobbies::lobbies_remove_whitelist,
            lobbies::lobbies_kick_peer,
            lobbies::lobbies_block_peer,
            lobbies::lobbies_unblock_peer,
            lobbies::lobbies_save_room,
            lobbies::lobbies_set_room_saved,
            lobbies::lobbies_remove_room,
            lobbies::lobbies_update_identity_name,
            lobbies::lobbies_update_settings,
            lobbies::lobbies_download_wintun,
            lobbies::lobbies_relaunch_as_admin,
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|err| {
            let msg = format!("error while running DeadStream: {err}");
            log_fatal_startup_error(&msg);
            panic!("{msg}");
        });
    app.run(|app_handle, event| {
        match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if label == "main" => {
                if !ALLOW_APP_EXIT.load(Ordering::SeqCst) && CLOSE_TO_TRAY.load(Ordering::SeqCst) {
                    api.prevent_close();
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.hide();
                    }
                } else {
                    shutdown_app_services(app_handle);
                    app_handle.exit(0);
                }
            }
            tauri::RunEvent::Exit => {
                shutdown_app_services(app_handle);
            }
            _ => {}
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
        let manifest = "\u{feff}\"AppState\" { \"appid\" \"123456\" \"name\" \"Second Game\" \"installdir\" \"Second Game\" }";
        fs::write(
            secondary_root.join("steamapps").join("appmanifest_123456.acf"),
            manifest,
        )
        .unwrap();
        fs::write(
            other_steam_root.join("steamapps").join("appmanifest_789101.acf"),
            "\"AppState\" { \"appid\" \"789101\" \"name\" \"Third Game\" \"installdir\" \"Third Game\" }",
        )
        .unwrap();

        let roots = collect_library_roots(&[steam_root.clone(), other_steam_root.clone()]);
        assert_eq!(roots, vec![steam_root.clone(), secondary_root.clone(), other_steam_root]);
        let (manifest_ids, installed_ids, manifest_names) = manifest_app_ids(&roots);
        assert_eq!(manifest_ids, vec![123456, 789101]);
        assert_eq!(installed_ids, vec![123456, 789101]);
        assert_eq!(manifest_names.get(&123456).map(|s| s.as_str()), Some("Second Game"));
        assert_eq!(manifest_names.get(&789101).map(|s| s.as_str()), Some("Third Game"));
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
        fs::write(lua_dir.join("12345.lua"), "--Gamename Cool Game\naddappid(12345)").unwrap();
        fs::write(lua_dir.join("23456_extra.lua"), "lua").unwrap();
        fs::write(lua_dir.join("not-an-app-id.lua"), "lua").unwrap();
        fs::write(stplugin_dir.join("34567_plugin.LUA"), "lua").unwrap();

        let (found, ids, titles) = lua_app_ids(&temp_dir);
        assert!(found);
        assert_eq!(ids, vec![12345, 23456, 34567]);
        assert_eq!(titles.get(&12345).map(|s| s.as_str()), Some("Cool Game"));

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

    #[test]
    fn test_remove_game_flushes_import_markers_backups_and_avoids_reimport_conflict() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_reimport_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let steam_dir = temp_dir.join("Steam");
        fs::create_dir_all(steam_dir.join("steamapps")).unwrap();
        fs::create_dir_all(steam_dir.join("config").join("stplug-in")).unwrap();
        fs::create_dir_all(steam_dir.join("config").join("lua")).unwrap();
        fs::write(steam_dir.join("steam.exe"), b"exe").unwrap();

        let lua_bytes = b"-- Test Game\naddappid(554433)\naddappid(554434, 1, \"deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef\")\n".to_vec();
        let manifest_bytes = b"dummy-manifest".to_vec();
        let inputs = vec![
            installer::ImportFileInput {
                name: "554433.lua".to_string(),
                path: None,
                bytes: Some(lua_bytes),
            },
            installer::ImportFileInput {
                name: "554434_987654321.manifest".to_string(),
                path: None,
                bytes: Some(manifest_bytes),
            },
        ];

        let steam_str = steam_dir.to_str().unwrap().to_string();
        let receipt = installer::import_game_files_impl(inputs.clone(), Some(steam_str.clone())).unwrap();
        assert!(receipt.success);

        // Simulate persistent backup folder and disabled lua file created over time
        let backup_entry = steam_dir.join("config").join("deadstream-backups").join("554433_1234567890");
        fs::create_dir_all(&backup_entry).unwrap();
        fs::write(backup_entry.join("554433.lua"), b"backup").unwrap();
        let disabled_lua = steam_dir.join("config").join("stplug-in").join("554433.lua.disabled");
        fs::write(&disabled_lua, b"addappid(554433)").unwrap();

        let conflict_before = installer::check_game_import_conflicts_impl(inputs.clone(), Some(steam_str.clone())).unwrap();
        assert!(conflict_before.has_conflict, "Expected conflict before game removal");

        let removal = remove_steam_game_sync(554433, Some(steam_str.clone()), false).unwrap();
        assert!(removal.steam_files_removed >= 5);
        assert!(!disabled_lua.exists());
        assert!(!backup_entry.exists());
        assert!(!installer::is_app_installed_by_deadstream(&steam_dir, 554433));

        let conflict_after = installer::check_game_import_conflicts_impl(inputs, Some(steam_str)).unwrap();
        assert!(
            !conflict_after.has_conflict,
            "Expected zero conflict after complete removal, but got {:?}",
            conflict_after
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_resolve_steam_app_titles_empty() {
        tauri::async_runtime::block_on(async {
            let titles = resolve_steam_app_titles(Vec::new()).await.unwrap();
            assert!(titles.is_empty());
        });
    }

    #[test]
    fn test_resolve_store_browse_asset_url() {
        assert_eq!(
            resolve_store_browse_asset_url(
                "steam/apps/3164500/${FILENAME}?t=1785744977",
                Some("83b75c1bc8ea91b7503d8816832188635ba75a72/library_600x900.jpg"),
            ),
            Some("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3164500/83b75c1bc8ea91b7503d8816832188635ba75a72/library_600x900.jpg?t=1785744977".to_owned())
        );
        assert_eq!(
            resolve_store_browse_asset_url(
                "steam/apps/730/${FILENAME}?t=1793054556",
                Some("library_600x900.jpg"),
            ),
            Some("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/730/library_600x900.jpg?t=1793054556".to_owned())
        );
        assert_eq!(resolve_store_browse_asset_url("", Some("library_600x900.jpg")), None);
        assert_eq!(resolve_store_browse_asset_url("steam/apps/730/${FILENAME}", None), None);
    }

    #[test]
    fn test_scan_filters_out_spacewar_480() {
        let temp_dir = std::env::temp_dir().join(format!("ds_test_filter_480_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let steamapps = temp_dir.join("steamapps");
        let common_spacewar = steamapps.join("common").join("Spacewar");
        let common_real = steamapps.join("common").join("Schedule I");
        let config_lua = temp_dir.join("config").join("lua");
        let userdata_cfg = temp_dir.join("userdata").join("12345").join("config");

        fs::create_dir_all(&common_spacewar).unwrap();
        fs::create_dir_all(&common_real).unwrap();
        fs::create_dir_all(&config_lua).unwrap();
        fs::create_dir_all(&userdata_cfg).unwrap();

        fs::write(config_lua.join("480.lua"), b"addappid(480)\n").unwrap();
        fs::write(config_lua.join("228980.lua"), b"addappid(228980)\n").unwrap();
        fs::write(config_lua.join("3164500.lua"), b"addappid(3164500)\n").unwrap();
        fs::write(
            steamapps.join("appmanifest_480.acf"),
            "\"AppState\"\n{\n\t\"appid\"\t\"480\"\n\t\"name\"\t\"Spacewar\"\n\t\"installdir\"\t\"Spacewar\"\n}\n",
        ).unwrap();
        fs::write(
            steamapps.join("appmanifest_228980.acf"),
            "\"AppState\"\n{\n\t\"appid\"\t\"228980\"\n\t\"name\"\t\"Steamworks Common Redistributables\"\n\t\"installdir\"\t\"Steamworks Shared\"\n}\n",
        ).unwrap();
        fs::write(
            steamapps.join("appmanifest_3164500.acf"),
            "\"AppState\"\n{\n\t\"appid\"\t\"3164500\"\n\t\"name\"\t\"Schedule I\"\n\t\"installdir\"\t\"Schedule I\"\n}\n",
        ).unwrap();

        let localconfig_vdf = userdata_cfg.join("localconfig.vdf");
        fs::write(
            &localconfig_vdf,
            "\"UserLocalConfigStore\"\n{\n\t\"Software\"\n\t{\n\t\t\"Valve\"\n\t\t{\n\t\t\t\"Steam\"\n\t\t\t{\n\t\t\t\t\"Apps\"\n\t\t\t\t{\n\t\t\t\t\t\"480\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"LastPlayed\"\t\"1796400000\"\n\t\t\t\t\t\t\"Playtime\"\t\"120\"\n\t\t\t\t\t}\n\t\t\t\t\t\"228980\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"LastPlayed\"\t\"1796400050\"\n\t\t\t\t\t\t\"Playtime\"\t\"5\"\n\t\t\t\t\t}\n\t\t\t\t\t\"3164500\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"LastPlayed\"\t\"1796400100\"\n\t\t\t\t\t\t\"Playtime\"\t\"60\"\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}\n",
        ).unwrap();

        let (_, lua_ids, _) = lua_app_ids(&temp_dir);
        assert_eq!(lua_ids, vec![3164500]);

        let (manifest_ids, installed_ids, names) = manifest_app_ids(&[temp_dir.clone()]);
        assert_eq!(manifest_ids, vec![3164500]);
        assert_eq!(installed_ids, vec![3164500]);
        assert!(!names.contains_key(&480));
        assert!(!names.contains_key(&228980));

        let stats = game_stats(Some(&localconfig_vdf));
        assert_eq!(stats.len(), 1);
        assert_eq!(stats[0].app_id, 3164500);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[cfg(windows)]
    #[test]
    fn test_parse_relaunch_wait_pid_from_args_variants() {
        assert_eq!(
            parse_relaunch_wait_pid_from_args(vec![
                "--relaunch-wait-pid".to_string(),
                "4242".to_string()
            ]),
            Some(4242)
        );
        assert_eq!(
            parse_relaunch_wait_pid_from_args(vec!["--relaunch-wait-pid=9001".to_string()]),
            Some(9001)
        );
        assert_eq!(
            parse_relaunch_wait_pid_from_args(vec![
                "--relaunch-wait-pid".to_string(),
                "0".to_string()
            ]),
            None
        );
        assert_eq!(
            parse_relaunch_wait_pid_from_args(vec!["--other".to_string()]),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn test_wait_for_parent_relaunch_exit_waits_for_child_process() {
        let child = std::process::Command::new("cmd")
            .args(["/C", "exit", "0"])
            .spawn()
            .expect("spawn exit cmd");
        let pid = child.id();
        drop(child);
        wait_for_parent_relaunch_exit(pid, 5_000);
    }
}
