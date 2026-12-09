use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::hash_map::RandomState,
    hash::{BuildHasher, Hash, Hasher},
    io::{Read, Seek, SeekFrom},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use std::collections::HashSet;
use tauri::{path::BaseDirectory, AppHandle, Manager};

static RPC_REQUEST_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub(crate) struct Aria2Service {
    process: Mutex<Option<RunningAria2>>,
}

#[cfg(windows)]
pub(crate) struct Win32ChildJob {
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
impl Win32ChildJob {
    pub(crate) fn create_and_assign(process_handle: windows_sys::Win32::Foundation::HANDLE) -> Result<Self, String> {
        unsafe {
            use windows_sys::Win32::Foundation::HANDLE;
            use windows_sys::Win32::System::JobObjects::*;

            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() || job == 0 as HANDLE {
                return Err("Failed to create Win32 Job Object for child process.".to_string());
            }

            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            let set_res = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );

            if set_res == 0 {
                windows_sys::Win32::Foundation::CloseHandle(job);
                return Err("Failed to configure Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.".to_string());
            }

            let assign_res = AssignProcessToJobObject(job, process_handle);
            if assign_res == 0 {
                windows_sys::Win32::Foundation::CloseHandle(job);
                return Err("Failed to assign child process to Job Object.".to_string());
            }

            Ok(Self { handle: job })
        }
    }
}

#[cfg(windows)]
unsafe impl Send for Win32ChildJob {}

#[cfg(windows)]
unsafe impl Sync for Win32ChildJob {}

#[cfg(windows)]
impl Drop for Win32ChildJob {
    fn drop(&mut self) {
        unsafe {
            if !self.handle.is_null() && self.handle != 0 as _ {
                windows_sys::Win32::Foundation::CloseHandle(self.handle);
            }
        }
    }
}

struct RunningAria2 {
    child: Child,
    connection: Aria2Connection,
    #[cfg(windows)]
    _job: Option<Win32ChildJob>,
}

