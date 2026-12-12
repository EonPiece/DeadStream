use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, OnceLock},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const COMMUNITY_SAVES_INDEX_URL: &str =
    "https://raw.githubusercontent.com/isaac-btw/AmericasLauncher/main/saves/index.json";
const COMMUNITY_SAVES_BASE_URL: &str =
    "https://raw.githubusercontent.com/isaac-btw/AmericasLauncher/main/saves";
const PORTWATCH_URLS: &[&str] = &[
    "https://portwatch-vi.xyz/data/community.json",
    "https://raw.githubusercontent.com/4lwayz/portwatch-vi/main/data/community.json",
];
const RETIRED_PORTWATCH_REPOS: &[&str] = &[
    "trustno1-coder/VIctory-NVIDIA",
    "DexNom/VIctory",
];

static GTA6_PROCESS: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

fn running_process() -> &'static Mutex<Option<Child>> {
    GTA6_PROCESS.get_or_init(|| Mutex::new(None))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gta6CustomRunner {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub git_url: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub launch_args: String,
    #[serde(default)]
    pub notes: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gta6Config {
    #[serde(default)]
    pub game_folder: String,
    #[serde(default)]
    pub game_exe: String,
    #[serde(default)]
    pub selected_runner_id: String,
    #[serde(default)]
    pub launch_args: String,
    #[serde(default)]
    pub show_console: bool,
    #[serde(default)]
    pub disable_mods: bool,
    #[serde(default)]
    pub custom_saves_folder: String,
    #[serde(default)]
    pub custom_mods_folder: String,
    #[serde(default)]
    pub runner_exe_overrides: HashMap<String, String>,
    #[serde(default)]
    pub custom_runners: Vec<Gta6CustomRunner>,
    #[serde(default)]
    pub installing_runner_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gta6RunnerInfo {
    pub id: String,
    pub name: String,
    pub git_url: String,
    pub branch: String,
    pub launch_args: String,
    pub notes: String,
    pub is_custom: bool,
    pub is_installed: bool,
    pub exe_path: Option<String>,
    pub can_build_from_source: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gta6FileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub is_dir: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gta6State {
    pub config: Gta6Config,
    pub runners: Vec<Gta6RunnerInfo>,
    pub is_setup_complete: bool,
    pub is_running: bool,
    pub saves_folder: Option<String>,
    pub save_files: Vec<Gta6FileEntry>,
    pub mods_folder: Option<String>,
    pub mod_files: Vec<Gta6FileEntry>,
    pub interrupted_install_runner: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Gta6LogEvent {
    line: String,
    level: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Gta6RunnerProgress {
    runner_id: String,
    stage: String,
    percent: u8,
    detail: String,
}

fn emit_runner_progress(
    app: &AppHandle,
    runner_id: &str,
    stage: &str,
    percent: u8,
    detail: impl Into<String>,
) {
    let _ = app.emit(
        "gta6-runner-progress",
        Gta6RunnerProgress {
            runner_id: runner_id.to_owned(),
            stage: stage.to_owned(),
            percent,
            detail: detail.into(),
        },
    );
}

struct BuiltinRunnerSpec {
    id: &'static str,
    name: &'static str,
    git_url: &'static str,
    branch: &'static str,
    rel_exe: &'static str,
    launch_args: &'static str,
    notes: &'static str,
}

const BUILTIN_RUNNERS: &[BuiltinRunnerSpec] = &[
    BuiltinRunnerSpec {
        id: "vodka",
        name: "Vodka",
        git_url: "https://github.com/skuza-oss/vodka",
        branch: "",
        rel_exe: "target\\release\\vodka.exe",
        launch_args: "run \"{gameExe}\" --execute",
        notes: "Popular GDK runner with built-in mod and upscaler support.",
    },
    BuiltinRunnerSpec {
        id: "victory-sandbar",
        name: "VIctory (SandBar)",
        git_url: "https://github.com/SandBar-developer/VIctory-SandBar.git",
        branch: "",
        rel_exe: "target\\release\\victory.exe",
        launch_args: "play \"{gameExe}\"",
        notes: "SandBar's VIctory runner.",
    },
    BuiltinRunnerSpec {
        id: "victory-bogdy",
        name: "VIctory-bogdy (AMD)",
        git_url: "https://github.com/ByBogdy/victory-bogdy.git",
        branch: "engine/v1",
        rel_exe: "target\\release\\victory.exe",
        launch_args: "run \"{gameExe}\" --execute",
        notes: "Best compatibility for AMD GPUs (engine/v1).",
    },
    BuiltinRunnerSpec {
        id: "larpcity",
        name: "Larpcity (CNF)",
        git_url: "https://github.com/larpcity/larp.git",
        branch: "",
        rel_exe: "target\\release\\larp.exe",
        launch_args: "run \"{gameExe}\" --execute",
        notes: "LarpCity (CNF / LARP) upstream compatibility runner.",
    },
    BuiltinRunnerSpec {
        id: "darner",
        name: "Darner",
        git_url: "https://git.gtahub.st/TrustNo1/Darner.git",
        branch: "",
        rel_exe: "target\\release\\darner.exe",
        launch_args: "run \"{gameExe}\" --execute",
        notes: "Classic NVIDIA GDK runner (link executable or install from repo).",
    },
];

fn emit_log(app: &AppHandle, level: &str, line: impl Into<String>) {
    let _ = app.emit(
        "gta6-log",
        Gta6LogEvent {
            line: line.into(),
            level: level.to_owned(),
        },
    );
}

fn gta6_root_dir(app: &AppHandle) -> PathBuf {
    if let Ok(local) = app.path().app_local_data_dir() {
        return local.join("gta6");
    }
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("DeadStream")
        .join("gta6")
}

fn config_file_path(app: &AppHandle) -> PathBuf {
    gta6_root_dir(app).join("config.json")
}

fn runner_source_dir(app: &AppHandle, runner_id: &str) -> PathBuf {
    let safe_id: String = runner_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    gta6_root_dir(app).join("runners").join(safe_id)
}

fn load_config(app: &AppHandle) -> Gta6Config {
    let path = config_file_path(app);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Gta6Config::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_config_to_disk(app: &AppHandle, config: &Gta6Config) -> Result<(), String> {
    let path = config_file_path(app);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating GTA VI config folder: {e}"))?;
    }
    let json = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Failed serializing GTA VI config: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed saving GTA VI config: {e}"))
}

fn detect_built_exe(release_dir: &Path) -> Option<PathBuf> {
    if !release_dir.is_dir() {
        return None;
    }
    for preferred in ["victory.exe", "vodka.exe", "larp.exe"] {
        let p = release_dir.join(preferred);
        if p.is_file() {
            return Some(p);
        }
    }
    let Ok(entries) = fs::read_dir(release_dir) else {
        return None;
    };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        })
        .max_by_key(|p| p.metadata().map(|m| m.len()).unwrap_or(0))
}

fn resolve_runner_exe(app: &AppHandle, config: &Gta6Config, runner_id: &str) -> Option<PathBuf> {
    if let Some(override_exe) = config
        .runner_exe_overrides
        .get(runner_id)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(override_exe);
        if p.is_file() {
            return Some(p);
        }
    }

    if let Some(custom) = config.custom_runners.iter().find(|r| r.id == runner_id) {
        let p = PathBuf::from(custom.exe_path.trim());
        if !custom.exe_path.trim().is_empty() && p.is_file() {
            return Some(p);
        }
        let release_dir = runner_source_dir(app, runner_id).join("target").join("release");
        return detect_built_exe(&release_dir);
    }

    if let Some(spec) = BUILTIN_RUNNERS.iter().find(|r| r.id == runner_id) {
        let built = runner_source_dir(app, spec.id).join(spec.rel_exe);
        if built.is_file() {
            return Some(built);
        }
    }

    None
}

fn build_runner_list(app: &AppHandle, config: &Gta6Config) -> Vec<Gta6RunnerInfo> {
    let mut list: Vec<Gta6RunnerInfo> = BUILTIN_RUNNERS
        .iter()
        .map(|spec| {
            let exe = resolve_runner_exe(app, config, spec.id);
            Gta6RunnerInfo {
                id: spec.id.to_owned(),
                name: spec.name.to_owned(),
                git_url: spec.git_url.to_owned(),
                branch: spec.branch.to_owned(),
                launch_args: spec.launch_args.to_owned(),
                notes: spec.notes.to_owned(),
                is_custom: false,
                is_installed: exe.is_some(),
                exe_path: exe.map(|p| p.to_string_lossy().into_owned()),
                can_build_from_source: !spec.git_url.is_empty(),
            }
        })
        .collect();

    for custom in &config.custom_runners {
        let exe = resolve_runner_exe(app, config, &custom.id);
        list.push(Gta6RunnerInfo {
            id: custom.id.clone(),
            name: custom.name.clone(),
            git_url: custom.git_url.clone(),
            branch: custom.branch.clone(),
            launch_args: if custom.launch_args.trim().is_empty() {
                "run \"{gameExe}\" --execute".to_owned()
            } else {
                custom.launch_args.clone()
            },
            notes: custom.notes.clone(),
            is_custom: true,
            is_installed: exe.is_some(),
            exe_path: exe.map(|p| p.to_string_lossy().into_owned()),
            can_build_from_source: !custom.git_url.trim().is_empty(),
        });
    }

    list
}

fn local_app_data_root() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}

fn find_saves_in_data(data_dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(data_dir).ok()?;
    let mut candidates: Vec<(bool, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let saves = entry.path().join("saves");
        if saves.is_dir() {
            let has_files = fs::read_dir(&saves)
                .map(|mut it| it.next().is_some())
                .unwrap_or(false);
            candidates.push((has_files, saves));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates.into_iter().next().map(|(_, p)| p)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            copy_dir_recursive(&path, &target)?;
        } else {
            let _ = fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

fn vodka_home_dir(app: &AppHandle, config: &Gta6Config) -> Option<PathBuf> {
    if let Some(exe) = resolve_runner_exe(app, config, "vodka") {
        if let Some(parent) = exe.parent() {
            return Some(parent.to_path_buf());
        }
    }
    local_app_data_root().map(|l| l.join("larp"))
}

fn resolve_saves_folder(
    app: &AppHandle,
    config: &Gta6Config,
    create_if_missing: bool,
) -> Option<PathBuf> {
    let custom = config.custom_saves_folder.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        if create_if_missing {
            let _ = fs::create_dir_all(&p);
        }
        if p.is_dir() {
            return Some(p);
        }
    }

    let local = local_app_data_root();
    let mut data_candidates: Vec<PathBuf> = Vec::new();
    match config.selected_runner_id.as_str() {
        "vodka" => {
            if let Some(vh) = vodka_home_dir(app, config) {
                data_candidates.push(vh.join("data"));
            }
            if let Some(ref l) = local {
                data_candidates.push(l.join("larp").join("data"));
                data_candidates.push(l.join("victory").join("data"));
            }
        }
        "darner" => {
            if let Some(ref l) = local {
                data_candidates.push(l.join("darner").join("data"));
                data_candidates.push(l.join("victory").join("data"));
            }
        }
        _ => {
            if let Some(ref l) = local {
                data_candidates.push(l.join("victory").join("data"));
                data_candidates.push(l.join("larp").join("data"));
                data_candidates.push(l.join("darner").join("data"));
            }
        }
    }

    for data_dir in &data_candidates {
        if let Some(found) = find_saves_in_data(data_dir) {
            return Some(found);
        }
    }

    if create_if_missing {
        let base_data = data_candidates.into_iter().next()?;
        let fallback = base_data.join("default").join("saves");
        if fs::create_dir_all(&fallback).is_ok() {
            return Some(fallback);
        }
    }

    None
}

fn resolve_mods_folder(
    app: &AppHandle,
    config: &Gta6Config,
    create_if_missing: bool,
) -> Option<PathBuf> {
    let custom = config.custom_mods_folder.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        if create_if_missing {
            let _ = fs::create_dir_all(&p);
        }
        if p.is_dir() {
            return Some(p);
        }
    }

    let local = local_app_data_root();
    let mut candidates: Vec<PathBuf> = Vec::new();
    match config.selected_runner_id.as_str() {
        "vodka" => {
            if let Some(vh) = vodka_home_dir(app, config) {
                candidates.push(vh.join("mods"));
            }
            if let Some(ref l) = local {
                candidates.push(l.join("larp").join("mods"));
                candidates.push(l.join("victory").join("mods"));
            }
        }
        "darner" => {
            if let Some(ref l) = local {
                candidates.push(l.join("darner").join("mods"));
                candidates.push(l.join("victory").join("mods"));
            }
        }
        _ => {
            if let Some(ref l) = local {
                candidates.push(l.join("victory").join("mods"));
                candidates.push(l.join("larp").join("mods"));
            }
        }
    }

    let game_folder = config.game_folder.trim();
    if !game_folder.is_empty() {
        candidates.push(PathBuf::from(game_folder).join("mods"));
    }

    for c in &candidates {
        if c.is_dir() {
            return Some(c.clone());
        }
    }

    if create_if_missing {
        if let Some(first) = candidates.into_iter().next() {
            if fs::create_dir_all(&first).is_ok() {
                return Some(first);
            }
        }
    }

    None
}

fn list_folder_entries(folder: Option<&Path>) -> Vec<Gta6FileEntry> {
    let Some(dir) = folder.filter(|d| d.is_dir()) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = entry.metadata().ok();
        let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        out.push(Gta6FileEntry {
            name,
            path: path.to_string_lossy().into_owned(),
            size,
            is_dir,
        });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

fn check_is_running() -> bool {
    let Ok(mut guard) = running_process().lock() else {
        return false;
    };
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => {
                *guard = None;
                false
            }
            Ok(None) => true,
        }
    } else {
        false
    }
}

pub fn substitute_launch_args(template: &str, game_exe: &str) -> Vec<String> {
    let replaced = template.replace("{gameExe}", game_exe);
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;

    for ch in replaced.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    args.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        args.push(current);
    }
    args
}

