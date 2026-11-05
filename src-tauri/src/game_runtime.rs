use crate::{child_object, discover_steam_root, library_roots, parse_vdf, scalar};
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

const DIRECT_LAUNCH_CHECK: Duration = Duration::from_millis(1_200);
const STEAM_LAUNCH_TIMEOUT: Duration = Duration::from_secs(45);

enum RunningGameProcess {
    Direct(Child),
    SteamFallback {
        executable: PathBuf,
        started_at: Instant,
        process_id: Option<u32>,
        steam_process: Option<Child>,
    },
}

static RUNNING_GAME_PROCESSES: OnceLock<Mutex<HashMap<u32, RunningGameProcess>>> = OnceLock::new();

fn running_processes() -> &'static Mutex<HashMap<u32, RunningGameProcess>> {
    RUNNING_GAME_PROCESSES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn launch_game_sync(
    app_id: u32,
    steam_folder: Option<String>,
    game_name: Option<String>,
    launch_options: Option<String>,
    custom_path: Option<String>,
) -> Result<(), String> {
    let game_directory = if let Some(path) = custom_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(path);
        if p.is_dir() {
            p
        } else if p.is_file() {
            p.parent().map(|p| p.to_path_buf()).unwrap_or(p)
        } else {
            return Err(format!("Direct game folder does not exist at '{}'.", path));
        }
    } else {
        if app_id == 0 {
            return Err("A valid Steam App ID is required to launch a game.".to_owned());
        }
        installed_game_directory(app_id, steam_folder.clone())?
    };
    let executable = find_game_executable(&game_directory, game_name.as_deref())?;
    let launch_arguments = launch_options
        .as_deref()
        .map(parse_launch_options)
        .transpose()?
        .unwrap_or_default();
    let mut processes = running_processes()
        .lock()
        .map_err(|_| "The game process registry is unavailable.".to_owned())?;

    if let Some(process) = processes.get_mut(&app_id) {
        if tracked_process_is_active(process, STEAM_LAUNCH_TIMEOUT)? {
            return Ok(());
        }
        processes.remove(&app_id);
    }

    let mut command = Command::new(&executable);
    configure_command(&mut command, &game_directory);
    command.args(&launch_arguments);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            let direct_error = format!(
                "Could not launch '{}' directly from the game folder: {error}",
                executable.display()
            );
            if custom_path.is_some() {
                return Err(direct_error);
            }
            let steam_process =
                spawn_steam_game(app_id, steam_folder.as_deref(), &launch_arguments).map_err(
                    |steam_error| format!("{direct_error} Steam fallback failed: {steam_error}"),
                )?;
            processes.insert(
                app_id,
                RunningGameProcess::SteamFallback {
                    executable,
                    started_at: Instant::now(),
                    process_id: None,
                    steam_process: Some(steam_process),
                },
            );
            return Ok(());
        }
    };

    let startup_deadline = Instant::now() + DIRECT_LAUNCH_CHECK;
    let mut fallback_reason = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                fallback_reason = Some(format!(
                    "The game executable exited during startup with status {status}."
                ));
                break;
            }
            Ok(None) => {}
            Err(error) => {
                fallback_reason = Some(format!(
                    "Could not inspect the directly launched game process: {error}"
                ));
                break;
            }
        }

        if direct_launch_reports_missing_steam(child.id()) {
            #[cfg(windows)]
            if let Err(error) = stop_windows_process_tree(&mut child) {
                let _ = child.kill();
                let _ = child.wait();
                fallback_reason = Some(format!(
                    "The game reported that Steam was not found, and its error dialog could not be closed: {error}"
                ));
                break;
            }
            #[cfg(not(windows))]
            {
                let _ = child.kill();
                let _ = child.wait();
            }
            fallback_reason = Some("The game reported that Steam was not found.".to_owned());
            break;
        }

        if Instant::now() >= startup_deadline {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }

    if let Some(reason) = fallback_reason {
        if custom_path.is_some() {
            return Err(reason);
        }
        let steam_process = spawn_steam_game(app_id, steam_folder.as_deref(), &launch_arguments)
            .map_err(|steam_error| format!("{reason} Steam fallback failed: {steam_error}"))?;
        processes.insert(
            app_id,
            RunningGameProcess::SteamFallback {
                executable,
                started_at: Instant::now(),
                process_id: None,
                steam_process: Some(steam_process),
            },
        );
    } else {
        processes.insert(app_id, RunningGameProcess::Direct(child));
    }
    Ok(())
}