#[derive(Clone)]
struct Aria2Connection {
    endpoint: String,
    secret: String,
    client: reqwest::Client,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Aria2EngineStatus {
    version: String,
    active_downloads: u64,
    waiting_downloads: u64,
    stopped_downloads: u64,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Aria2DownloadStatus {
    #[serde(default)]
    pub gid: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub total_length: String,
    #[serde(default)]
    pub completed_length: String,
    #[serde(default)]
    pub download_speed: String,
    #[serde(default)]
    pub upload_speed: String,
    #[serde(default)]
    pub error_code: String,
    #[serde(default)]
    pub error_message: String,
    #[serde(default)]
    pub dir: Option<String>,
    #[serde(default)]
    pub files: Vec<Aria2DownloadFile>,
    #[serde(default)]
    pub bittorrent: Option<Value>,
    #[serde(default)]
    pub followed_by: Option<Vec<String>>,
    #[serde(default)]
    pub following: Option<String>,
    #[serde(default)]
    pub num_seeders: Option<String>,
    #[serde(default)]
    pub connections: Option<String>,
    #[serde(default)]
    pub info_hash: Option<String>,
    #[serde(default)]
    pub files_verified: Option<bool>,
}

const DEFAULT_BT_TRACKERS: &str = "udp://tracker.opentrackr.org:1337/announce,http://tracker.opentrackr.org:1337/announce,udp://open.stealth.si:80/announce,udp://tracker.torrent.eu.org:451/announce,udp://tracker.moeking.me:6969/announce,udp://opentor.net:6969/announce,udp://tracker.dler.org:6969/announce,udp://explodie.org:6969/announce,udp://tracker.openbittorrent.com:6969/announce,udp://exodus.desync.com:6969/announce,udp://open.demonii.com:1337/announce,udp://tracker.tiny-vps.com:6969/announce";

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Aria2DownloadFile {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub length: Option<String>,
    #[serde(default)]
    pub completed_length: Option<String>,
    #[serde(default)]
    pub uris: Vec<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Aria2DownloadRequest {
    pub urls: Vec<String>,
    pub destination: Option<String>,
    pub file_name: Option<String>,
    pub allow_overwrite: Option<bool>,
}

impl Aria2Service {
    fn connection(&self, app: &AppHandle) -> Result<Aria2Connection, String> {
        let mut process_guard = self
            .process
            .lock()
            .map_err(|_| "The aria2 engine state is unavailable.".to_owned())?;

        if let Some(running) = process_guard.as_mut() {
            match running.child.try_wait() {
                Ok(None) => return Ok(running.connection.clone()),
                Ok(Some(_)) => *process_guard = None,
                Err(error) => {
                    return Err(format!("Could not check the aria2 engine process: {error}"));
                }
            }
        }

        let executable = resolve_aria2_executable(app)?;
        let default_download_dir = resolve_default_download_directory(app);
        let default_alloc = recommended_file_allocation(&default_download_dir);
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("Could not reserve a local aria2 port: {error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("Could not read the local aria2 port: {error}"))?
            .port();
        drop(listener);

        let secret = generate_rpc_secret();
        let endpoint = format!("http://127.0.0.1:{port}/jsonrpc");
        let client = build_rpc_client(Duration::from_secs(20))?;

        let app_data_dir = aria2_app_data_dir(app);
        let _ = std::fs::create_dir_all(&app_data_dir);
        let session_file = app_data_dir.join("aria2.session");
        let dht_file = app_data_dir.join("dht.dat");
        let log_file = app_data_dir.join("aria2.log");

        // Remove empty or corrupt dht.dat so DHT startup initializes cleanly
        if should_reset_dht_file(&dht_file, &log_file) {
            let _ = std::fs::remove_file(&dht_file);
        }

        // Sanitize session file: remove invalid options, fix Windows file-allocation, and deduplicate duplicate torrents
        prepare_session_file(&session_file, default_alloc);

        let mut command = Command::new(&executable);
        command
            .arg("--no-conf=true")
            .arg("--enable-rpc=true")
            .arg("--rpc-listen-all=false")
            .arg("--rpc-secure=false")
            .arg("--rpc-allow-origin-all=false")
            .arg("--rpc-max-request-size=16M")
            .arg(format!("--rpc-listen-port={port}"))
            .arg(format!("--rpc-secret={secret}"))
            .arg("--max-concurrent-downloads=2")
            .arg("--max-connection-per-server=16")
            .arg("--split=16")
            .arg("--min-split-size=4M")
            .arg("--max-tries=5")
            .arg("--retry-wait=3")
            .arg("--connect-timeout=15")
            .arg("--timeout=45")
            .arg("--max-file-not-found=3")
            .arg("--continue=true")
            .arg("--auto-save-interval=5")
            .arg(format!("--save-session={}", session_file.to_string_lossy()))
            .arg("--save-session-interval=5")
            .arg(format!("--input-file={}", session_file.to_string_lossy()))
            .arg("--allow-overwrite=true")
            .arg("--auto-file-renaming=false")
            .arg(format!("--file-allocation={default_alloc}"))
            .arg("--disk-cache=64M")
            .arg("--socket-recv-buffer-size=1M")
            .arg("--async-dns=true")
            .arg("--enable-async-dns6=false")
            .arg(format!("--log={}", log_file.to_string_lossy()))
            .arg("--log-level=notice")
            .arg("--console-log-level=warn")
            .arg("--listen-port=6881-6999")
            .arg("--dht-listen-port=6881-6999")
            .arg("--enable-dht=true")
            .arg("--enable-dht6=false")
            .arg(format!("--dht-file-path={}", dht_file.to_string_lossy()))
            .arg("--bt-enable-lpd=true")
            .arg("--bt-save-metadata=true")
            .arg("--bt-load-saved-metadata=true")
            .arg("--follow-torrent=true")
            .arg("--bt-prioritize-piece=head,tail")
            .arg(format!("--bt-tracker={DEFAULT_BT_TRACKERS}"))
            .arg("--seed-time=0")
            .arg("--bt-max-peers=80")
            .arg("--bt-tracker-connect-timeout=10")
            .arg("--bt-tracker-timeout=15")
            .arg("--peer-agent=DeadStream/1.2")
            .arg("--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }

        let child = command
            .spawn()
            .map_err(|error| format!("Could not start the bundled aria2 engine: {error}"))?;

        #[cfg(windows)]
        let _job = {
            use std::os::windows::io::AsRawHandle;
            Win32ChildJob::create_and_assign(child.as_raw_handle() as _).ok()
        };

        let connection = Aria2Connection {
            endpoint,
            secret,
            client,
        };
        let mut running = RunningAria2 {
            child,
            connection,
            #[cfg(windows)]
            _job,
        };
        if let Err(error) = wait_until_ready(&mut running) {
            let _ = running.child.kill();
            let _ = running.child.wait();
            return Err(error);
        }
        let connection = running.connection.clone();
        *process_guard = Some(running);
        Ok(connection)
    }

    pub(crate) async fn graceful_shutdown_async(&self) {
        let taken = self.process.lock().ok().and_then(|mut guard| guard.take());
        let Some(mut running) = taken else {
            return;
        };

        if let Ok(fast_client) = build_rpc_client(Duration::from_millis(800)) {
            let connection = running.connection.clone();
            let _ = connection
                .call_with_client(&fast_client, "aria2.saveSession", vec![], true)
                .await;
            if connection
                .call_with_client(&fast_client, "aria2.forceShutdown", vec![], true)
                .await
                .is_err()
            {
                let _ = connection
                    .call_with_client(&fast_client, "aria2.shutdown", vec![], true)
                    .await;
            }
        }

        let _ = tauri::async_runtime::spawn_blocking(move || {
            let start = std::time::Instant::now();
            while start.elapsed() < Duration::from_millis(800) {
                if let Ok(Some(_)) = running.child.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let _ = running.child.kill();
            let _ = running.child.wait();
        })
        .await;
    }

    pub(crate) fn graceful_shutdown(&self) {
        let taken = self.process.lock().ok().and_then(|mut guard| guard.take());
        let Some(mut running) = taken else {
            return;
        };

        if let Ok(fast_client) = build_rpc_client(Duration::from_millis(800)) {
            let connection = running.connection.clone();
            let _ = std::thread::spawn(move || {
                let _ = tauri::async_runtime::block_on(async {
                    let _ = connection
                        .call_with_client(&fast_client, "aria2.saveSession", vec![], true)
                        .await;
                    if connection
                        .call_with_client(&fast_client, "aria2.forceShutdown", vec![], true)
                        .await
                        .is_err()
                    {
                        let _ = connection
                            .call_with_client(&fast_client, "aria2.shutdown", vec![], true)
                            .await;
                    }
                });
            })
            .join();
        }

        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_millis(800) {
            if let Ok(Some(_)) = running.child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        let _ = running.child.kill();
        let _ = running.child.wait();
    }

    pub(crate) fn terminate(&self) {
        self.graceful_shutdown();
    }

    fn restart_if_matches(&self, expected: &Aria2Connection) {
        let stale = {
            let Ok(mut guard) = self.process.lock() else {
                return;
            };
            let matches = guard.as_ref().is_some_and(|running| {
                running.connection.endpoint == expected.endpoint
                    && running.connection.secret == expected.secret
            });
            if matches {
                guard.take()
            } else {
                None
            }
        };
        if let Some(mut running) = stale {
            let _ = running.child.kill();
            let _ = running.child.wait();
        }
    }

    async fn call_with_recovery(
        &self,
        app: &AppHandle,
        method: &str,
        params: Vec<Value>,
    ) -> Result<Value, String> {
        let conn = self.connection(app)?;
        match conn.call(method, params.clone()).await {
            Ok(val) => Ok(val),
            Err(err) if err.starts_with("Could not contact the local aria2 engine:") => {
                // Only kill/restart aria2c if it actually exited or fails repeated pings
                let process_alive = self
                    .existing_connection()
                    .ok()
                    .flatten()
                    .is_some();
                if process_alive {
                    if let Ok(ping_client) = build_rpc_client(Duration::from_secs(4)) {
                        for _ in 0..2 {
                            if conn
                                .call_with_client(&ping_client, "aria2.getVersion", vec![], true)
                                .await
                                .is_ok()
                            {
                                return Err(err);
                            }
                            let _ = tauri::async_runtime::spawn_blocking(|| {
                                thread::sleep(Duration::from_millis(300));
                            })
                            .await;
                        }
                    }
                }
                self.restart_if_matches(&conn);
                let fresh = self.connection(app)?;
                fresh.call(method, params).await
            }
            Err(err) => Err(err),
        }
    }

    fn existing_connection(&self) -> Result<Option<Aria2Connection>, String> {
        let mut process_guard = self
            .process
            .lock()
            .map_err(|_| "The aria2 engine state is unavailable.".to_owned())?;
        let Some(running) = process_guard.as_mut() else {
            return Ok(None);
        };
        match running.child.try_wait() {
            Ok(None) => Ok(Some(running.connection.clone())),
            Ok(Some(_)) => {
                *process_guard = None;
                Ok(None)
            }
            Err(error) => Err(format!("Could not check the aria2 engine process: {error}")),
        }
    }
}

impl Drop for Aria2Service {
    fn drop(&mut self) {
        self.terminate();
    }
}

impl Aria2Connection {
    async fn call(&self, method: &str, params: Vec<Value>) -> Result<Value, String> {
        self.call_with_client(&self.client, method, params, true).await
    }

    async fn multicall(&self, calls: Vec<(&str, Vec<Value>)>) -> Result<Vec<Result<Value, String>>, String> {
        let mut formatted = Vec::with_capacity(calls.len());
        for (method, mut params) in calls {
            params.insert(0, Value::String(format!("token:{}", self.secret)));
            formatted.push(json!({
                "methodName": method,
                "params": params,
            }));
        }
        let result = self
            .call_with_client(&self.client, "system.multicall", vec![Value::Array(formatted)], false)
            .await?;
        let items = result
            .as_array()
            .ok_or_else(|| "The local aria2 engine returned invalid multicall data.".to_owned())?;
        Ok(items
            .iter()
            .map(|entry| {
                if let Some(arr) = entry.as_array() {
                    Ok(arr.first().cloned().unwrap_or(Value::Null))
                } else if let Some(err) = entry.get("faultString").or_else(|| entry.get("message")) {
                    Err(err.as_str().unwrap_or("aria2 multicall error").to_owned())
                } else {
                    Err("aria2 multicall sub-call failed".to_owned())
                }
            })
            .collect())
    }

    async fn call_with_client(
        &self,
        client: &reqwest::Client,
        method: &str,
        mut params: Vec<Value>,
        with_secret: bool,
    ) -> Result<Value, String> {
        if with_secret {
            params.insert(0, Value::String(format!("token:{}", self.secret)));
        }
        let request_id = RPC_REQUEST_ID.fetch_add(1, Ordering::Relaxed);
        let response = client
            .post(&self.endpoint)
            .header("Connection", "close")
            .json(&json!({
                "jsonrpc": "2.0",
                "id": request_id,
                "method": method,
                "params": params,
            }))
            .send()
            .await
            .map_err(|error| format!("Could not contact the local aria2 engine: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "The local aria2 engine returned HTTP {}.",
                response.status()
            ));
        }
        let payload: Value = response.json().await.map_err(|error| {
            format!("The local aria2 engine returned invalid RPC data: {error}")
        })?;
        if let Some(error) = payload.get("error") {
            let code = error
                .get("code")
                .and_then(Value::as_i64)
                .unwrap_or_default();
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("aria2 reported an unknown error");
            return Err(format!("aria2 error {code}: {message}"));
        }
        payload
            .get("result")
            .cloned()
            .ok_or_else(|| "The local aria2 engine omitted its RPC result.".to_owned())
    }
}

fn build_rpc_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(3))
        .timeout(timeout)
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|error| format!("Could not initialize aria2 RPC: {error}"))
}

fn aria2_app_data_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .ok()
        .unwrap_or_else(|| std::env::temp_dir().join("DeadStream"))
}

pub(crate) fn recommended_file_allocation(destination: &Path) -> &'static str {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW;

        let mut check_path = destination.to_path_buf();
        while !check_path.exists() {
            if !check_path.pop() {
                break;
            }
        }
        let root_str = check_path
            .ancestors()
            .last()
            .map(|p| {
                let mut s = p.to_string_lossy().into_owned();
                if !s.ends_with('\\') {
                    s.push('\\');
                }
                s
            })
            .unwrap_or_else(|| "C:\\".to_owned());

        let wide_root: Vec<u16> = std::ffi::OsStr::new(&root_str)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut fs_name = [0u16; 64];
        let ok = unsafe {
            GetVolumeInformationW(
                wide_root.as_ptr(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                fs_name.as_mut_ptr(),
                fs_name.len() as u32,
            )
        };
        if ok != 0 {
            let len = fs_name.iter().position(|&c| c == 0).unwrap_or(fs_name.len());
            let name = String::from_utf16_lossy(&fs_name[..len]).to_ascii_uppercase();
            // Avoid falloc on Windows: without SeManageVolumePrivilege aria2c blocks the whole loop zero-filling files
            if name == "NTFS" || name == "REFS" {
                return "trunc";
            }
            return "none";
        }
        "trunc"
    }
    #[cfg(not(windows))]
    {
        let _ = destination;
        "trunc"
    }
}

fn should_reset_dht_file(dht_file: &Path, log_file: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(dht_file) else {
        return false;
    };
    if meta.len() < 32 {
        return true;
    }
    let Ok(mut file) = std::fs::File::open(log_file) else {
        return false;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(16_384);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return false;
    }
    let tail = String::from_utf8_lossy(&buf);
    tail.contains("Failed to load DHT routing table")
}

pub(crate) fn extract_btih(uri: &str) -> Option<String> {
    let lower = uri.trim().to_ascii_lowercase();
    let idx = lower.find("urn:btih:")?;
    let rest = &lower[idx + "urn:btih:".len()..];
    let token: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric())
        .collect();
    if token.len() >= 32 {
        Some(token)
    } else {
        None
    }
}