fn safe_relative_zip_path(raw: &str) -> Option<PathBuf> {
    let clean = raw.replace('\\', "/");
    let path = Path::new(&clean);
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(part) => out.push(part),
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

fn extract_zip_bytes(
    bytes: &[u8],
    dest_dir: &Path,
    strip_top_dir: Option<&str>,
) -> Result<usize, String> {
    fs::create_dir_all(dest_dir).map_err(|e| format!("Failed creating target folder: {e}"))?;
    let reader = std::io::Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| format!("Invalid ZIP archive: {e}"))?;
    let mut count = 0usize;

    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| format!("Failed reading ZIP entry: {e}"))?;
        let Ok(entry_name) = file.name().map(|s| s.into_owned()) else {
            continue;
        };
        let Some(mut rel_path) = safe_relative_zip_path(&entry_name) else {
            continue;
        };
        if let Some(prefix) = strip_top_dir {
            if let Ok(stripped) = rel_path.strip_prefix(prefix) {
                rel_path = stripped.to_path_buf();
            } else {
                let first = rel_path.components().next().and_then(|c| match c {
                    Component::Normal(s) => s.to_str(),
                    _ => None,
                });
                if first.is_some_and(|s| s.eq_ignore_ascii_case(prefix)) {
                    rel_path = rel_path.components().skip(1).collect();
                }
            }
            if rel_path.as_os_str().is_empty() {
                continue;
            }
        }
        let out_path = dest_dir.join(rel_path);
        if file.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("Failed creating folder: {e}"))?;
            continue;
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed creating parent folder: {e}"))?;
        }
        let mut buf = Vec::new();
        file.read_to_end(&mut buf)
            .map_err(|e| format!("Failed extracting {entry_name}: {e}"))?;
        fs::write(&out_path, buf).map_err(|e| format!("Failed writing {}: {e}", out_path.display()))?;
        count += 1;
    }

    Ok(count)
}

