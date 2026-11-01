use serde::Serialize;
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

static STEAM_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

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
    app_ids: Vec<u32>,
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
    header_url: Option<String>,
    cover_url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamSearchGame {
    app_id: u32,
    name: String,
}

#[derive(Debug)]
enum VdfValue {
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

fn parse_vdf(source: &str) -> Vec<(String, VdfValue)> {
    let tokens = tokenize_vdf(source);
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

fn scalar<'a>(values: &'a [(String, VdfValue)], key: &str) -> Option<&'a str> {
    match find_value(values, key)? {
        VdfValue::Scalar(value) => Some(value.as_str()),
        VdfValue::Object(_) => None,
    }
}

fn child_object<'a>(
    values: &'a [(String, VdfValue)],
    key: &str,
) -> Option<&'a [(String, VdfValue)]> {
    object(find_value(values, key)?)
}

fn discover_steam_root() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        for (key, value_name) in [
            (r"HKCU\Software\Valve\Steam", "SteamPath"),
            (r"HKLM\Software\WOW6432Node\Valve\Steam", "InstallPath"),
            (r"HKLM\Software\Valve\Steam", "InstallPath"),
        ] {
            let output = Command::new("reg.exe")
                .args(["query", key, "/v", value_name])
                .output()
                .ok()?;
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                if let Some((_, path)) = line.split_once("REG_SZ") {
                    let candidate = PathBuf::from(path.trim());
                    if candidate.join("steamapps").exists() {
                        return Some(candidate);
                    }
                }
            }
        }
    }

    let mut candidates = Vec::new();
    if let Some(program_files) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(PathBuf::from(program_files).join("Steam"));
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        candidates.push(PathBuf::from(program_files).join("Steam"));
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local_app_data).join("Steam"));
    }
    candidates
        .into_iter()
        .find(|candidate| candidate.join("steamapps").exists())
}

fn read_text(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

fn lua_app_ids(steam_root: &Path) -> (bool, Vec<u32>) {
    let lua_folder = steam_root.join("config").join("lua");
    let Ok(entries) = fs::read_dir(&lua_folder) else {
        return (lua_folder.is_dir(), Vec::new());
    };

    let mut app_ids = BTreeSet::new();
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
            .and_then(|stem| stem.parse::<u32>().ok())
            .filter(|app_id| *app_id > 0)
        else {
            continue;
        };
        app_ids.insert(app_id);
    }
    (true, app_ids.into_iter().collect())
}

fn library_roots(steam_root: &Path) -> Vec<PathBuf> {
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
                if candidate.join("steamapps").is_dir() && !roots.contains(&candidate) {
                    roots.push(candidate);
                }
            }
        }
    }
    roots
}

fn installed_app_ids(roots: &[PathBuf]) -> Vec<u32> {
    let mut app_ids = BTreeSet::new();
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
                app_ids.insert(app_id);
            }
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

#[tauri::command]
fn scan_steam_library() -> SteamLibrarySnapshot {
    let scanned_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    let Some(steam_root) = discover_steam_root() else {
        return SteamLibrarySnapshot {
            steam_found: false,
            steam_root: None,
            lua_folder_found: false,
            account_name: None,
            app_ids: Vec::new(),
            installed_app_ids: Vec::new(),
            game_stats: Vec::new(),
            recent_games: Vec::new(),
            scanned_at,
        };
    };

    let (lua_folder_found, app_ids) = lua_app_ids(&steam_root);
    let installed_app_ids = installed_app_ids(&library_roots(&steam_root));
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
        app_ids,
        installed_app_ids,
        game_stats,
        recent_games,
        scanned_at,
    }
}

fn steam_library_cover_url(header_url: &str) -> Option<String> {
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
async fn fetch_steam_artwork_links(app_id: u32) -> Result<SteamArtworkLinks, String> {
    if app_id == 0 {
        return Err("A valid Steam App ID is required.".to_owned());
    }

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
        header_url,
        cover_url,
    })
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
            let app_id = item["id"].as_u64().and_then(|value| u32::try_from(value).ok())?;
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
    if !canonical_parent.starts_with(allowed_root) {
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
    if !common_root.starts_with(steamapps_root) {
        return Err("Refusing to remove a game folder outside this Steam library.".to_owned());
    }
    let canonical_target = target
        .canonicalize()
        .map_err(|error| format!("Could not verify game folder {}: {error}", target.display()))?;
    if canonical_target.parent() != Some(common_root.as_path()) {
        return Err(format!(
            "Refusing to remove a game folder outside Steam: {}",
            target.display()
        ));
    }
    Ok(Some(canonical_target))
}

#[tauri::command]
fn remove_steam_game(
    app_id: u32,
    steam_folder: Option<String>,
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
        .or(detected_root.clone())
        .ok_or_else(|| "Could not find the configured Steam installation folder.".to_owned())?;
    let steam_root = root
        .canonicalize()
        .map_err(|error| format!("Could not access Steam folder {}: {error}", root.display()))?;
    if !steam_root.join("steamapps").is_dir() || !steam_root.join("steam.exe").is_file() {
        return Err("The configured folder does not look like a Steam installation.".to_owned());
    }
    if let Some(detected_root) = detected_root {
        if let Ok(detected_root) = detected_root.canonicalize() {
            if steam_root != detected_root {
                return Err(
                    "The configured Steam folder changed. Refresh the Steam library and try again."
                        .to_owned(),
                );
            }
        }
    }

    let app_id_filename = format!("{app_id}.lua");
    let config_paths = [
        steam_root
            .join("config")
            .join("stplug-in")
            .join(&app_id_filename),
        steam_root.join("config").join("lua").join(&app_id_filename),
        steam_root
            .join("config")
            .join("depotcache")
            .join(format!("{app_id}.manifest")),
    ];

    let mut manifest_paths = Vec::new();
    let mut game_directories = Vec::new();
    for library_root in library_roots(&steam_root) {
        let canonical_library = library_root.canonicalize().map_err(|error| {
            format!(
                "Could not access Steam library {}: {error}",
                library_root.display()
            )
        })?;
        let steamapps = canonical_library.join("steamapps");
        if !steamapps.is_dir() {
            continue;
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

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            scan_steam_library,
            remove_steam_game,
            fetch_steam_artwork_links,
            search_steam_games
        ])
        .run(tauri::generate_context!())
        .expect("error while running DeadSteam");
}