fn normalize_path_key(raw: &str) -> String {
    raw.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

struct SessionBlock {
    uri_line: String,
    options: Vec<String>,
}

impl SessionBlock {
    fn gid(&self) -> Option<String> {
        self.options.iter().find_map(|line| {
            line.trim()
                .strip_prefix("gid=")
                .map(|v| v.trim().to_ascii_lowercase())
        })
    }

    fn dir(&self) -> Option<String> {
        self.options.iter().find_map(|line| {
            line.trim()
                .strip_prefix("dir=")
                .map(normalize_path_key)
                .filter(|s| !s.is_empty())
        })
    }

    fn dedup_key(&self) -> String {
        if let Some(btih) = extract_btih(&self.uri_line) {
            return format!("btih:{btih}");
        }
        format!("uri:{}", self.uri_line.trim().to_ascii_lowercase())
    }
}

#[derive(Default)]
struct SessionFilter {
    gids: HashSet<String>,
    btihs: HashSet<String>,
    uris: HashSet<String>,
    dirs: HashSet<String>,
}

fn sanitize_session_content(
    content: &str,
    default_alloc: Option<&str>,
    drop_filter: Option<&SessionFilter>,
) -> String {
    let mut blocks: Vec<SessionBlock> = Vec::new();
    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !raw_line.starts_with(' ') && !raw_line.starts_with('\t') {
            blocks.push(SessionBlock {
                uri_line: trimmed.to_owned(),
                options: Vec::new(),
            });
        } else if let Some(current) = blocks.last_mut() {
            if trimmed.starts_with("conditional-get=") || trimmed.starts_with("force-save=") {
                continue;
            }
            if trimmed.starts_with("file-allocation=") {
                if let Some(alloc) = default_alloc {
                    current.options.push(format!(" file-allocation={alloc}"));
                }
                continue;
            }
            if trimmed.starts_with("max-tries=0") && extract_btih(&current.uri_line).is_none() {
                current.options.push(" max-tries=5".to_owned());
                continue;
            }
            if trimmed == "bt-save-metadata=false" {
                current.options.push(" bt-save-metadata=true".to_owned());
                continue;
            }
            if trimmed == "follow-torrent=mem" {
                current.options.push(" follow-torrent=true".to_owned());
                continue;
            }
            current.options.push(raw_line.to_owned());
        }
    }

    let mut seen_keys = HashSet::new();
    let mut kept = Vec::new();
    // Iterate in reverse so the latest block wins deduplication while keeping order cleanly
    for block in blocks.into_iter().rev() {
        if let Some(filter) = drop_filter {
            let gid_hit = block
                .gid()
                .is_some_and(|g| filter.gids.contains(&g));
            let btih_hit = extract_btih(&block.uri_line)
                .is_some_and(|h| filter.btihs.contains(&h));
            let uri_hit = filter
                .uris
                .contains(&block.uri_line.trim().to_ascii_lowercase());
            let dir_hit = block
                .dir()
                .is_some_and(|d| filter.dirs.contains(&d));
            if gid_hit || btih_hit || uri_hit || dir_hit {
                continue;
            }
        }
        let key = block.dedup_key();
        if seen_keys.insert(key) {
            kept.push(block);
        }
    }
    kept.reverse();

    let mut out_lines = Vec::new();
    for block in kept {
        out_lines.push(block.uri_line);
        out_lines.extend(block.options);
    }
    out_lines.join("\r\n")
}

fn prepare_session_file(session_file: &Path, default_alloc: &str) {
    if !session_file.exists() {
        let _ = std::fs::File::create(session_file);
        return;
    }
    if let Ok(meta) = std::fs::metadata(session_file) {
        if meta.len() == 0 {
            let _ = std::fs::remove_file(session_file);
            let _ = std::fs::File::create(session_file);
            return;
        }
    }
    if let Ok(content) = std::fs::read_to_string(session_file) {
        let cleaned = sanitize_session_content(&content, Some(default_alloc), None);
        let _ = std::fs::write(session_file, cleaned);
    }
}

fn remove_from_session_file(session_file: &Path, filter: &SessionFilter) {
    if !session_file.is_file() {
        return;
    }
    if let Ok(content) = std::fs::read_to_string(session_file) {
        let cleaned = sanitize_session_content(&content, None, Some(filter));
        let _ = std::fs::write(session_file, cleaned);
    }
}

fn clear_readonly_recursive(path: &Path) {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return;
        }
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = std::fs::set_permissions(path, perms);
        }
        if meta.is_dir() {
            if let Ok(entries) = std::fs::read_dir(path) {
                for entry in entries.flatten() {
                    clear_readonly_recursive(&entry.path());
                }
            }
        }
    }
}