fn mod_dirs_for_config(app: &AppHandle, config: &Gta6Config) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if !dirs.iter().any(|existing: &PathBuf| existing.eq(&p)) {
            dirs.push(p);
        }
    };
    if let Some(p) = resolve_mods_folder(app, config, false) {
        push_unique(p);
    }
    if let Some(vh) = vodka_home_dir(app, config) {
        push_unique(vh.join("mods"));
    }
    if let Some(local) = local_app_data_root() {
        push_unique(local.join("victory").join("mods"));
        push_unique(local.join("larp").join("mods"));
        push_unique(local.join("darner").join("mods"));
    }
    let game_folder = config.game_folder.trim();
    if !game_folder.is_empty() {
        push_unique(PathBuf::from(game_folder).join("mods"));
    }
    dirs
}

fn temporarily_disable_mods_folders(app: &AppHandle, config: &Gta6Config) {
    for mods_dir in mod_dirs_for_config(app, config) {
        let disabled = mods_dir.with_file_name("mods.disabled_by_deadstream");
        if mods_dir.is_dir() && !disabled.exists() {
            let _ = fs::rename(&mods_dir, &disabled);
        }
    }
}

fn restore_disabled_mods_folders(app: &AppHandle, config: &Gta6Config) {
    for mods_dir in mod_dirs_for_config(app, config) {
        let disabled = mods_dir.with_file_name("mods.disabled_by_deadstream");
        if disabled.is_dir() && !mods_dir.exists() {
            let _ = fs::rename(&disabled, &mods_dir);
        }
    }
}

static ACTIVE_RUNNER_INSTALL: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

struct ActiveInstallGuard;
impl Drop for ActiveInstallGuard {
    fn drop(&mut self) {
        ACTIVE_RUNNER_INSTALL.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

fn cleanup_failed_runner_install(app: &AppHandle, runner_id: &str) {
    let src_dir = runner_source_dir(app, runner_id);
    if src_dir.is_dir() {
        let _ = fs::remove_dir_all(&src_dir);
    }
    let mut cfg = load_config(app);
    cfg.runner_exe_overrides.remove(runner_id);
    if cfg.installing_runner_id.as_deref() == Some(runner_id) {
        cfg.installing_runner_id = None;
    }
    if let Some(custom) = cfg.custom_runners.iter_mut().find(|r| r.id == runner_id) {
        custom.exe_path.clear();
    }
    let _ = save_config_to_disk(app, &cfg);
}

fn build_state_with_interrupted(
    app: &AppHandle,
    interrupted_install_runner: Option<String>,
) -> Gta6State {
    let config = load_config(app);
    let is_running = check_is_running();
    if !is_running {
        restore_disabled_mods_folders(app, &config);
    }
    let runners = build_runner_list(app, &config);
    let game_exe_valid = !config.game_exe.trim().is_empty() && Path::new(config.game_exe.trim()).is_file();
    let active_runner_ready = runners
        .iter()
        .any(|r| r.id == config.selected_runner_id && r.is_installed);
    let is_setup_complete = game_exe_valid && active_runner_ready;
    let saves_folder = resolve_saves_folder(app, &config, false);
    let mods_folder = resolve_mods_folder(app, &config, false);

    Gta6State {
        save_files: list_folder_entries(saves_folder.as_deref()),
        mod_files: list_folder_entries(mods_folder.as_deref()),
        saves_folder: saves_folder.map(|p| p.to_string_lossy().into_owned()),
        mods_folder: mods_folder.map(|p| p.to_string_lossy().into_owned()),
        config,
        runners,
        is_setup_complete,
        is_running,
        interrupted_install_runner,
    }
}

fn build_state(app: &AppHandle) -> Gta6State {
    build_state_with_interrupted(app, None)
}

#[tauri::command]
pub async fn gta6_get_state(app: AppHandle) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut interrupted_name = None;
        if !ACTIVE_RUNNER_INSTALL.load(std::sync::atomic::Ordering::SeqCst) {
            let cfg = load_config(&app);
            if let Some(ref interrupted_id) = cfg.installing_runner_id {
                if !interrupted_id.trim().is_empty() {
                    let runners = build_runner_list(&app, &cfg);
                    let display_name = runners
                        .iter()
                        .find(|r| r.id == *interrupted_id)
                        .map(|r| r.name.clone())
                        .unwrap_or_else(|| interrupted_id.clone());
                    cleanup_failed_runner_install(&app, interrupted_id);
                    emit_log(
                        &app,
                        "warn",
                        format!("Cleaned up interrupted installation for {display_name}."),
                    );
                    interrupted_name = Some(display_name);
                }
            }
        }
        build_state_with_interrupted(&app, interrupted_name)
    })
    .await
    .map_err(|e| format!("Failed reading GTA VI state: {e}"))
}

#[tauri::command]
pub async fn gta6_save_config(app: AppHandle, config: Gta6Config) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_config_to_disk(&app, &config)?;
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Failed saving GTA VI config: {e}"))?
}

#[tauri::command]
pub async fn gta6_link_runner_exe(
    app: AppHandle,
    runner_id: String,
    exe_path: String,
) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = exe_path.trim().to_owned();
        if !Path::new(&trimmed).is_file() {
            return Err("Selected runner executable does not exist.".to_owned());
        }
        let mut config = load_config(&app);
        if let Some(custom) = config.custom_runners.iter_mut().find(|r| r.id == runner_id) {
            custom.exe_path = trimmed.clone();
        }
        config.runner_exe_overrides.insert(runner_id.clone(), trimmed);
        config.selected_runner_id = runner_id;
        save_config_to_disk(&app, &config)?;
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Failed linking runner executable: {e}"))?
}

fn refresh_process_path() {
    #[cfg(windows)]
    {
        let mut extra_dirs: Vec<String> = Vec::new();
        if let Some(cargo_home) = std::env::var_os("CARGO_HOME") {
            extra_dirs.push(PathBuf::from(cargo_home).join("bin").to_string_lossy().into_owned());
        } else if let Some(profile) = std::env::var_os("USERPROFILE") {
            extra_dirs.push(
                PathBuf::from(profile)
                    .join(".cargo")
                    .join("bin")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            let pf_path = PathBuf::from(pf);
            extra_dirs.push(pf_path.join("Git").join("cmd").to_string_lossy().into_owned());
            extra_dirs.push(pf_path.join("PowerShell").join("7").to_string_lossy().into_owned());
        }
        let current = std::env::var("PATH").unwrap_or_default();
        let mut parts: Vec<String> = current
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect();
        for dir in extra_dirs {
            if Path::new(&dir).is_dir() && !parts.iter().any(|p| p.eq_ignore_ascii_case(&dir)) {
                parts.insert(0, dir);
            }
        }
        std::env::set_var("PATH", parts.join(";"));
    }
}

fn command_exists(cmd: &str) -> bool {
    refresh_process_path();
    let mut c = Command::new(cmd);
    c.arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    c.status().is_ok_and(|s| s.success())
}

fn has_vc_build_tools() -> bool {
    #[cfg(windows)]
    {
        let pf86 = std::env::var_os("ProgramFiles(x86)")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("C:\\Program Files (x86)"));
        let vswhere = pf86
            .join("Microsoft Visual Studio")
            .join("Installer")
            .join("vswhere.exe");
        if !vswhere.is_file() {
            return false;
        }
        for args in [
            vec![
                "-products",
                "*",
                "-requires",
                "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
                "-property",
                "installationPath",
            ],
            vec!["-products", "*", "-find", "**\\cl.exe"],
        ] {
            let mut cmd = Command::new(&vswhere);
            cmd.args(&args).creation_flags(CREATE_NO_WINDOW);
            if let Ok(out) = cmd.output() {
                if out.status.success() && !String::from_utf8_lossy(&out.stdout).trim().is_empty() {
                    return true;
                }
            }
        }
        false
    }
    #[cfg(not(windows))]
    {
        true
    }
}