pub fn stop_game_sync(app_id: u32) -> Result<(), String> {
    let mut processes = running_processes()
        .lock()
        .map_err(|_| "The game process registry is unavailable.".to_owned())?;
    let Some(process) = processes.get_mut(&app_id) else {
        return Err("DeadSteam has no running process for this game.".to_owned());
    };

    let wait_result = match process {
        RunningGameProcess::Direct(child) => {
            match child.try_wait() {
                Ok(Some(_)) => {
                    processes.remove(&app_id);
                    return Ok(());
                }
                Ok(None) => {}
                Err(error) => {
                    return Err(format!(
                        "Could not inspect the running game process: {error}"
                    ));
                }
            }

            #[cfg(windows)]
            stop_windows_process_tree(child)?;
            #[cfg(not(windows))]
            child
                .kill()
                .map_err(|error| format!("Could not stop the game process: {error}"))?;

            child
                .wait()
                .map(|_| ())
                .map_err(|error| format!("Could not wait for the game to stop: {error}"))
        }
        RunningGameProcess::SteamFallback {
            executable,
            process_id,
            ..
        } => {
            let target_pid = process_id.or_else(|| find_running_process_id_by_path(executable));
            let Some(target_pid) = target_pid else {
                return Err(
                    "Steam is still starting the game. Try stopping it again shortly.".to_owned(),
                );
            };
            #[cfg(windows)]
            stop_windows_process_id(target_pid)?;
            #[cfg(not(windows))]
            return Err(
                "Stopping a game launched through Steam is only supported on Windows.".to_owned(),
            );
            Ok(())
        }
    };

    processes.remove(&app_id);
    wait_result
}

pub fn running_game_ids_sync() -> Result<Vec<u32>, String> {
    let mut processes = running_processes()
        .lock()
        .map_err(|_| "The game process registry is unavailable.".to_owned())?;
    let mut finished = Vec::new();
    let mut running = Vec::with_capacity(processes.len());
    for (app_id, process) in processes.iter_mut() {
        match tracked_process_is_active(process, STEAM_LAUNCH_TIMEOUT) {
            Ok(true) => running.push(*app_id),
            Ok(false) => finished.push(*app_id),
            Err(error) => {
                return Err(format!(
                    "Could not inspect the process for game {app_id}: {error}"
                ))
            }
        }
    }
    for app_id in finished {
        processes.remove(&app_id);
    }
    running.sort_unstable();
    Ok(running)
}

pub fn installed_game_ids_sync(app_ids: Vec<u32>, steam_folder: Option<String>) -> Vec<u32> {
    let mut installed = app_ids
        .into_iter()
        .filter(|app_id| *app_id > 0)
        .filter(|app_id| installed_game_directory(*app_id, steam_folder.clone()).is_ok())
        .collect::<Vec<_>>();
    installed.sort_unstable();
    installed.dedup();
    installed
}