pub(crate) fn force_remove_file(path: &Path) -> Result<bool, String> {
    if !path.exists() && std::fs::symlink_metadata(path).is_err() {
        return Ok(false);
    }
    let mut last_err = None;
    for attempt in 0..5 {
        clear_readonly_recursive(path);
        match std::fs::remove_file(path) {
            Ok(()) => return Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(err) => {
                last_err = Some(err);
                if attempt < 4 {
                    thread::sleep(Duration::from_millis(80));
                }
            }
        }
    }
    Err(format!(
        "Could not remove file {}: {}",
        path.display(),
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

pub(crate) fn force_remove_dir_all(path: &Path) -> Result<bool, String> {
    if !path.exists() && std::fs::symlink_metadata(path).is_err() {
        return Ok(false);
    }
    let mut last_err = None;
    for attempt in 0..6 {
        clear_readonly_recursive(path);
        match std::fs::remove_dir_all(path) {
            Ok(()) => return Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(err) => {
                last_err = Some(err);
                if attempt < 5 {
                    thread::sleep(Duration::from_millis(90));
                }
            }
        }
    }
    Err(format!(
        "Could not remove folder {}: {}",
        path.display(),
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

fn resolve_aria2_executable(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(windows)]
    let executable_name = "aria2c.exe";
    #[cfg(not(windows))]
    let executable_name = "aria2c";

    let bundled = app
        .path()
        .resolve(
            format!("resources/aria2/{executable_name}"),
            BaseDirectory::Resource,
        )
        .ok();
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("aria2")
        .join(executable_name);
    let executable = bundled.filter(|path| path.is_file()).unwrap_or(development);
    if executable.is_file() {
        Ok(executable)
    } else {
        Err("The bundled aria2 download engine is missing.".to_owned())
    }
}

fn generate_rpc_secret() -> String {
    let mut hasher = RandomState::new().build_hasher();
    std::process::id().hash(&mut hasher);
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn wait_until_ready(running: &mut RunningAria2) -> Result<(), String> {
    let endpoint = &running.connection.endpoint;
    let address = endpoint
        .strip_prefix("http://")
        .and_then(|value| value.split('/').next())
        .ok_or_else(|| "The local aria2 RPC address is invalid.".to_owned())?
        .parse::<SocketAddr>()
        .map_err(|error| format!("The local aria2 RPC address is invalid: {error}"))?;
    for _ in 0..100 {
        if let Some(status) = running
            .child
            .try_wait()
            .map_err(|error| format!("Could not check the aria2 engine process: {error}"))?
        {
            return Err(format!(
                "The aria2 engine exited during startup ({status})."
            ));
        }
        if TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100));
    }
    let _ = running.child.kill();
    let _ = running.child.wait();
    Err("The aria2 engine did not start its local RPC service in time.".to_owned())
}

fn validate_gid(gid: &str) -> Result<(), String> {
    if (1..=16).contains(&gid.len()) && gid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("A valid aria2 download ID is required.".to_owned())
    }
}

pub(crate) fn resolve_default_download_directory(app: &AppHandle) -> PathBuf {
    app.path()
        .download_dir()
        .ok()
        .or_else(|| {
            std::env::var("USERPROFILE")
                .map(|p| PathBuf::from(p).join("Downloads"))
                .ok()
        })
        .or_else(|| {
            std::env::var("HOME")
                .map(|p| PathBuf::from(p).join("Downloads"))
                .ok()
        })
        .unwrap_or_else(|| std::env::temp_dir().join("DeadStreamDownloads"))
}

fn validate_download_request(
    app: &AppHandle,
    request: &Aria2DownloadRequest,
) -> Result<(PathBuf, Vec<String>), String> {
    if request.urls.is_empty() || request.urls.len() > 16 {
        return Err("aria2 requires between 1 and 16 download URLs.".to_owned());
    }
    let mut urls = Vec::with_capacity(request.urls.len());
    for value in &request.urls {
        let trimmed = value.trim();
        if trimmed.starts_with("magnet:?") {
            if !trimmed.contains("xt=") {
                return Err("The magnet link is missing the xt parameter.".to_owned());
            }
            urls.push(trimmed.to_string());
            continue;
        }
        let url = reqwest::Url::parse(trimmed)
            .map_err(|_| "aria2 accepts HTTP, HTTPS, FTP, or Magnet download URLs.".to_owned())?;
        if !matches!(url.scheme(), "http" | "https" | "ftp") || url.host_str().is_none() {
            return Err("aria2 accepts HTTP, HTTPS, FTP, or Magnet download URLs.".to_owned());
        }
        urls.push(url.into());
    }

    let destination = match request.destination.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(path_str) => PathBuf::from(path_str),
        None => resolve_default_download_directory(app),
    };
    if !destination.is_absolute() {
        return Err("The aria2 download destination must be an absolute folder path.".to_owned());
    }
    std::fs::create_dir_all(&destination)
        .map_err(|error| format!("Could not prepare the aria2 download folder: {error}"))?;
    if !destination.is_dir() {
        return Err("The aria2 download destination is not a folder.".to_owned());
    }

    if let Some(name) = request.file_name.as_deref() {
        let name = name.trim();
        if name.is_empty()
            || name == "."
            || name == ".."
            || name.ends_with(['.', ' '])
            || name
                .chars()
                .any(|character| character.is_control() || "<>:\"/\\|?*".contains(character))
        {
            return Err("The aria2 output file name must be a simple file name.".to_owned());
        }
        let device_name = name.split('.').next().unwrap_or("").to_ascii_uppercase();
        if matches!(device_name.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (device_name.len() == 4
                && (device_name.starts_with("COM") || device_name.starts_with("LPT"))
                && device_name.as_bytes()[3].is_ascii_digit())
        {
            return Err("The aria2 output file name is reserved by Windows.".to_owned());
        }
    }
    Ok((destination, urls))
}

#[tauri::command]
pub(crate) async fn aria2_engine_status(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
) -> Result<Aria2EngineStatus, String> {
    let connection = service.connection(&app)?;
    let version = connection.call("aria2.getVersion", vec![]).await?;
    let global_stat = connection.call("aria2.getGlobalStat", vec![]).await?;
    Ok(Aria2EngineStatus {
        version: version
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_owned(),
        active_downloads: global_stat
            .get("numActive")
            .and_then(Value::as_str)
            .and_then(|value| value.parse().ok())
            .unwrap_or_default(),
        waiting_downloads: global_stat
            .get("numWaiting")
            .and_then(Value::as_str)
            .and_then(|value| value.parse().ok())
            .unwrap_or_default(),
        stopped_downloads: global_stat
            .get("numStopped")
            .and_then(Value::as_str)
            .and_then(|value| value.parse().ok())
            .unwrap_or_default(),
    })
}

#[tauri::command]
pub(crate) async fn aria2_add_download(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    request: Aria2DownloadRequest,
) -> Result<String, String> {
    let (destination, urls) = validate_download_request(&app, &request)?;
    let connection = service.connection(&app)?;
    let alloc_method = recommended_file_allocation(&destination);

    // Prevent queueing duplicate downloads for the exact same BitTorrent infoHash or URL
    let incoming_btihs: HashSet<String> = urls.iter().filter_map(|u| extract_btih(u)).collect();
    let incoming_uris: HashSet<String> = urls.iter().map(|u| u.trim().to_ascii_lowercase()).collect();

    if let Ok(results) = connection
        .multicall(vec![
            ("aria2.tellActive", vec![json!(["gid", "status", "dir", "infoHash", "files"])]),
            ("aria2.tellWaiting", vec![json!(0), json!(1000), json!(["gid", "status", "dir", "infoHash", "files"])]),
            ("aria2.tellStopped", vec![json!(0), json!(1000), json!(["gid", "status", "dir", "infoHash", "files"])]),
        ])
        .await
    {
        let mut live_match: Option<(String, String)> = None;
        let mut stopped_dups: Vec<String> = Vec::new();
        for (idx, res) in results.into_iter().enumerate() {
            let Ok(Value::Array(items)) = res else { continue };
            for item in items {
                let Some(existing_gid) = item.get("gid").and_then(Value::as_str) else { continue };
                let existing_status = item.get("status").and_then(Value::as_str).unwrap_or("");
                let hash_match = item
                    .get("infoHash")
                    .and_then(Value::as_str)
                    .map(|h| h.to_ascii_lowercase())
                    .is_some_and(|h| incoming_btihs.contains(&h));
                let uri_match = item
                    .get("files")
                    .and_then(Value::as_array)
                    .is_some_and(|files| {
                        files.iter().any(|f| {
                            f.get("uris")
                                .and_then(Value::as_array)
                                .is_some_and(|uris| {
                                    uris.iter().any(|u| {
                                        u.get("uri")
                                            .and_then(Value::as_str)
                                            .is_some_and(|s| {
                                                incoming_uris.contains(&s.trim().to_ascii_lowercase())
                                                    || extract_btih(s).is_some_and(|b| incoming_btihs.contains(&b))
                                            })
                                    })
                                })
                        })
                    });
                if !hash_match && !uri_match {
                    continue;
                }
                if idx < 2 && matches!(existing_status, "active" | "waiting" | "paused") {
                    if live_match.is_none() {
                        live_match = Some((existing_gid.to_owned(), existing_status.to_owned()));
                    }
                } else {
                    stopped_dups.push(existing_gid.to_owned());
                }
            }
        }
        for dup_gid in stopped_dups {
            let _ = connection.call("aria2.removeDownloadResult", vec![json!(dup_gid)]).await;
        }
        if let Some((existing_gid, status)) = live_match {
            if status == "paused" {
                let _ = connection.call("aria2.unpause", vec![json!(existing_gid)]).await;
            }
            let _ = connection.call("aria2.saveSession", vec![]).await;
            return Ok(existing_gid);
        }
    }

    let allow_overwrite = request.allow_overwrite.unwrap_or(true);
    let options = build_download_options(
        Some(destination.as_path()),
        &urls,
        alloc_method,
        allow_overwrite,
        request.file_name.as_deref(),
    );
    let result = service
        .call_with_recovery(&app, "aria2.addUri", vec![json!(urls), Value::Object(options)])
        .await?;
    let gid = result
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "aria2 did not return a download ID.".to_owned())?;
    if let Some(conn) = service.existing_connection()? {
        let _ = conn.call("aria2.saveSession", vec![]).await;
    }
    Ok(gid)
}

fn is_torrent_url_list(urls: &[String]) -> bool {
    urls.iter().any(|u| {
        let lower = u.trim().to_ascii_lowercase();
        lower.starts_with("magnet:") || lower.ends_with(".torrent") || lower.contains(".torrent?")
    })
}

fn build_download_options(
    dir: Option<&Path>,
    urls: &[String],
    alloc_method: &str,
    allow_overwrite: bool,
    file_name: Option<&str>,
) -> serde_json::Map<String, Value> {
    let mut options = serde_json::Map::new();
    if let Some(d) = dir {
        options.insert("dir".to_owned(), json!(d.to_string_lossy()));
    }
    options.insert("continue".to_owned(), json!("true"));
    options.insert("max-connection-per-server".to_owned(), json!("16"));
    options.insert("split".to_owned(), json!("16"));
    options.insert("min-split-size".to_owned(), json!("4M"));
    options.insert("retry-wait".to_owned(), json!("3"));
    options.insert("connect-timeout".to_owned(), json!("15"));
    options.insert("timeout".to_owned(), json!("45"));
    options.insert("auto-save-interval".to_owned(), json!("5"));
    options.insert("allow-overwrite".to_owned(), json!(allow_overwrite.to_string()));
    options.insert("auto-file-renaming".to_owned(), json!((!allow_overwrite).to_string()));
    options.insert("http-accept-gzip".to_owned(), json!("true"));
    options.insert("remote-time".to_owned(), json!("true"));
    options.insert("reuse-uri".to_owned(), json!("true"));
    options.insert("file-allocation".to_owned(), json!(alloc_method));
    options.insert(
        "user-agent".to_owned(),
        json!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"),
    );

    if is_torrent_url_list(urls) {
        options.insert("max-tries".to_owned(), json!("0"));
        options.insert("max-file-not-found".to_owned(), json!("0"));
        options.insert("check-integrity".to_owned(), json!("true"));
        options.insert("bt-enable-lpd".to_owned(), json!("true"));
        options.insert("enable-dht".to_owned(), json!("true"));
        options.insert("bt-save-metadata".to_owned(), json!("true"));
        options.insert("bt-load-saved-metadata".to_owned(), json!("true"));
        options.insert("follow-torrent".to_owned(), json!("true"));
        options.insert("allow-overwrite".to_owned(), json!("true"));
        options.insert("auto-file-renaming".to_owned(), json!("false"));
        options.insert("bt-prioritize-piece".to_owned(), json!("head,tail"));
        options.insert("bt-max-peers".to_owned(), json!("80"));
        options.insert("bt-tracker-connect-timeout".to_owned(), json!("10"));
        options.insert("bt-tracker-timeout".to_owned(), json!("15"));
        options.insert("seed-time".to_owned(), json!("0"));
        options.insert("bt-tracker".to_owned(), json!(DEFAULT_BT_TRACKERS));
    } else {
        options.insert("max-tries".to_owned(), json!("5"));
        options.insert("max-file-not-found".to_owned(), json!("3"));
        options.insert("check-integrity".to_owned(), json!("false"));
        if let Some(first_url) = urls.first() {
            if let Ok(parsed) = reqwest::Url::parse(first_url) {
                if let Some(host) = parsed.host_str() {
                    let referer = format!("{}://{}/", parsed.scheme(), host);
                    options.insert("referer".to_owned(), json!(referer));
                }
            }
        }
    }

    if let Some(name) = file_name.map(str::trim).filter(|s| !s.is_empty()) {
        options.insert("out".to_owned(), json!(name));
    }
    options
}

#[tauri::command]
pub(crate) async fn aria2_download_status(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
) -> Result<Aria2DownloadStatus, String> {
    validate_gid(&gid)?;
    let connection = service.connection(&app)?;
    let result = connection
        .call(
            "aria2.tellStatus",
            vec![
                json!(gid),
                json!([
                    "gid",
                    "status",
                    "totalLength",
                    "completedLength",
                    "downloadSpeed",
                    "uploadSpeed",
                    "errorCode",
                    "errorMessage",
                    "dir",
                    "files",
                    "bittorrent",
                    "followedBy",
                    "following",
                    "numSeeders",
                    "connections",
                    "infoHash"
                ]),
            ],
        )
        .await?;
    let mut status: Aria2DownloadStatus = serde_json::from_value(result)
        .map_err(|error| format!("aria2 returned an invalid download status: {error}"))?;
    verify_completed_download_on_disk(&mut status);
    Ok(status)
}

pub(crate) fn is_safe_to_remove_directory(dir: &Path, app: &AppHandle) -> bool {
    let Ok(canonical) = dir.canonicalize() else {
        return false;
    };

    if !canonical.is_dir() {
        return false;
    }

    if canonical.parent().is_none() || canonical.as_os_str().len() <= 3 {
        return false;
    }

    let mut protected = Vec::new();
    if let Ok(d) = app.path().download_dir() {
        if let Ok(c) = d.canonicalize() {
            protected.push(c);
        }
    }
    if let Ok(d) = app.path().desktop_dir() {
        if let Ok(c) = d.canonicalize() {
            protected.push(c);
        }
    }
    if let Ok(d) = app.path().document_dir() {
        if let Ok(c) = d.canonicalize() {
            protected.push(c);
        }
    }
    if let Ok(d) = app.path().app_data_dir() {
        if let Ok(c) = d.canonicalize() {
            protected.push(c);
        }
    }
    if let Ok(c) = std::env::temp_dir().canonicalize() {
        protected.push(c);
    }
    if let Ok(userprofile) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(userprofile);
        if let Ok(c) = p.canonicalize() {
            protected.push(c);
        }
    }
    if let Ok(windir) = std::env::var("WINDIR") {
        let p = PathBuf::from(windir);
        if let Ok(c) = p.canonicalize() {
            protected.push(c);
        }
    }
    if let Ok(progfiles) = std::env::var("ProgramFiles") {
        let p = PathBuf::from(progfiles);
        if let Ok(c) = p.canonicalize() {
            protected.push(c);
        }
    }
    if let Ok(progfiles86) = std::env::var("ProgramFiles(x86)") {
        let p = PathBuf::from(progfiles86);
        if let Ok(c) = p.canonicalize() {
            protected.push(c);
        }
    }

    for p in &protected {
        if &canonical == p {
            return false;
        }
    }

    if let Some(folder_name) = canonical.file_name().and_then(|n| n.to_str()) {
        let lower = folder_name.to_lowercase();
        let forbidden = [
            "downloads", "download", "desktop", "documents", "temp", "tmp",
            "windows", "system32", "program files", "program files (x86)",
            "appdata", "local", "roaming", "deadstream", "users",
        ];
        if forbidden.contains(&lower.as_str()) {
            return false;
        }
    } else {
        return false;
    }

    if canonical.components().count() < 3 {
        return false;
    }

    true
}

#[tauri::command]
pub(crate) async fn aria2_pause_download(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
) -> Result<(), String> {
    validate_gid(&gid)?;
    let connection = service.connection(&app)?;

    let mut gids_to_pause = vec![gid.clone()];
    if let Ok(status) = connection
        .call(
            "aria2.tellStatus",
            vec![json!(gid), json!(["status", "followedBy"])],
        )
        .await
    {
        if let Some(followed_by) = status.get("followedBy").and_then(Value::as_array) {
            for f in followed_by {
                if let Some(s) = f.as_str() {
                    let st = s.trim();
                    if !st.is_empty() {
                        gids_to_pause.push(st.to_string());
                    }
                }
            }
        }
    }

    for target_gid in gids_to_pause {
        // Use forcePause first so aria2 halts socket activity immediately without stalling on chunk draining
        if connection.call("aria2.forcePause", vec![json!(target_gid)]).await.is_err() {
            let _ = connection.call("aria2.pause", vec![json!(target_gid)]).await;
        }
    }

    let _ = connection.call("aria2.saveSession", vec![]).await;
    Ok(())
}

async fn retry_download_impl(
    app: &AppHandle,
    service: &Aria2Service,
    gid: &str,
) -> Result<String, String> {
    validate_gid(gid)?;
    let connection = service.connection(app)?;

    let status_val = connection
        .call(
            "aria2.tellStatus",
            vec![
                json!(gid),
                json!(["gid", "status", "dir", "files", "bittorrent", "infoHash"]),
            ],
        )
        .await?;

    let dir = status_val.get("dir").and_then(Value::as_str).map(str::to_owned);
    let mut urls = Vec::new();

    if let Some(files) = status_val.get("files").and_then(Value::as_array) {
        for file in files {
            if let Some(uris) = file.get("uris").and_then(Value::as_array) {
                for uri_obj in uris {
                    if let Some(uri_str) = uri_obj.get("uri").and_then(Value::as_str) {
                        let trimmed = uri_str.trim();
                        if !trimmed.is_empty() && !urls.contains(&trimmed.to_string()) {
                            urls.push(trimmed.to_string());
                        }
                    }
                }
            }
        }
    }

    if urls.is_empty() {
        if let Some(info_hash) = status_val.get("infoHash").and_then(Value::as_str) {
            let hash_clean = info_hash.trim();
            if !hash_clean.is_empty() {
                urls.push(format!("magnet:?xt=urn:btih:{}", hash_clean));
            }
        }
    }

    if urls.is_empty() {
        return Err("No source URLs found for this download to retry.".to_owned());
    }

    // Remove the previous stopped/errored result
    let _ = connection.call("aria2.removeDownloadResult", vec![json!(gid)]).await;

    // Re-add download using the shared option builder
    let alloc_method = dir
        .as_deref()
        .map(Path::new)
        .map(recommended_file_allocation)
        .unwrap_or_else(|| recommended_file_allocation(&resolve_default_download_directory(app)));
    let options = build_download_options(
        dir.as_deref().map(Path::new),
        &urls,
        alloc_method,
        true,
        None,
    );

    let result = service
        .call_with_recovery(app, "aria2.addUri", vec![json!(urls), Value::Object(options)])
        .await?;

    let new_gid = result
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "aria2 did not return a new download ID.".to_owned())?;

    let _ = connection.call("aria2.saveSession", vec![]).await;
    Ok(new_gid)
}