fn install_winget_package(
    app: &AppHandle,
    package_id: &str,
    label: &str,
    override_args: Option<&str>,
) -> Result<(), String> {
    if !command_exists("winget") {
        return Err(format!(
            "{label} is missing and winget is not available. Please install {label} manually or use Browse .exe."
        ));
    }
    emit_log(app, "info", format!("Installing {label} via winget..."));
    let mut cmd = Command::new("winget");
    cmd.args([
        "install",
        "--id",
        package_id,
        "-e",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--silent",
    ]);
    if let Some(extra) = override_args {
        cmd.args(["--override", extra]);
    }
    run_logged_cmd(app, cmd, &format!("winget install {package_id}"))?;
    refresh_process_path();
    Ok(())
}

fn ensure_build_toolchain(
    app: &AppHandle,
    runner_id: &str,
    need_pwsh: bool,
) -> Result<(), String> {
    emit_runner_progress(
        app,
        runner_id,
        "Checking build tools...",
        5,
        "Verifying Git, Rust, and Visual Studio C++ Build Tools",
    );
    if !command_exists("git") {
        emit_runner_progress(app, runner_id, "Installing Git...", 10, "Running winget install Git.Git");
        install_winget_package(app, "Git.Git", "Git", None)?;
    }
    if !has_vc_build_tools() {
        emit_runner_progress(
            app,
            runner_id,
            "Installing C++ Build Tools...",
            15,
            "Installing Visual Studio C++ Build Tools (first-time setup may take a few minutes)",
        );
        install_winget_package(
            app,
            "Microsoft.VisualStudio.2022.BuildTools",
            "Visual Studio C++ Build Tools",
            Some("--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"),
        )?;
    }
    if !command_exists("cargo") {
        emit_runner_progress(app, runner_id, "Installing Rust...", 22, "Installing Rust (rustup) via winget");
        install_winget_package(app, "Rustlang.Rustup", "Rust (rustup)", None)?;
        if command_exists("rustup") {
            let mut tc = Command::new("rustup");
            tc.args([
                "toolchain",
                "install",
                "stable-x86_64-pc-windows-msvc",
                "--profile",
                "minimal",
            ]);
            let _ = run_logged_cmd(app, tc, "rustup toolchain install stable-x86_64-pc-windows-msvc");
        }
    }
    if need_pwsh && !command_exists("pwsh") {
        emit_runner_progress(app, runner_id, "Installing PowerShell 7...", 28, "Running winget install Microsoft.PowerShell");
        install_winget_package(app, "Microsoft.PowerShell", "PowerShell 7", None)?;
    }
    if !command_exists("git") || !command_exists("cargo") || (need_pwsh && !command_exists("pwsh")) {
        return Err("Build toolchain installation finished, but tools are not on PATH yet. Please restart DeadStream or use Browse .exe.".to_owned());
    }
    Ok(())
}

fn run_logged_cmd(app: &AppHandle, cmd: Command, label: &str) -> Result<(), String> {
    run_logged_cmd_with_progress(app, cmd, label, None)
}

fn run_logged_cmd_with_progress(
    app: &AppHandle,
    mut cmd: Command,
    label: &str,
    progress: Option<(&str, &str, u8, u8)>,
) -> Result<(), String> {
    emit_log(app, "info", format!("> {label}"));
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start '{label}': {e}"))?;

    let progress_counter = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let progress_cfg = progress.map(|(rid, stage, min_p, max_p)| {
        (rid.to_owned(), stage.to_owned(), min_p, max_p)
    });

    let stdout_thread = child.stdout.take().map(|out| {
        let app_c = app.clone();
        let p_cfg = progress_cfg.clone();
        let p_cnt = progress_counter.clone();
        thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    if let Some((ref rid, ref stage, min_p, max_p)) = p_cfg {
                        let n = p_cnt.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let span = (max_p.saturating_sub(min_p)) as usize;
                        let pct = min_p + (n.min(span) as u8);
                        emit_runner_progress(&app_c, rid, stage, pct, trimmed);
                    }
                    emit_log(&app_c, "info", line);
                }
            }
        })
    });

    let stderr_thread = child.stderr.take().map(|err| {
        let app_c = app.clone();
        let p_cfg = progress_cfg;
        let p_cnt = progress_counter;
        thread::spawn(move || {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    if let Some((ref rid, ref stage, min_p, max_p)) = p_cfg {
                        let n = p_cnt.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let span = (max_p.saturating_sub(min_p)) as usize;
                        let pct = min_p + (n.min(span) as u8);
                        emit_runner_progress(&app_c, rid, stage, pct, trimmed);
                    }
                    emit_log(&app_c, "warn", line);
                }
            }
        })
    });

    let status = child.wait().map_err(|e| format!("'{label}' failed: {e}"))?;
    if let Some(t) = stdout_thread {
        let _ = t.join();
    }
    if let Some(t) = stderr_thread {
        let _ = t.join();
    }
    if !status.success() {
        return Err(format!("'{label}' exited with code {}", status.code().unwrap_or(-1)));
    }
    Ok(())
}