#[cfg(windows)]
fn stop_windows_process_tree(process: &mut Child) -> Result<(), String> {
    let process_id = process.id().to_string();
    use std::os::windows::process::CommandExt;
    let tree_result = Command::new("taskkill")
        .args(["/PID", process_id.as_str(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .status();
    match tree_result {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => process.kill().map_err(|error| {
            format!(
                "Could not stop the game process tree (taskkill exited with {status}) or the game process ({error})."
            )
        }),
        Err(tree_error) => process.kill().map_err(|error| {
            format!(
                "Could not stop the game process tree ({tree_error}) or the game process ({error})."
            )
        }),
    }
}

#[cfg(windows)]
fn stop_windows_process_id(process_id: u32) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let process_id = process_id.to_string();
    let status = Command::new("taskkill")
        .args(["/PID", process_id.as_str(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .status()
        .map_err(|error| format!("Could not stop the Steam-launched game process: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "Could not stop the Steam-launched game process (taskkill exited with {status})."
        ))
    }
}

fn tracked_process_is_active(
    process: &mut RunningGameProcess,
    steam_launch_timeout: Duration,
) -> Result<bool, String> {
    match process {
        RunningGameProcess::Direct(child) => match child.try_wait() {
            Ok(Some(_)) => Ok(false),
            Ok(None) => Ok(true),
            Err(error) => Err(error.to_string()),
        },
        RunningGameProcess::SteamFallback {
            executable,
            started_at,
            process_id,
            steam_process,
        } => {
            if let Some(pid) = *process_id {
                return Ok(process_id_matches_executable(pid, executable));
            }
            if let Some(pid) = find_running_process_id_by_path(executable) {
                *process_id = Some(pid);
                return Ok(true);
            }
            if let Some(child) = steam_process.as_mut() {
                match child.try_wait() {
                    Ok(Some(_)) => *steam_process = None,
                    Ok(None) => {}
                    Err(error) => return Err(error.to_string()),
                }
            }
            Ok(started_at.elapsed() < steam_launch_timeout)
        }
    }
}

fn configure_command(command: &mut Command, working_directory: &Path) {
    command
        .current_dir(working_directory)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW for console helper executables.
    }
}

fn spawn_steam_game(
    app_id: u32,
    steam_folder: Option<&str>,
    launch_arguments: &[String],
) -> Result<Child, String> {
    let steam_executable = find_steam_executable(steam_folder)?;
    let steam_directory = steam_executable.parent().unwrap_or_else(|| Path::new("."));
    let mut command = Command::new(&steam_executable);
    configure_command(&mut command, steam_directory);
    command
        .arg("-applaunch")
        .arg(app_id.to_string())
        .args(launch_arguments);
    command.spawn().map_err(|error| {
        format!(
            "Could not start Steam for App ID {app_id} using '{}': {error}",
            steam_executable.display()
        )
    })
}

fn find_steam_executable(steam_folder: Option<&str>) -> Result<PathBuf, String> {
    if let Some(folder) = steam_folder
        .map(str::trim)
        .filter(|folder| !folder.is_empty())
    {
        let candidate = PathBuf::from(folder).join("steam.exe");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    if let Some(root) = discover_steam_root() {
        let candidate = root.join("steam.exe");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    #[cfg(windows)]
    {
        Err("Could not find steam.exe in the configured or detected Steam folder.".to_owned())
    }
    #[cfg(not(windows))]
    {
        Ok(PathBuf::from("steam"))
    }
}

#[cfg(not(windows))]
fn direct_launch_reports_missing_steam(_process_id: u32) -> bool {
    false
}

#[cfg(not(windows))]
fn find_running_process_id_by_path(_executable: &Path) -> Option<u32> {
    None
}

#[cfg(not(windows))]
fn process_id_matches_executable(_process_id: u32, _executable: &Path) -> bool {
    false
}

#[cfg(windows)]
fn direct_launch_reports_missing_steam(process_id: u32) -> bool {
    windows_process::direct_launch_reports_missing_steam(process_id)
}

#[cfg(windows)]
fn find_running_process_id_by_path(executable: &Path) -> Option<u32> {
    windows_process::find_running_process_id_by_path(executable)
}

#[cfg(windows)]
fn process_id_matches_executable(process_id: u32, executable: &Path) -> bool {
    windows_process::process_id_matches_executable(process_id, executable)
}

#[cfg(windows)]
mod windows_process {
    use std::{
        ffi::{c_void, OsString},
        mem::{size_of, zeroed},
        os::windows::ffi::OsStringExt,
        path::Path,
        sync::atomic::{AtomicBool, Ordering},
    };

    const TH32CS_SNAPPROCESS: u32 = 0x00000002;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const MAX_PATH: usize = 260;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        process_id: u32,
        default_heap_id: usize,
        module_id: u32,
        thread_count: u32,
        parent_process_id: u32,
        base_priority: i32,
        flags: u32,
        executable_name: [u16; MAX_PATH],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> *mut c_void;
        fn Process32FirstW(snapshot: *mut c_void, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: *mut c_void, entry: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(access: u32, inherit_handle: i32, process_id: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            process: *mut c_void,
            flags: u32,
            image_name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn EnumWindows(
            callback: Option<unsafe extern "system" fn(*mut c_void, isize) -> i32>,
            parameter: isize,
        ) -> i32;
        fn EnumChildWindows(
            parent: *mut c_void,
            callback: Option<unsafe extern "system" fn(*mut c_void, isize) -> i32>,
            parameter: isize,
        ) -> i32;
        fn GetWindowThreadProcessId(window: *mut c_void, process_id: *mut u32) -> u32;
        fn GetWindowTextLengthW(window: *mut c_void) -> i32;
        fn GetWindowTextW(window: *mut c_void, text: *mut u16, max_count: i32) -> i32;
    }

    struct WindowSearch {
        process_id: u32,
        found_missing_steam_message: AtomicBool,
    }

    pub(super) fn direct_launch_reports_missing_steam(process_id: u32) -> bool {
        let mut search = WindowSearch {
            process_id,
            found_missing_steam_message: AtomicBool::new(false),
        };
        unsafe {
            EnumWindows(
                Some(inspect_top_level_window),
                &mut search as *mut WindowSearch as isize,
            );
        }
        search.found_missing_steam_message.load(Ordering::Relaxed)
    }

    unsafe extern "system" fn inspect_top_level_window(
        window: *mut c_void,
        parameter: isize,
    ) -> i32 {
        let search = unsafe { &*(parameter as *const WindowSearch) };
        let mut owner_process_id = 0;
        unsafe { GetWindowThreadProcessId(window, &mut owner_process_id) };
        if owner_process_id != search.process_id {
            return 1;
        }
        if window_text_has_missing_steam_message(window) {
            search
                .found_missing_steam_message
                .store(true, Ordering::Relaxed);
            return 0;
        }
        unsafe { EnumChildWindows(window, Some(inspect_child_window), parameter) };
        if search.found_missing_steam_message.load(Ordering::Relaxed) {
            0
        } else {
            1
        }
    }

    unsafe extern "system" fn inspect_child_window(window: *mut c_void, parameter: isize) -> i32 {
        let search = unsafe { &*(parameter as *const WindowSearch) };
        if window_text_has_missing_steam_message(window) {
            search
                .found_missing_steam_message
                .store(true, Ordering::Relaxed);
            0
        } else {
            1
        }
    }

    fn window_text_has_missing_steam_message(window: *mut c_void) -> bool {
        let text = unsafe {
            let length = GetWindowTextLengthW(window);
            if length <= 0 {
                return false;
            }
            let mut buffer = vec![0u16; length as usize + 1];
            let copied = GetWindowTextW(window, buffer.as_mut_ptr(), buffer.len() as i32);
            if copied <= 0 {
                return false;
            }
            String::from_utf16_lossy(&buffer[..copied as usize]).to_ascii_lowercase()
        };
        [
            "failed to find steam",
            "could not find steam",
            "steam must be running",
            "steam was not found",
        ]
        .iter()
        .any(|message| text.contains(message))
    }

    pub(super) fn find_running_process_id_by_path(executable: &Path) -> Option<u32> {
        let expected_name = executable
            .file_name()?
            .to_string_lossy()
            .to_ascii_lowercase();
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot as isize == -1 {
            return None;
        }

        let mut entry: ProcessEntry32W = unsafe { zeroed() };
        entry.dw_size = size_of::<ProcessEntry32W>() as u32;
        let mut found_process = None;
        let mut has_entry = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
        while has_entry {
            let image_name = OsString::from_wide(
                &entry.executable_name[..entry
                    .executable_name
                    .iter()
                    .position(|character| *character == 0)
                    .unwrap_or(entry.executable_name.len())],
            )
            .to_string_lossy()
            .to_ascii_lowercase();
            if image_name == expected_name
                && process_id_matches_executable(entry.process_id, executable)
            {
                found_process = Some(entry.process_id);
                break;
            }
            has_entry = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
        }
        unsafe { CloseHandle(snapshot) };
        found_process
    }

    pub(super) fn process_id_matches_executable(process_id: u32, executable: &Path) -> bool {
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id) };
        if process.is_null() {
            return false;
        }
        let mut buffer = vec![0u16; 32_768];
        let mut length = buffer.len() as u32;
        let succeeded = unsafe {
            QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length) != 0
        };
        unsafe { CloseHandle(process) };
        if !succeeded {
            return false;
        }
        let actual = OsString::from_wide(&buffer[..length as usize]);
        normalize_windows_path(&actual.to_string_lossy())
            == normalize_windows_path(&executable.to_string_lossy())
    }

    fn normalize_windows_path(path: &str) -> String {
        let normalized = path.replace('/', "\\");
        let without_device_prefix = normalized
            .strip_prefix("\\\\?\\")
            .or_else(|| normalized.strip_prefix("\\??\\"))
            .unwrap_or(&normalized);
        without_device_prefix.to_ascii_lowercase()
    }
}

pub(crate) fn installed_game_directory(app_id: u32, steam_folder: Option<String>) -> Result<PathBuf, String> {
    let requested_root = steam_folder
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from);
    let steam_root = requested_root
        .or_else(discover_steam_root)
        .ok_or_else(|| "Could not find the configured Steam installation.".to_owned())?;
    if !steam_root.join("steamapps").is_dir() {
        return Err(format!(
            "The configured Steam folder does not contain steamapps: '{}'",
            steam_root.display()
        ));
    }

    for library_root in library_roots(&steam_root) {
        let steamapps = library_root.join("steamapps");
        let manifest = steamapps.join(format!("appmanifest_{app_id}.acf"));
        let Ok(contents) = fs::read_to_string(&manifest) else {
            continue;
        };
        let parsed = parse_vdf(&contents);
        let app_state = child_object(&parsed, "AppState").unwrap_or(&parsed);
        if scalar(app_state, "appid")
            .and_then(|value| value.parse::<u32>().ok())
            .is_some_and(|manifest_app_id| manifest_app_id != app_id)
        {
            continue;
        }
        let Some(install_dir) = scalar(app_state, "installdir")
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let install_dir_path = Path::new(install_dir);
        let mut components = install_dir_path.components();
        if !matches!(components.next(), Some(Component::Normal(_))) || components.next().is_some() {
            return Err("Steam returned an unsafe game installation directory.".to_owned());
        }

        let common = steamapps.join("common");
        let game_directory = common.join(install_dir_path);
        if !game_directory.is_dir() {
            continue;
        }
        let canonical_common = fs::canonicalize(&common)
            .map_err(|error| format!("Could not resolve the Steam common folder: {error}"))?;
        let canonical_game = fs::canonicalize(&game_directory)
            .map_err(|error| format!("Could not resolve the installed game folder: {error}"))?;
        if !canonical_game.starts_with(&canonical_common) {
            return Err("The installed game folder is outside the Steam library.".to_owned());
        }
        return Ok(canonical_game);
    }

    Err(format!(
        "Game {app_id} is not installed in the configured Steam libraries."
    ))
}

pub(crate) fn find_game_executable(game_directory: &Path, game_name: Option<&str>) -> Result<PathBuf, String> {
    let normalized_game_name = game_name.map(normalize_name).unwrap_or_default();
    let normalized_directory = game_directory
        .file_name()
        .and_then(|name| name.to_str())
        .map(normalize_name)
        .unwrap_or_default();
    let mut pending = vec![(game_directory.to_path_buf(), 0usize)];
    let mut candidates = Vec::new();

    while let Some((directory, depth)) = pending.pop() {
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if directory == game_directory => {
                return Err(format!("Could not read the installed game folder: {error}"));
            }
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                let directory_name = entry.file_name().to_string_lossy().into_owned();
                if depth < 8 && !is_auxiliary_directory(&directory_name) {
                    pending.push((path, depth + 1));
                }
                continue;
            }
            if !file_type.is_file()
                || !path
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
            {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
                continue;
            };
            let stem = normalize_name(stem);
            if is_auxiliary_executable(&stem) {
                continue;
            }
            let mut score = 120 - (depth as i32 * 8);
            if !normalized_directory.is_empty() && stem == normalized_directory {
                score += 150;
            }
            if !normalized_game_name.is_empty() && stem == normalized_game_name {
                score += 220;
            } else if normalized_game_name.len() >= 4 && stem.contains(&normalized_game_name) {
                score += 90;
            } else if stem.len() >= 4 && normalized_game_name.contains(&stem) {
                score += 45;
            }
            candidates.push((score, path));
        }
    }

    candidates.sort_by(|(score_a, path_a), (score_b, path_b)| {
        score_b.cmp(score_a).then_with(|| path_a.cmp(path_b))
    });
    candidates
        .into_iter()
        .next()
        .map(|(_, path)| path)
        .ok_or_else(|| {
            format!(
                "Could not find a game executable under '{}'.",
                game_directory.display()
            )
        })
}