#[tauri::command]
pub(crate) async fn aria2_prioritize_download(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
) -> Result<(), String> {
    validate_gid(&gid)?;
    let connection = service.connection(&app)?;

    // 1. Pause any currently active download(s) so this chosen download takes the active slot
    if let Ok(active) = connection.call("aria2.tellActive", vec![json!(["gid"])]).await {
        if let Some(list) = active.as_array() {
            for item in list {
                if let Some(active_gid) = item.get("gid").and_then(Value::as_str) {
                    if active_gid != gid {
                        if connection.call("aria2.pause", vec![json!(active_gid)]).await.is_err() {
                            let _ = connection.call("aria2.forcePause", vec![json!(active_gid)]).await;
                        }
                    }
                }
            }
        }
    }

    // 2. Unpause target download if it is paused
    if let Ok(st) = connection
        .call("aria2.tellStatus", vec![json!(gid), json!(["status"])])
        .await
    {
        let status = st.get("status").and_then(Value::as_str).unwrap_or("");
        if status == "paused" {
            let _ = connection.call("aria2.unpause", vec![json!(gid)]).await;
        }
    }

    // 3. Move target download to position 0 in the waiting queue
    let _ = connection
        .call("aria2.changePosition", vec![json!(gid), json!(0), json!("POS_SET")])
        .await;

    // 4. Immediately persist session
    let _ = connection.call("aria2.saveSession", vec![]).await;

    Ok(())
}

#[tauri::command]
pub(crate) async fn aria2_resume_download(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
) -> Result<(), String> {
    validate_gid(&gid)?;
    let connection = service.connection(&app)?;

    let mut gids_to_resume = vec![gid.clone()];
    if let Ok(status) = connection
        .call(
            "aria2.tellStatus",
            vec![json!(gid), json!(["status", "followedBy"])],
        )
        .await
    {
        if let Some(followed_by) = status.get("followedBy").and_then(Value::as_array) {
            for f in followed_by {
                if let Some(s) = f.as_str() {
                    let st = s.trim();
                    if !st.is_empty() {
                        gids_to_resume.push(st.to_string());
                    }
                }
            }
        }
    }

    for target_gid in &gids_to_resume {
        // Directly unpause; aria2 unpauses instantly without waiting
        let _ = connection.call("aria2.unpause", vec![json!(target_gid)]).await;
    }

    // Move resumed download to top of waiting queue so aria2 activates it immediately
    let _ = connection
        .call("aria2.changePosition", vec![json!(gid), json!(0), json!("POS_SET")])
        .await;

    let _ = connection.call("aria2.saveSession", vec![]).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn aria2_retry_download(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
) -> Result<String, String> {
    validate_gid(&gid)?;
    retry_download_impl(&app, &service, &gid).await
}

fn record_dir_target(
    raw: &str,
    target_dir_keys: &mut HashSet<String>,
    dirs_to_delete: &mut Vec<PathBuf>,
    files_to_delete: &mut Vec<PathBuf>,
) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let p = PathBuf::from(trimmed);
    if p.is_file() {
        files_to_delete.push(p);
        files_to_delete.push(PathBuf::from(format!("{trimmed}.aria2")));
        return;
    }
    let key = normalize_path_key(trimmed);
    if target_dir_keys.insert(key) {
        dirs_to_delete.push(p);
        files_to_delete.push(PathBuf::from(format!(
            "{}.aria2",
            trimmed.trim_end_matches(&['\\', '/'][..])
        )));
    }
}