#[tauri::command]
pub async fn gta6_setup_runner_from_repo(
    app: AppHandle,
    runner_id: String,
) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ACTIVE_RUNNER_INSTALL.store(true, std::sync::atomic::Ordering::SeqCst);
        let _guard = ActiveInstallGuard;

        {
            let mut cfg = load_config(&app);
            cfg.installing_runner_id = Some(runner_id.clone());
            save_config_to_disk(&app, &cfg)?;
        }

        let setup_result: Result<(), String> = (|| {
            ensure_build_toolchain(&app, &runner_id, runner_id == "victory-bogdy")?;

            let config = load_config(&app);
            let runners = build_runner_list(&app, &config);
            let runner = runners
                .into_iter()
                .find(|r| r.id == runner_id)
                .ok_or_else(|| "Selected runner was not found.".to_owned())?;

            if runner.git_url.trim().is_empty() {
                return Err("This runner does not have a source repository URL. Use Browse .exe to link it.".to_owned());
            }

            emit_runner_progress(
                &app,
                &runner_id,
                "Downloading source...",
                35,
                format!("Fetching {} from repository...", runner.name),
            );
            let src_dir = runner_source_dir(&app, &runner_id);
            if src_dir.join(".git").is_dir() {
                let mut pull = Command::new("git");
                pull.current_dir(&src_dir).args(["pull", "--ff-only"]);
                run_logged_cmd_with_progress(
                    &app,
                    pull,
                    "git pull --ff-only",
                    Some((&runner_id, "Updating source...", 35, 48)),
                )?;
            } else {
                if let Some(parent) = src_dir.parent() {
                    fs::create_dir_all(parent).map_err(|e| format!("Failed creating runners folder: {e}"))?;
                }
                let mut clone = Command::new("git");
                clone.args(["clone", "--depth", "1"]);
                if !runner.branch.trim().is_empty() {
                    clone.args(["--branch", runner.branch.trim()]);
                }
                clone.arg(runner.git_url.trim()).arg(&src_dir);
                run_logged_cmd_with_progress(
                    &app,
                    clone,
                    &format!("git clone {}", runner.name),
                    Some((&runner_id, "Cloning repository...", 35, 48)),
                )?;
            }

            emit_runner_progress(
                &app,
                &runner_id,
                "Building runner...",
                50,
                "Compiling release binary (first build takes 2-5 min)...",
            );
            match runner_id.as_str() {
                "victory-sandbar" => {
                    let mut build = Command::new("cargo");
                    build
                        .current_dir(&src_dir)
                        .args(["build", "--release", "--locked", "-p", "victory"]);
                    run_logged_cmd_with_progress(
                        &app,
                        build,
                        "cargo build --release -p victory",
                        Some((&runner_id, "Building runner...", 50, 92)),
                    )?;
                }
                "victory-bogdy" => {
                    if !command_exists("pwsh") {
                        return Err("PowerShell 7 (pwsh) is required to run VIctory-bogdy's build script.".to_owned());
                    }
                    let mut build = Command::new("pwsh");
                    build.current_dir(&src_dir).args([
                        "-NoProfile",
                        "-ExecutionPolicy",
                        "Bypass",
                        "-File",
                        "./scripts/BUILD_AMD.ps1",
                        "-CpuTarget",
                        "generic",
                    ]);
                    run_logged_cmd_with_progress(
                        &app,
                        build,
                        "pwsh ./scripts/BUILD_AMD.ps1",
                        Some((&runner_id, "Building runner...", 50, 92)),
                    )?;
                }
                "vodka" => {
                    let mut build = Command::new("cargo");
                    build
                        .current_dir(&src_dir)
                        .env("RUSTFLAGS", "-C target-cpu=x86-64-v3")
                        .args(["build", "--release", "--locked", "-p", "larp"]);
                    run_logged_cmd_with_progress(
                        &app,
                        build,
                        "cargo build --release -p larp",
                        Some((&runner_id, "Building runner...", 50, 88)),
                    )?;
                    let shader_src = src_dir.join("target").join("shader-replace");
                    if shader_src.is_dir() {
                        let shader_dst = src_dir.join("target").join("release").join("shader-replace");
                        let _ = copy_dir_recursive(&shader_src, &shader_dst);
                    }
                    let script_path = src_dir.join("scripts").join("get-runtimes.ps1");
                    if script_path.is_file() {
                        emit_runner_progress(
                            &app,
                            &runner_id,
                            "Installing runtime DLLs...",
                            90,
                            "Downloading Vodka upscaler & D3D12 runtime DLLs...",
                        );
                        let dest_dir = src_dir.join("target").join("release");
                        let _ = fs::create_dir_all(&dest_dir);
                        let ps = build_get_runtimes_ps_command(
                            &src_dir,
                            &dest_dir,
                            &[
                                "D3D12", "DLSS", "DLSSRR", "DLSSINT8", "Streamline", "MFG", "FSR",
                                "XeSS", "SDL3",
                            ],
                        );
                        let _ = run_logged_cmd_with_progress(
                            &app,
                            ps,
                            "scripts/get-runtimes.ps1",
                            Some((&runner_id, "Installing runtime DLLs...", 90, 97)),
                        );
                    }
                }
                _ => {
                    let mut build = Command::new("cargo");
                    build.current_dir(&src_dir).args(["build", "--release", "--workspace"]);
                    run_logged_cmd_with_progress(
                        &app,
                        build,
                        "cargo build --release --workspace",
                        Some((&runner_id, "Building runner...", 50, 92)),
                    )?;
                }
            }

            emit_runner_progress(&app, &runner_id, "Finalizing...", 98, "Saving runner configuration...");
            let mut next_cfg = load_config(&app);
            next_cfg.installing_runner_id = None;
            next_cfg.selected_runner_id = runner_id.clone();
            if let Some(exe) = resolve_runner_exe(&app, &next_cfg, &runner_id) {
                let exe_str = exe.to_string_lossy().into_owned();
                if let Some(custom) = next_cfg.custom_runners.iter_mut().find(|r| r.id == runner_id) {
                    custom.exe_path = exe_str.clone();
                }
                next_cfg.runner_exe_overrides.insert(runner_id.clone(), exe_str);
            }
            save_config_to_disk(&app, &next_cfg)?;
            emit_runner_progress(&app, &runner_id, "Ready", 100, format!("{} is ready", runner.name));
            emit_log(&app, "info", format!("{} is ready.", runner.name));
            Ok(())
        })();

        if let Err(err) = setup_result {
            cleanup_failed_runner_install(&app, &runner_id);
            return Err(err);
        }

        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Runner setup task failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_uninstall_runner(
    app: AppHandle,
    runner_id: String,
    remove_custom: Option<bool>,
) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let src_dir = runner_source_dir(&app, &runner_id);
        if src_dir.is_dir() {
            let _ = fs::remove_dir_all(&src_dir);
        }
        let mut config = load_config(&app);
        config.runner_exe_overrides.remove(&runner_id);
        if remove_custom.unwrap_or(false) {
            config.custom_runners.retain(|r| r.id != runner_id);
        } else if let Some(custom) = config.custom_runners.iter_mut().find(|r| r.id == runner_id) {
            custom.exe_path.clear();
        }
        if config.selected_runner_id == runner_id {
            let runners = build_runner_list(&app, &config);
            config.selected_runner_id = runners
                .into_iter()
                .find(|r| r.is_installed && r.id != runner_id)
                .map(|r| r.id)
                .unwrap_or_default();
        }
        save_config_to_disk(&app, &config)?;
        emit_log(&app, "info", format!("Uninstalled runner '{runner_id}'."));
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Failed uninstalling runner: {e}"))?
}

#[tauri::command]
pub async fn gta6_launch_game(app: AppHandle) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if check_is_running() {
            return Err("GTA VI runner is already running.".to_owned());
        }

        let config = load_config(&app);
        let game_exe = config.game_exe.trim();
        if game_exe.is_empty() || !Path::new(game_exe).is_file() {
            return Err("Game executable (.exe) is not configured or missing.".to_owned());
        }
        if config.selected_runner_id.trim().is_empty() {
            return Err("No runner is selected.".to_owned());
        }

        let runner_exe = resolve_runner_exe(&app, &config, &config.selected_runner_id)
            .ok_or_else(|| "Selected runner executable was not found. Complete runner setup first.".to_owned())?;

        let runners = build_runner_list(&app, &config);
        let runner_info = runners.iter().find(|r| r.id == config.selected_runner_id);
        let template = if !config.launch_args.trim().is_empty() {
            config.launch_args.as_str()
        } else {
            runner_info
                .map(|r| r.launch_args.as_str())
                .unwrap_or("run \"{gameExe}\" --execute")
        };

        let args = substitute_launch_args(template, game_exe);
        let mut cmd = Command::new(&runner_exe);
        if let Some(parent) = runner_exe.parent() {
            cmd.current_dir(parent);
        }
        cmd.args(&args);

        restore_disabled_mods_folders(&app, &config);
        cmd.env("VICTORY_NO_WATCHDOG", "1");
        cmd.env("LARP_NO_MODS", if config.disable_mods { "1" } else { "0" });
        cmd.env("VICTORY_NO_MODS", if config.disable_mods { "1" } else { "0" });
        if config.disable_mods {
            temporarily_disable_mods_folders(&app, &config);
        }

        if config.selected_runner_id == "vodka" || config.selected_runner_id == "larpcity" {
            if !config.disable_mods {
                if let Some(mods_dir) = resolve_mods_folder(&app, &config, false) {
                    cmd.env("LARP_MODS_DIR", mods_dir);
                }
            }
            if let Some(vh) = vodka_home_dir(&app, &config) {
                cmd.env("LARP_DATA_DIR", vh.join("data"));
                cmd.env("LARP_CACHE_DIR", vh.join("cache"));
            }
        }

        if config.selected_runner_id == "vodka" {
            if let Some(runner_dir) = runner_exe.parent() {
                let mfg = runner_dir.join("mfg").join("MFGUnlocker.dll");
                if mfg.is_file() {
                    cmd.env("LARP_MFG_UNLOCKER", &mfg);
                }
                for (env_key, sub) in [
                    ("LARP_DLSS_PATH", "dlss"),
                    ("LARP_STREAMLINE_DIR", "streamline"),
                    ("LARP_FSR_PATH", "fsr"),
                    ("LARP_XESS_PATH", "xess"),
                ] {
                    let sub_dir = runner_dir.join(sub);
                    if sub_dir.is_dir() {
                        cmd.env(env_key, sub_dir);
                    }
                }
            }
        }

        if config.show_console {
            cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        } else {
            cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        emit_log(
            &app,
            "info",
            format!("Launching {} ({})...", runner_exe.display(), args.join(" ")),
        );

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed launching runner '{}': {e}", runner_exe.display()))?;

        if let Some(stdout) = child.stdout.take() {
            let app_c = app.clone();
            thread::spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    emit_log(&app_c, "info", line);
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let app_c = app.clone();
            thread::spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    emit_log(&app_c, "warn", line);
                }
            });
        }

        {
            let mut guard = running_process()
                .lock()
                .map_err(|_| "Process tracker unavailable.".to_owned())?;
            *guard = Some(child);
        }

        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Launch task failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_stop_game(app: AppHandle) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut guard) = running_process().lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
                emit_log(&app, "info", "Runner process stopped.");
            }
        }
        restore_disabled_mods_folders(&app, &load_config(&app));
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Stop task failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_list_community_saves() -> Result<Vec<String>, String> {
    let client = crate::installer::shared_http_client();
    let resp = client
        .get(COMMUNITY_SAVES_INDEX_URL)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Failed fetching community saves list: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Community saves returned HTTP {}", resp.status()));
    }
    resp.json::<Vec<String>>()
        .await
        .map_err(|e| format!("Failed parsing community saves list: {e}"))
}