fn normalize_name(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn parse_launch_options(value: &str) -> Result<Vec<String>, String> {
    let mut arguments = Vec::new();
    let mut current = String::new();
    let mut characters = value.chars().peekable();
    let mut in_quotes = false;
    let mut argument_started = false;

    while let Some(character) = characters.next() {
        if character == '\\' {
            let mut slash_count = 1usize;
            while characters.peek() == Some(&'\\') {
                characters.next();
                slash_count += 1;
            }
            if characters.peek() == Some(&'"') {
                characters.next();
                current.extend(std::iter::repeat_n('\\', slash_count / 2));
                if slash_count % 2 == 1 {
                    current.push('"');
                } else if in_quotes && characters.peek() == Some(&'"') {
                    characters.next();
                    current.push('"');
                } else {
                    in_quotes = !in_quotes;
                }
                argument_started = true;
            } else {
                current.extend(std::iter::repeat_n('\\', slash_count));
                argument_started = true;
            }
        } else if character == '"' {
            if in_quotes && characters.peek() == Some(&'"') {
                characters.next();
                current.push('"');
            } else {
                in_quotes = !in_quotes;
            }
            argument_started = true;
        } else if character.is_whitespace() && !in_quotes {
            if argument_started {
                arguments.push(std::mem::take(&mut current));
                argument_started = false;
            }
        } else {
            current.push(character);
            argument_started = true;
        }
    }

    if in_quotes {
        return Err("Launch options contain an unmatched quote.".to_owned());
    }
    if argument_started {
        arguments.push(current);
    }
    Ok(arguments)
}

fn is_auxiliary_directory(name: &str) -> bool {
    let name = normalize_name(name);
    [
        "redist",
        "redistributable",
        "redistributables",
        "directx",
        "vcredist",
        "commonredist",
        "easyanticheat",
        "battleye",
        "crash",
        "crashes",
        "support",
        "prerequisites",
        "prereq",
    ]
    .iter()
    .any(|ignored| name.contains(ignored))
}

fn is_auxiliary_executable(name: &str) -> bool {
    name.starts_with("unins")
        || name.starts_with("uninstall")
        || name.starts_with("setup")
        || name.starts_with("install")
        || name.contains("crashreport")
        || name.contains("crashsender")
        || name.contains("crashhandler")
        || name.contains("redist")
        || name.contains("vcredist")
        || name.contains("easyanticheat")
        || name.contains("battleye")
        || name.contains("launcher")
        || name.contains("updater")
        || name.contains("patcher")
        || name.contains("bootstrapper")
}