pub(crate) async fn purge_matching_downloads(
    app: &AppHandle,
    service: &Aria2Service,
    gid: Option<&str>,
    extra_dir: Option<&str>,
    download_url: Option<&str>,
    should_delete_files: bool,
) -> Result<(), String> {
    let mut target_gids: HashSet<String> = HashSet::new();
    let mut target_btihs: HashSet<String> = HashSet::new();
    let mut target_uris: HashSet<String> = HashSet::new();
    let mut target_dir_keys: HashSet<String> = HashSet::new();
    let mut files_to_delete: Vec<PathBuf> = Vec::new();
    let mut dirs_to_delete: Vec<PathBuf> = Vec::new();

    if let Some(d) = extra_dir {
        record_dir_target(d, &mut target_dir_keys, &mut dirs_to_delete, &mut files_to_delete);
    }
    if let Some(u) = download_url {
        let trimmed = u.trim();
        if !trimmed.is_empty() {
            target_uris.insert(trimmed.to_ascii_lowercase());
            if let Some(btih) = extract_btih(trimmed) {
                target_btihs.insert(btih);
            }
        }
    }

    let valid_primary_gid = gid.map(str::trim).filter(|g| validate_gid(g).is_ok());
    if let Some(g) = valid_primary_gid {
        target_gids.insert(g.to_owned());
    }

    let mut rpc_failed = false;
    let conn_opt = match service.connection(app) {
        Ok(c) => Some(c),
        Err(_) => {
            rpc_failed = true;
            None
        }
    };

    if let Some(ref connection) = conn_opt {
        if let Some(primary) = valid_primary_gid {
            if let Ok(status) = connection
                .call(
                    "aria2.tellStatus",
                    vec![
                        json!(primary),
                        json!(["dir", "files", "followedBy", "following", "infoHash"]),
                    ],
                )
                .await
            {
                if let Some(following) = status.get("following").and_then(Value::as_str) {
                    let s = following.trim();
                    if !s.is_empty() {
                        target_gids.insert(s.to_owned());
                    }
                }
                if let Some(followed_by) = status.get("followedBy").and_then(Value::as_array) {
                    for f in followed_by {
                        if let Some(s) = f.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                            target_gids.insert(s.to_owned());
                        }
                    }
                }
                if let Some(hash) = status.get("infoHash").and_then(Value::as_str) {
                    let h = hash.trim().to_ascii_lowercase();
                    if !h.is_empty() {
                        target_btihs.insert(h);
                    }
                }
                if let Some(dir_str) = status.get("dir").and_then(Value::as_str) {
                    record_dir_target(dir_str, &mut target_dir_keys, &mut dirs_to_delete, &mut files_to_delete);
                }
                if let Some(files) = status.get("files").and_then(Value::as_array) {
                    for f in files {
                        if let Some(path_str) = f.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                            files_to_delete.push(PathBuf::from(path_str));
                            files_to_delete.push(PathBuf::from(format!("{path_str}.aria2")));
                        }
                        if let Some(uris) = f.get("uris").and_then(Value::as_array) {
                            for u in uris {
                                if let Some(uri_str) = u.get("uri").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                                    target_uris.insert(uri_str.to_ascii_lowercase());
                                    if let Some(btih) = extract_btih(uri_str) {
                                        target_btihs.insert(btih);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Also scan all live/queued/stopped items for duplicate tasks sharing the same infoHash, URI, or directory
        let scan_keys = json!(["gid", "dir", "files", "followedBy", "following", "infoHash"]);
        if let Ok(results) = connection
            .multicall(vec![
                ("aria2.tellActive", vec![scan_keys.clone()]),
                ("aria2.tellWaiting", vec![json!(0), json!(1000), scan_keys.clone()]),
                ("aria2.tellStopped", vec![json!(0), json!(1000), scan_keys]),
            ])
            .await
        {
            for res in results {
                let Ok(Value::Array(items)) = res else { continue };
                for item in items {
                    let Some(item_gid) = item.get("gid").and_then(Value::as_str).map(str::trim) else {
                        continue;
                    };
                    let gid_hit = target_gids.contains(item_gid)
                        || item.get("following").and_then(Value::as_str).is_some_and(|f| target_gids.contains(f.trim()))
                        || item.get("followedBy").and_then(Value::as_array).is_some_and(|arr| {
                            arr.iter().filter_map(Value::as_str).any(|f| target_gids.contains(f.trim()))
                        });
                    let hash_hit = item
                        .get("infoHash")
                        .and_then(Value::as_str)
                        .is_some_and(|h| target_btihs.contains(&h.trim().to_ascii_lowercase()));
                    let dir_hit = item
                        .get("dir")
                        .and_then(Value::as_str)
                        .map(normalize_path_key)
                        .is_some_and(|d| !d.is_empty() && target_dir_keys.contains(&d));
                    let uri_hit = item.get("files").and_then(Value::as_array).is_some_and(|files| {
                        files.iter().any(|f| {
                            f.get("uris").and_then(Value::as_array).is_some_and(|uris| {
                                uris.iter().filter_map(|u| u.get("uri").and_then(Value::as_str)).any(|u| {
                                    target_uris.contains(&u.trim().to_ascii_lowercase())
                                        || extract_btih(u).is_some_and(|b| target_btihs.contains(&b))
                                })
                            })
                        })
                    });
                    if !(gid_hit || hash_hit || dir_hit || uri_hit) {
                        continue;
                    }
                    target_gids.insert(item_gid.to_owned());
                    if let Some(following) = item.get("following").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        target_gids.insert(following.to_owned());
                    }
                    if let Some(followed_by) = item.get("followedBy").and_then(Value::as_array) {
                        for f in followed_by {
                            if let Some(s) = f.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                                target_gids.insert(s.to_owned());
                            }
                        }
                    }
                    if let Some(dir_str) = item.get("dir").and_then(Value::as_str) {
                        record_dir_target(dir_str, &mut target_dir_keys, &mut dirs_to_delete, &mut files_to_delete);
                    }
                    if let Some(files) = item.get("files").and_then(Value::as_array) {
                        for f in files {
                            if let Some(path_str) = f.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                                files_to_delete.push(PathBuf::from(path_str));
                                files_to_delete.push(PathBuf::from(format!("{path_str}.aria2")));
                            }
                        }
                    }
                }
            }
        } else {
            rpc_failed = true;
        }

        if !target_gids.is_empty() {
            for target_gid in &target_gids {
                if connection.call("aria2.forceRemove", vec![json!(target_gid)]).await.is_err() {
                    // May already be stopped; ignore unless transport failure
                }
            }
            for target_gid in &target_gids {
                let _ = connection.call("aria2.removeDownloadResult", vec![json!(target_gid)]).await;
            }
            if connection.call("aria2.saveSession", vec![]).await.is_err() {
                rpc_failed = true;
            }
        }
    }

    if rpc_failed {
        if let Some(ref conn) = conn_opt {
            service.restart_if_matches(conn);
        }
    }

    let app_clone = app.clone();
    let session_file = aria2_app_data_dir(app).join("aria2.session");
    let filter = SessionFilter {
        gids: target_gids.iter().map(|g| g.to_ascii_lowercase()).collect(),
        btihs: target_btihs.clone(),
        uris: target_uris,
        dirs: target_dir_keys,
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        remove_from_session_file(&session_file, &filter);

        if should_delete_files {
            if rpc_failed {
                thread::sleep(Duration::from_millis(100));
            }

            let mut failures = Vec::new();
            for f in &files_to_delete {
                if let Err(err) = force_remove_file(f) {
                    failures.push(err);
                }
            }

            for dir in &dirs_to_delete {
                for hash in &target_btihs {
                    let torrent_meta = dir.join(format!("{hash}.torrent"));
                    let _ = force_remove_file(&torrent_meta);
                }
                if dir.exists() && is_safe_to_remove_directory(dir, &app_clone) {
                    if let Err(err) = force_remove_dir_all(dir) {
                        failures.push(err);
                    }
                }
            }

            if !failures.is_empty() {
                return Err(format!("Could not remove all download files: {}", failures.join("; ")));
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Purge cleanup task failed: {e}"))??;

    Ok(())
}

#[tauri::command]
pub(crate) async fn aria2_cancel_download(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
    delete_files: Option<bool>,
    extra_dir: Option<String>,
    download_url: Option<String>,
) -> Result<(), String> {
    let gid_trimmed = gid.trim();
    if validate_gid(gid_trimmed).is_err()
        && extra_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none()
        && download_url.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none()
    {
        return Err("A valid aria2 download ID or target path is required.".to_owned());
    }
    purge_matching_downloads(
        &app,
        &service,
        Some(gid_trimmed),
        extra_dir.as_deref(),
        download_url.as_deref(),
        delete_files.unwrap_or(true),
    )
    .await
}

#[tauri::command]
pub(crate) async fn aria2_shutdown(
    _app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
) -> Result<(), String> {
    let Some(connection) = service.existing_connection()? else {
        return Ok(());
    };
    let shutdown_result = connection.call("aria2.shutdown", vec![]).await;
    service.graceful_shutdown_async().await;
    shutdown_result.map(|_| ())
}

fn parse_aria2_status_item(item: &Value) -> Option<Aria2DownloadStatus> {
    if let Ok(status) = serde_json::from_value::<Aria2DownloadStatus>(item.clone()) {
        return Some(status);
    }
    let gid = match item.get("gid") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => return None,
    };
    let to_str = |k: &str| -> String {
        match item.get(k) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Bool(b)) => b.to_string(),
            _ => String::new(),
        }
    };
    Some(Aria2DownloadStatus {
        gid,
        status: to_str("status"),
        total_length: to_str("totalLength"),
        completed_length: to_str("completedLength"),
        download_speed: to_str("downloadSpeed"),
        upload_speed: to_str("uploadSpeed"),
        error_code: to_str("errorCode"),
        error_message: to_str("errorMessage"),
        dir: item.get("dir").and_then(Value::as_str).map(String::from),
        files: item
            .get("files")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|f| {
                        let path = f.get("path").and_then(Value::as_str).unwrap_or("").to_string();
                        if path.is_empty() {
                            None
                        } else {
                            Some(Aria2DownloadFile {
                                path,
                                length: f.get("length").and_then(Value::as_str).map(String::from),
                                completed_length: f.get("completedLength").and_then(Value::as_str).map(String::from),
                                uris: f.get("uris").and_then(Value::as_array).cloned().unwrap_or_default(),
                            })
                        }
                    })
                    .collect()
            })
            .unwrap_or_default(),
        bittorrent: item.get("bittorrent").cloned(),
        followed_by: item.get("followedBy").and_then(|v| {
            v.as_array().map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
        }),
        following: item.get("following").and_then(Value::as_str).map(String::from),
        num_seeders: item.get("numSeeders").map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        }),
        connections: item.get("connections").map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        }),
        info_hash: item.get("infoHash").and_then(Value::as_str).map(String::from),
        files_verified: None,
    })
}