#[tauri::command]
pub async fn gta6_install_community_save(
    app: AppHandle,
    file_name: String,
) -> Result<Gta6State, String> {
    let trimmed = file_name.trim().to_owned();
    if trimmed.is_empty() || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("Invalid community save filename.".to_owned());
    }
    let parsed_url = reqwest::Url::parse(&format!("{COMMUNITY_SAVES_BASE_URL}/{trimmed}"))
        .map_err(|e| format!("Invalid community save URL: {e}"))?;
    let url = parsed_url.to_string();

    let client = crate::installer::shared_http_client();
    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("Failed downloading save '{trimmed}': {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Failed downloading save '{trimmed}': HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading save archive: {e}"))?;

    tauri::async_runtime::spawn_blocking(move || {
        let config = load_config(&app);
        let saves_dir = resolve_saves_folder(&app, &config, true)
            .ok_or_else(|| "Could not determine GTA VI saves folder.".to_owned())?;
        let extracted = extract_zip_bytes(&bytes, &saves_dir, Some("saves"))?;
        emit_log(
            &app,
            "info",
            format!("Installed save '{trimmed}' ({extracted} file(s)) into {}", saves_dir.display()),
        );
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Save install failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_import_local_save(app: AppHandle) -> Result<Gta6State, String> {
    let picked = tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("Select Save ZIP or Save File")
            .pick_file()
    })
    .await
    .map_err(|e| format!("File picker failed: {e}"))?;

    let Some(file_path) = picked else {
        return gta6_get_state(app).await;
    };

    tauri::async_runtime::spawn_blocking(move || {
        let config = load_config(&app);
        let saves_dir = resolve_saves_folder(&app, &config, true)
            .ok_or_else(|| "Could not determine GTA VI saves folder.".to_owned())?;

        if file_path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
        {
            let bytes = fs::read(&file_path).map_err(|e| format!("Failed reading ZIP: {e}"))?;
            let count = extract_zip_bytes(&bytes, &saves_dir, Some("saves"))?;
            emit_log(&app, "info", format!("Imported {count} save file(s) from {}", file_path.display()));
        } else if let Some(name) = file_path.file_name() {
            let dest = saves_dir.join(name);
            fs::copy(&file_path, &dest).map_err(|e| format!("Failed copying save file: {e}"))?;
            emit_log(&app, "info", format!("Imported save file {}", dest.display()));
        }
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Save import failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_import_mod(app: AppHandle) -> Result<Gta6State, String> {
    let picked = tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("Select Mod (.zip, .asi, .dll)")
            .add_filter("Mod files", &["zip", "asi", "dll"])
            .pick_file()
    })
    .await
    .map_err(|e| format!("File picker failed: {e}"))?;

    let Some(file_path) = picked else {
        return gta6_get_state(app).await;
    };

    tauri::async_runtime::spawn_blocking(move || {
        let config = load_config(&app);
        let mods_dir = resolve_mods_folder(&app, &config, true)
            .ok_or_else(|| "Could not determine GTA VI mods folder.".to_owned())?;

        if file_path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
        {
            let bytes = fs::read(&file_path).map_err(|e| format!("Failed reading mod ZIP: {e}"))?;
            let count = extract_zip_bytes(&bytes, &mods_dir, Some("mods"))?;
            emit_log(&app, "info", format!("Extracted {count} mod file(s) into {}", mods_dir.display()));
        } else if let Some(name) = file_path.file_name() {
            let dest = mods_dir.join(name);
            fs::copy(&file_path, &dest).map_err(|e| format!("Failed copying mod file: {e}"))?;
            emit_log(&app, "info", format!("Added mod {}", dest.display()));
        }
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Mod import failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_delete_mod(app: AppHandle, path: String) -> Result<Gta6State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = load_config(&app);
        let mods_dir = resolve_mods_folder(&app, &config, false)
            .ok_or_else(|| "Mods folder does not exist.".to_owned())?;
        let target = PathBuf::from(&path);
        let canon_mods = fs::canonicalize(&mods_dir).map_err(|e| format!("Invalid mods folder: {e}"))?;
        let canon_target = fs::canonicalize(&target).map_err(|e| format!("Mod not found: {e}"))?;
        if !canon_target.starts_with(&canon_mods) || canon_target == canon_mods {
            return Err("Refusing to remove file outside the mods folder.".to_owned());
        }
        if canon_target.is_dir() {
            fs::remove_dir_all(&canon_target).map_err(|e| format!("Failed deleting mod folder: {e}"))?;
        } else {
            fs::remove_file(&canon_target).map_err(|e| format!("Failed deleting mod file: {e}"))?;
        }
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Delete mod failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_install_builtin_mod(app: AppHandle, mod_id: String) -> Result<Gta6State, String> {
    #[derive(Deserialize)]
    struct ReleaseAsset {
        name: String,
        browser_download_url: String,
    }
    #[derive(Deserialize)]
    struct ReleasePayload {
        #[serde(default)]
        tag_name: String,
        #[serde(default)]
        assets: Vec<ReleaseAsset>,
    }

    let client = crate::installer::shared_http_client();
    let (api_url, target_file, is_zip_mfg) = match mod_id.as_str() {
        "worldsmith" => (
            "https://git.gtahub.st/api/v1/repos/WorldSmith/WorldSmithTrainerVI/releases/latest",
            "worldsmith.dll",
            false,
        ),
        "mfg-unlocker" => (
            "https://api.github.com/repos/dashdogy/MFG-Unlocker/releases/latest",
            "MFGUnlocker.dll",
            true,
        ),
        _ => return Err("Unknown built-in mod.".to_owned()),
    };

    let resp = client
        .get(api_url)
        .header("User-Agent", "DeadStream")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("Failed checking {target_file} release: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Failed checking {target_file} release: HTTP {}",
            resp.status()
        ));
    }
    let release: ReleasePayload = resp
        .json()
        .await
        .map_err(|e| format!("Failed parsing {target_file} release: {e}"))?;

    let asset = if is_zip_mfg {
        release.assets.into_iter().find(|a| {
            let lower = a.name.to_ascii_lowercase();
            lower.starts_with("mfgunlocker") && lower.ends_with(".zip")
        })
    } else {
        release
            .assets
            .into_iter()
            .find(|a| a.name.eq_ignore_ascii_case("worldsmith.dll"))
    }
    .ok_or_else(|| format!("Latest release did not include {target_file}."))?;

    let dl = client
        .get(&asset.browser_download_url)
        .header("User-Agent", "DeadStream")
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("Failed downloading {target_file}: {e}"))?;
    if !dl.status().is_success() {
        return Err(format!(
            "Failed downloading {target_file}: HTTP {}",
            dl.status()
        ));
    }
    let bytes = dl
        .bytes()
        .await
        .map_err(|e| format!("Failed reading {target_file} download: {e}"))?;

    let tag = release.tag_name;
    tauri::async_runtime::spawn_blocking(move || {
        let config = load_config(&app);
        let mods_dir = resolve_mods_folder(&app, &config, true)
            .ok_or_else(|| "Could not determine GTA VI mods folder.".to_owned())?;
        fs::create_dir_all(&mods_dir)
            .map_err(|e| format!("Failed creating mods folder: {e}"))?;

        let dest = mods_dir.join(target_file);
        if is_zip_mfg {
            let reader = std::io::Cursor::new(&bytes);
            let mut archive = zip::ZipArchive::new(reader)
                .map_err(|e| format!("Invalid MFGUnlocker archive: {e}"))?;
            let mut extracted = false;
            for i in 0..archive.len() {
                let mut file = archive
                    .by_index(i)
                    .map_err(|e| format!("Failed reading archive entry: {e}"))?;
                if file.is_dir() {
                    continue;
                }
                let Ok(entry_name) = file.name() else {
                    continue;
                };
                if entry_name
                    .rsplit(['/', '\\'])
                    .next()
                    .is_some_and(|n| n.eq_ignore_ascii_case("MFGUnlocker.dll"))
                {
                    let mut buf = Vec::new();
                    file.read_to_end(&mut buf)
                        .map_err(|e| format!("Failed reading MFGUnlocker.dll: {e}"))?;
                    fs::write(&dest, buf)
                        .map_err(|e| format!("Failed writing MFGUnlocker.dll: {e}"))?;
                    extracted = true;
                    break;
                }
            }
            if !extracted {
                return Err("MFGUnlocker.dll was not found inside the release archive.".to_owned());
            }
        } else {
            fs::write(&dest, &bytes)
                .map_err(|e| format!("Failed writing {target_file}: {e}"))?;
        }

        emit_log(
            &app,
            "info",
            format!(
                "Installed {target_file}{} into {}",
                if tag.is_empty() { String::new() } else { format!(" ({tag})") },
                mods_dir.display()
            ),
        );
        Ok(build_state(&app))
    })
    .await
    .map_err(|e| format!("Mod install failed: {e}"))?
}

#[tauri::command]
pub async fn gta6_open_folder(app: AppHandle, kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = load_config(&app);
        let target = match kind.as_str() {
            "saves" => resolve_saves_folder(&app, &config, true),
            "mods" => resolve_mods_folder(&app, &config, true),
            "game" => {
                let p = PathBuf::from(config.game_folder.trim());
                p.is_dir().then_some(p)
            }
            "runner" => resolve_runner_exe(&app, &config, &config.selected_runner_id)
                .and_then(|exe| exe.parent().map(Path::to_path_buf)),
            _ => None,
        }
        .ok_or_else(|| format!("The {kind} folder is not available yet."))?;

        #[cfg(windows)]
        {
            Command::new("explorer")
                .arg(&target)
                .spawn()
                .map_err(|e| format!("Failed opening Explorer: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Open folder failed: {e}"))?
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VodkaRuntimeItem {
    pub key: String,
    pub label: String,
    pub marker: String,
    pub installed: bool,
}

const VODKA_RUNTIME_COMPONENTS: &[(&str, &str, &str)] = &[
    ("D3D12", "Direct3D 12 Agility SDK", "D3D12\\D3D12Core.dll"),
    ("SDL3", "SDL3", "SDL3.dll"),
    ("DLSS", "NVIDIA DLSS", "dlss\\nvngx_dlss.dll"),
    ("DLSSRR", "NVIDIA DLSS Ray Reconstruction", "dlss\\nvngx_dlssd.dll"),
    ("DLSSINT8", "DLSS INT8 Accelerator", "dlss-int8\\dlssg_sm86.dll"),
    ("Streamline", "NVIDIA Streamline", "streamline\\sl.interposer.dll"),
    ("MFG", "Universal MFG-Unlocker", "mfg\\MFGUnlocker.dll"),
    ("FSR", "AMD FidelityFX (FSR)", "fsr\\amd_fidelityfx_loader_dx12.dll"),
    ("XeSS", "Intel XeSS", "xess\\libxess.dll"),
];

fn build_get_runtimes_ps_command(
    src_dir: &Path,
    dest_dir: &Path,
    components: &[&str],
) -> Command {
    let dest_escaped = dest_dir.to_string_lossy().replace('\'', "''");
    let comps_escaped = components
        .iter()
        .map(|c| format!("'{}'", c.replace('\'', "''")))
        .collect::<Vec<_>>()
        .join(",");
    let ps_cmd = format!(
        "& './scripts/get-runtimes.ps1' -Destination '{dest_escaped}' -Components @({comps_escaped})"
    );
    let mut ps = Command::new("powershell.exe");
    ps.current_dir(src_dir)
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_cmd]);
    ps
}

fn vodka_runtime_base_dir(app: &AppHandle, config: &Gta6Config) -> PathBuf {
    if let Some(exe) = resolve_runner_exe(app, config, "vodka") {
        if let Some(parent) = exe.parent() {
            return parent.to_path_buf();
        }
    }
    runner_source_dir(app, "vodka").join("target").join("release")
}

fn build_vodka_runtime_status(base_dir: &Path) -> Vec<VodkaRuntimeItem> {
    VODKA_RUNTIME_COMPONENTS
        .iter()
        .map(|(key, label, marker)| {
            let marker_path = marker
                .split('\\')
                .fold(base_dir.to_path_buf(), |acc, seg| acc.join(seg));
            VodkaRuntimeItem {
                key: (*key).to_owned(),
                label: (*label).to_owned(),
                marker: (*marker).to_owned(),
                installed: marker_path.is_file(),
            }
        })
        .collect()
}

#[tauri::command]
pub async fn gta6_get_vodka_runtime_status(app: AppHandle) -> Result<Vec<VodkaRuntimeItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = load_config(&app);
        let base_dir = vodka_runtime_base_dir(&app, &config);
        build_vodka_runtime_status(&base_dir)
    })
    .await
    .map_err(|e| format!("Failed checking Vodka runtimes: {e}"))
}