fn looks_like_html_or_error_page(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(ext.as_str(), "html" | "htm" | "xml" | "svg" | "txt") {
        return true;
    }
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut buf = [0u8; 512];
    let Ok(n) = file.read(&mut buf) else {
        return false;
    };
    if n == 0 {
        return false;
    }
    let head = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
    let trimmed = head.trim_start();
    trimmed.starts_with("<!doctype html")
        || trimmed.starts_with("<html")
        || trimmed.starts_with("<head")
        || trimmed.starts_with("<title")
        || trimmed.starts_with("<script")
        || trimmed.starts_with("<?xml")
        || trimmed.starts_with("{\"error\"")
        || (head.contains("<html") && (head.contains("<body") || head.contains("cloudflare") || head.contains("captcha")))
}

fn has_aria2_control_file(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim_end_matches(&['\\', '/'][..]);
    if trimmed.is_empty() {
        return false;
    }
    Path::new(&format!("{trimmed}.aria2")).is_file()
}

pub(crate) fn verify_completed_download_on_disk(status: &mut Aria2DownloadStatus) {
    if status.status != "complete" {
        return;
    }

    let has_followed_by = status
        .followed_by
        .as_ref()
        .is_some_and(|list| !list.is_empty());
    if has_followed_by {
        status.files_verified = Some(false);
        return;
    }

    let total = status.total_length.trim().parse::<u64>().unwrap_or(0);
    let completed = status.completed_length.trim().parse::<u64>().unwrap_or(0);
    let is_torrent = status.bittorrent.is_some();

    let first_path_lower = status
        .files
        .first()
        .map(|f| f.path.to_ascii_lowercase())
        .unwrap_or_default();
    let bt_name_lower = status
        .bittorrent
        .as_ref()
        .and_then(|bt| bt.get("info"))
        .and_then(|info| info.get("name"))
        .and_then(Value::as_str)
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let is_metadata_stub = is_torrent
        && (first_path_lower.contains("[memory]")
            || first_path_lower.contains("[metadata]")
            || bt_name_lower.contains("[memory]")
            || bt_name_lower.contains("[metadata]")
            || first_path_lower.ends_with(".torrent"));

    if total == 0 || completed < total {
        status.status = "error".to_owned();
        status.error_code = "7".to_owned();
        status.error_message = "Download stopped before finishing all bytes.".to_owned();
        status.files_verified = Some(false);
        return;
    }

    if is_metadata_stub && total < 10 * 1024 * 1024 {
        status.status = "error".to_owned();
        status.error_code = "7".to_owned();
        status.error_message = "Magnet metadata finished without starting the payload download.".to_owned();
        status.files_verified = Some(false);
        return;
    }

    if let Some(dir_str) = status.dir.as_deref() {
        let dir_path = Path::new(dir_str);
        if has_aria2_control_file(dir_path) {
            status.status = "error".to_owned();
            status.error_code = "7".to_owned();
            status.error_message = "Incomplete download control file (.aria2) still present on disk.".to_owned();
            status.files_verified = Some(false);
            return;
        }
    }

    for file in &status.files {
        let p_str = file.path.trim();
        if p_str.is_empty() || p_str.starts_with('[') {
            continue;
        }
        let p = Path::new(p_str);
        if has_aria2_control_file(p) {
            status.status = "error".to_owned();
            status.error_code = "7".to_owned();
            status.error_message = "Incomplete download control file (.aria2) still present on disk.".to_owned();
            status.files_verified = Some(false);
            return;
        }
    }

    if !is_torrent {
        if total < 100 * 1024 {
            status.status = "error".to_owned();
            status.error_code = "28".to_owned();
            status.error_message =
                "Mirror link expired or returned an error page instead of the game download.".to_owned();
            status.files_verified = Some(false);
            return;
        }

        let mut verified_any = false;
        for file in &status.files {
            let p_str = file.path.trim();
            if p_str.is_empty() {
                continue;
            }
            let p = Path::new(p_str);
            if p.is_file() {
                let actual_len = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
                let expected_len = file
                    .length
                    .as_deref()
                    .and_then(|s| s.trim().parse::<u64>().ok())
                    .unwrap_or(total);
                if actual_len < expected_len || actual_len == 0 {
                    status.status = "error".to_owned();
                    status.error_code = "7".to_owned();
                    status.error_message =
                        "Downloaded file on disk is incomplete compared to expected size.".to_owned();
                    status.files_verified = Some(false);
                    return;
                }
                if looks_like_html_or_error_page(p) {
                    status.status = "error".to_owned();
                    status.error_code = "28".to_owned();
                    status.error_message =
                        "Mirror returned an HTML error or anti-bot page instead of the game file. Try another mirror or torrent."
                            .to_owned();
                    status.files_verified = Some(false);
                    return;
                }
                verified_any = true;
            }
        }
        status.files_verified = Some(verified_any);
        return;
    }

    // For BitTorrent: verify any files still on disk match expected lengths and aren't empty/truncated
    let mut existing_verified = 0usize;
    let mut missing_expected = 0usize;
    for file in &status.files {
        let p_str = file.path.trim();
        if p_str.is_empty() || p_str.starts_with('[') {
            continue;
        }
        let expected_len = file
            .length
            .as_deref()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0);
        let done_len = file
            .completed_length
            .as_deref()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(expected_len);
        if expected_len == 0 || done_len < expected_len {
            continue;
        }
        let p = Path::new(p_str);
        if let Ok(meta) = std::fs::metadata(p) {
            if meta.len() < expected_len {
                status.status = "error".to_owned();
                status.error_code = "7".to_owned();
                status.error_message =
                    "Downloaded torrent file on disk is smaller than expected.".to_owned();
                status.files_verified = Some(false);
                return;
            }
            existing_verified += 1;
        } else {
            missing_expected += 1;
        }
    }

    if existing_verified > 0 && missing_expected > 0 {
        // Partial files present on disk while other expected payload files are missing -> incomplete
        status.status = "error".to_owned();
        status.error_code = "7".to_owned();
        status.error_message = "Some downloaded torrent files are missing on disk.".to_owned();
        status.files_verified = Some(false);
        return;
    }

    status.files_verified = Some(existing_verified > 0);
}