#[tauri::command]
pub async fn gta6_install_vodka_runtimes(
    app: AppHandle,
    components: Option<Vec<String>>,
) -> Result<Vec<VodkaRuntimeItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !command_exists("git") {
            install_winget_package(&app, "Git.Git", "Git", None)?;
        }
        let src_dir = runner_source_dir(&app, "vodka");
        let script_path = src_dir.join("scripts").join("get-runtimes.ps1");
        if !script_path.is_file() {
            if src_dir.join(".git").is_dir() {
                let mut pull = Command::new("git");
                pull.current_dir(&src_dir).args(["pull", "--ff-only"]);
                run_logged_cmd(&app, pull, "git pull --ff-only (vodka)")?;
            } else {
                if let Some(parent) = src_dir.parent() {
                    fs::create_dir_all(parent).map_err(|e| format!("Failed creating vodka folder: {e}"))?;
                }
                let mut clone = Command::new("git");
                clone.args(["clone", "--depth", "1", "https://github.com/skuza-oss/vodka"]).arg(&src_dir);
                run_logged_cmd(&app, clone, "git clone Vodka runtime scripts")?;
            }
        }
        if !script_path.is_file() {
            return Err("Could not find scripts/get-runtimes.ps1 in Vodka repository.".to_owned());
        }

        let config = load_config(&app);
        let out_dir = vodka_runtime_base_dir(&app, &config);
        fs::create_dir_all(&out_dir).map_err(|e| format!("Failed creating runtime target folder: {e}"))?;

        let owned_list = components.unwrap_or_default();
        let comp_refs: Vec<&str> = if owned_list.is_empty() {
            vec![
                "D3D12", "DLSS", "DLSSRR", "DLSSINT8", "Streamline", "MFG", "FSR", "XeSS", "SDL3",
            ]
        } else {
            owned_list.iter().map(String::as_str).collect()
        };

        let ps = build_get_runtimes_ps_command(&src_dir, &out_dir, &comp_refs);
        run_logged_cmd(&app, ps, "scripts/get-runtimes.ps1")?;

        let default_release_dir = src_dir.join("target").join("release");
        if default_release_dir != out_dir && default_release_dir.is_dir() {
            for (_, _, marker) in VODKA_RUNTIME_COMPONENTS {
                let first_seg = marker.split('\\').next().unwrap_or("");
                let src_item = default_release_dir.join(first_seg);
                let dst_item = out_dir.join(first_seg);
                if src_item.is_file() {
                    let _ = fs::copy(&src_item, &dst_item);
                } else if src_item.is_dir() {
                    let _ = fs::create_dir_all(&dst_item);
                    if let Ok(entries) = fs::read_dir(&src_item) {
                        for entry in entries.flatten() {
                            let p = entry.path();
                            if p.is_file() {
                                if let Some(name) = p.file_name() {
                                    let _ = fs::copy(&p, dst_item.join(name));
                                }
                            }
                        }
                    }
                }
            }
        }

        emit_log(&app, "info", "Vodka runtime DLLs updated.");
        Ok(build_vodka_runtime_status(&out_dir))
    })
    .await
    .map_err(|e| format!("Vodka runtime install failed: {e}"))?
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortwatchEntry {
    pub rank: usize,
    pub name: String,
    pub repo_url: String,
    pub score_text: String,
    pub score: f64,
    pub reached: String,
    pub fps_text: String,
    pub platform_text: String,
    pub gpu_text: String,
    pub report_url: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortwatchReport {
    pub updated_at: String,
    pub leader: Option<PortwatchEntry>,
    pub top3_average: f64,
    pub race: Vec<PortwatchEntry>,
}

fn parse_portwatch_report(json: &str) -> Result<PortwatchReport, String> {
    let root: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("Invalid Portwatch JSON: {e}"))?;
    let updated_at = root
        .get("updated")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();

    let mut ranked: Vec<(f64, i64, String, serde_json::Value)> = Vec::new();
    if let Some(builds) = root.get("builds").and_then(|v| v.as_object()) {
        for (key, b) in builds {
            let status = b.get("status").and_then(|v| v.as_str()).unwrap_or("");
            if !status.eq_ignore_ascii_case("testing") {
                continue;
            }
            let Some(score) = b
                .get("lab")
                .and_then(|l| l.get("score"))
                .and_then(|s| s.as_f64())
            else {
                continue;
            };
            let repo = b.get("repo").and_then(|v| v.as_str()).unwrap_or("");
            if !repo.is_empty()
                && RETIRED_PORTWATCH_REPOS
                    .iter()
                    .any(|r| r.eq_ignore_ascii_case(repo))
            {
                continue;
            }
            let evidence = b.get("withEvidence").and_then(|v| v.as_i64()).unwrap_or(0);
            if evidence < 10 {
                continue;
            }
            let testers = b.get("testers").and_then(|v| v.as_i64()).unwrap_or(0);
            ranked.push((score, testers, key.clone(), b.clone()));
        }
    }

    ranked.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.cmp(&a.1))
    });

    let race: Vec<PortwatchEntry> = ranked
        .into_iter()
        .enumerate()
        .map(|(idx, (score, _, key, b))| {
            let name = b
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&key)
                .to_owned();
            let repo = b.get("repo").and_then(|v| v.as_str()).unwrap_or("");
            let repo_url = if repo.is_empty() {
                String::new()
            } else if repo.starts_with("http") {
                repo.to_owned()
            } else {
                format!("https://github.com/{repo}")
            };
            let lab = b.get("lab");
            let reached = b
                .get("reached")
                .and_then(|v| v.as_str())
                .or_else(|| lab.and_then(|l| l.get("reached")).and_then(|v| v.as_str()))
                .unwrap_or("—")
                .to_owned();
            let fps_text = lab
                .and_then(|l| l.get("fps"))
                .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_f64().map(|n| format!("{n:.0} FPS"))))
                .unwrap_or_else(|| "—".to_owned());
            let platform_text = b
                .get("platform")
                .and_then(|v| v.as_str())
                .unwrap_or("Windows")
                .to_owned();
            let gpu_text = b
                .get("gpu")
                .and_then(|v| v.as_str())
                .unwrap_or("All")
                .to_owned();

            PortwatchEntry {
                rank: idx + 1,
                name,
                repo_url,
                score_text: format!("{score:.1}%"),
                score,
                reached,
                fps_text,
                platform_text,
                gpu_text,
                report_url: format!("https://portwatch-vi.xyz/lab/#report/{key}"),
            }
        })
        .collect();

    let top3_count = race.len().min(3);
    let top3_average = if top3_count > 0 {
        race[..top3_count].iter().map(|e| e.score).sum::<f64>() / top3_count as f64
    } else {
        0.0
    };

    Ok(PortwatchReport {
        updated_at,
        leader: race.first().cloned(),
        top3_average,
        race,
    })
}