#[tauri::command]
pub(crate) async fn aria2_list_downloads(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
) -> Result<Vec<Aria2DownloadStatus>, String> {
    let connection = service.connection(&app)?;
    let keys = json!([
        "gid",
        "status",
        "totalLength",
        "completedLength",
        "downloadSpeed",
        "uploadSpeed",
        "errorCode",
        "errorMessage",
        "dir",
        "files",
        "bittorrent",
        "followedBy",
        "following",
        "numSeeders",
        "connections",
        "infoHash"
    ]);

    let (active_res, waiting_res, stopped_res) = if let Ok(batch) = connection
        .multicall(vec![
            ("aria2.tellActive", vec![keys.clone()]),
            ("aria2.tellWaiting", vec![json!(0), json!(1000), keys.clone()]),
            ("aria2.tellStopped", vec![json!(0), json!(1000), keys.clone()]),
        ])
        .await
    {
        let mut iter = batch.into_iter();
        (
            iter.next().unwrap_or_else(|| Err("missing active".to_owned())),
            iter.next().unwrap_or_else(|| Err("missing waiting".to_owned())),
            iter.next().unwrap_or_else(|| Err("missing stopped".to_owned())),
        )
    } else {
        (
            connection.call("aria2.tellActive", vec![keys.clone()]).await,
            connection.call("aria2.tellWaiting", vec![json!(0), json!(1000), keys.clone()]).await,
            connection.call("aria2.tellStopped", vec![json!(0), json!(1000), keys]).await,
        )
    };

    if active_res.is_err() && waiting_res.is_err() {
        return Err("Could not query active or waiting downloads from aria2 engine.".to_owned());
    }

    let mut all = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let mut add_items = |val: &Value| {
        if let Some(list) = val.as_array() {
            for item in list {
                if let Some(mut status) = parse_aria2_status_item(item) {
                    if seen.insert(status.gid.clone()) {
                        verify_completed_download_on_disk(&mut status);
                        all.push(status);
                    }
                }
            }
        }
    };

    if let Ok(ref active) = active_res {
        add_items(active);
    }
    if let Ok(ref waiting) = waiting_res {
        add_items(waiting);
    }
    if let Ok(ref stopped) = stopped_res {
        add_items(stopped);
    }

    Ok(all)
}

#[tauri::command]
pub(crate) async fn aria2_remove_download_result(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
) -> Result<(), String> {
    validate_gid(&gid)?;
    if let Ok(connection) = service.connection(&app) {
        let _ = connection.call("aria2.removeDownloadResult", vec![json!(gid)]).await;
        let _ = connection.call("aria2.saveSession", vec![]).await;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn aria2_get_default_download_directory(app: AppHandle) -> String {
    resolve_default_download_directory(&app)
        .to_string_lossy()
        .into_owned()
}

#[tauri::command]
pub(crate) fn aria2_pick_download_folder() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("Select Download Destination Folder")
        .pick_folder()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) async fn aria2_pause_all(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
) -> Result<(), String> {
    let connection = service.connection(&app)?;
    if connection.call("aria2.forcePauseAll", vec![]).await.is_err() {
        let _ = connection.call("aria2.pauseAll", vec![]).await;
    }
    let _ = connection.call("aria2.saveSession", vec![]).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn aria2_resume_all(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
) -> Result<(), String> {
    let connection = service.connection(&app)?;
    let _ = connection.call("aria2.unpauseAll", vec![]).await;
    let _ = connection.call("aria2.saveSession", vec![]).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn aria2_purge_completed(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
) -> Result<(), String> {
    let connection = service.connection(&app)?;
    let _ = connection.call("aria2.purgeDownloadResult", vec![]).await;
    let _ = connection.call("aria2.saveSession", vec![]).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn aria2_open_download_directory(
    app: AppHandle,
) -> Result<(), String> {
    let dir = resolve_default_download_directory(&app);
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .creation_flags(0x08000000)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open download folder: {e}"))
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open download folder: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_gid() {
        assert!(validate_gid("2089b05e0a3d4f01").is_ok());
        assert!(validate_gid("a1b2c3d4e5f60718").is_ok());
        assert!(validate_gid("").is_err());
        assert!(validate_gid("not_hex!").is_err());
        assert!(validate_gid("1234567890abcdef01").is_err());
    }

    #[test]
    fn test_generate_rpc_secret() {
        let secret = generate_rpc_secret();
        assert_eq!(secret.len(), 16);
        assert!(secret.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn test_extract_btih_and_sanitize_session() {
        let sample = concat!(
            "magnet:?xt=urn:btih:5ea0f2bb95a2f71f1f7b433045bcb43d3ef7cd4b&dn=GameA\r\n",
            " gid=1111111111111111\r\n",
            " dir=C:\\Downloads\\GameA\r\n",
            " file-allocation=none\r\n",
            "magnet:?xt=urn:btih:5EA0F2BB95A2F71F1F7B433045BCB43D3EF7CD4B&dn=GameA_dup\r\n",
            " gid=2222222222222222\r\n",
            " dir=C:\\Downloads\\GameA\r\n",
            " file-allocation=none\r\n",
            "https://example.com/file.zip\r\n",
            " gid=3333333333333333\r\n",
            " dir=C:\\Downloads\\OtherGame\r\n"
        );
        let deduped = sanitize_session_content(sample, Some("falloc"), None);
        assert!(!deduped.contains("gid=1111111111111111"));
        assert!(deduped.contains("gid=2222222222222222"));
        assert!(deduped.contains("file-allocation=falloc"));
        assert!(deduped.contains("gid=3333333333333333"));

        let mut drop = SessionFilter::default();
        drop.btihs.insert("5ea0f2bb95a2f71f1f7b433045bcb43d3ef7cd4b".to_owned());
        let purged = sanitize_session_content(&deduped, None, Some(&drop));
        assert!(!purged.contains("5ea0f2bb"));
        assert!(!purged.contains("gid=2222222222222222"));
        assert!(purged.contains("gid=3333333333333333"));
    }

    #[test]
    fn test_force_remove_dir_all_clears_readonly() {
        let dir = std::env::temp_dir().join(format!("ds_aria2_rm_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let file = dir.join("sub").join("locked.bin");
        std::fs::write(&file, b"hello").unwrap();
        let mut perms = std::fs::metadata(&file).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&file, perms).unwrap();

        assert!(force_remove_dir_all(&dir).unwrap());
        assert!(!dir.exists());
    }

    #[test]
    fn test_recommended_allocation_never_uses_falloc_without_admin() {
        let alloc = recommended_file_allocation(&std::env::temp_dir());
        assert_ne!(alloc, "falloc");
    }

    #[test]
    fn test_should_reset_dht_file_on_corrupt_or_empty() {
        let dir = std::env::temp_dir().join(format!("ds_dht_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dht = dir.join("dht.dat");
        let log = dir.join("aria2.log");

        std::fs::write(&dht, b"").unwrap();
        assert!(should_reset_dht_file(&dht, &log));

        std::fs::write(&dht, vec![1u8; 128]).unwrap();
        std::fs::write(&log, b"2026-12-09 [NOTICE] startup ok\n").unwrap();
        assert!(!should_reset_dht_file(&dht, &log));

        std::fs::write(
            &log,
            b"2026-12-09 [ERROR] Failed to load DHT routing table from dht.dat\n",
        )
        .unwrap();
        assert!(should_reset_dht_file(&dht, &log));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_verify_completed_download_rejects_html_truncated_and_aria2_control_files() {
        let dir = std::env::temp_dir().join(format!("ds_verify_dl_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let make_http = |path: &Path, total: u64, completed: u64| Aria2DownloadStatus {
            gid: "abcd1234abcd1234".to_owned(),
            status: "complete".to_owned(),
            total_length: total.to_string(),
            completed_length: completed.to_string(),
            download_speed: "0".to_owned(),
            upload_speed: "0".to_owned(),
            error_code: String::new(),
            error_message: String::new(),
            dir: Some(dir.to_string_lossy().into_owned()),
            files: vec![Aria2DownloadFile {
                path: path.to_string_lossy().into_owned(),
                length: Some(total.to_string()),
                completed_length: Some(completed.to_string()),
                uris: vec![],
            }],
            bittorrent: None,
            followed_by: None,
            following: None,
            num_seeders: None,
            connections: None,
            info_hash: None,
            files_verified: None,
        };

        // 1. Disguised >100KB HTML error page saved with .rar extension
        let fake_rar = dir.join("Game-SteamRIP.rar");
        let mut html = b"<!DOCTYPE html><html><body>Cloudflare error</body></html>".to_vec();
        html.resize(150_000, b' ');
        std::fs::write(&fake_rar, &html).unwrap();
        let mut st_html = make_http(&fake_rar, 150_000, 150_000);
        verify_completed_download_on_disk(&mut st_html);
        assert_eq!(st_html.status, "error");
        assert_eq!(st_html.files_verified, Some(false));

        // 2. Truncated archive on disk (< expected total)
        let real_rar = dir.join("ValidGame.rar");
        std::fs::write(&real_rar, vec![0x52u8; 200_000]).unwrap();
        let mut st_trunc = make_http(&real_rar, 500_000, 500_000);
        verify_completed_download_on_disk(&mut st_trunc);
        assert_eq!(st_trunc.status, "error");

        // 3. Leftover .aria2 sidecar control file
        std::fs::write(&real_rar, vec![0x52u8; 200_000]).unwrap();
        let control = dir.join("ValidGame.rar.aria2");
        std::fs::write(&control, b"ctrl").unwrap();
        let mut st_ctrl = make_http(&real_rar, 200_000, 200_000);
        verify_completed_download_on_disk(&mut st_ctrl);
        assert_eq!(st_ctrl.status, "error");
        let _ = std::fs::remove_file(&control);

        // 4. Genuine complete archive passes verification
        let mut st_ok = make_http(&real_rar, 200_000, 200_000);
        verify_completed_download_on_disk(&mut st_ok);
        assert_eq!(st_ok.status, "complete");
        assert_eq!(st_ok.files_verified, Some(true));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