#[tauri::command]
pub async fn gta6_fetch_portwatch() -> Result<PortwatchReport, String> {
    let client = crate::installer::shared_http_client();
    for url in PORTWATCH_URLS {
        if let Ok(resp) = client.get(*url).timeout(Duration::from_secs(12)).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    if let Ok(report) = parse_portwatch_report(&body) {
                        return Ok(report);
                    }
                }
            }
        }
    }
    Err("Could not fetch Portwatch VI progress data.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_substitute_launch_args_preserves_spaces() {
        let args = substitute_launch_args(
            "run \"{gameExe}\" --execute",
            "C:\\Games\\Grand Theft Auto VI\\game.exe",
        );
        assert_eq!(
            args,
            vec![
                "run",
                "C:\\Games\\Grand Theft Auto VI\\game.exe",
                "--execute",
            ]
        );
    }

    #[test]
    fn test_safe_relative_zip_path_blocks_traversal() {
        assert_eq!(
            safe_relative_zip_path("saves/slot1.dat"),
            Some(PathBuf::from("saves").join("slot1.dat"))
        );
        assert!(safe_relative_zip_path("../evil.dll").is_none());
        assert!(safe_relative_zip_path("C:/Windows/System32/cmd.exe").is_none());
    }

    #[test]
    fn test_parse_portwatch_report_filters_and_ranks() {
        let sample = r#"{
          "updated": "2026-12-12",
          "builds": {
            "retired": { "name": "Old", "status": "testing", "repo": "DexNom/VIctory", "withEvidence": 20, "testers": 5, "lab": { "score": 99.0 } },
            "low_ev": { "name": "Unverified", "status": "testing", "repo": "foo/bar", "withEvidence": 3, "testers": 2, "lab": { "score": 80.0 } },
            "vodka": { "name": "Vodka", "status": "testing", "repo": "skuza-oss/vodka", "withEvidence": 25, "testers": 12, "reached": "In-Game", "lab": { "score": 68.5, "fps": "35 FPS" } },
            "victory": { "name": "VIctory", "status": "testing", "repo": "SandBar-developer/VIctory-SandBar", "withEvidence": 15, "testers": 8, "reached": "Menu", "lab": { "score": 52.0 } }
          }
        }"#;
        let report = parse_portwatch_report(sample).unwrap();
        assert_eq!(report.race.len(), 2);
        assert_eq!(report.race[0].name, "Vodka");
        assert_eq!(report.race[0].rank, 1);
        assert!((report.top3_average - 60.25).abs() < 0.01);
    }
}
