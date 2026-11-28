use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::hash_map::RandomState,
    hash::{BuildHasher, Hash, Hasher},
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
}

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
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("Could not reserve a local aria2 port: {error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("Could not read the local aria2 port: {error}"))?
            .port();
        drop(listener);

        let secret = generate_rpc_secret();
        let endpoint = format!("http://127.0.0.1:{port}/jsonrpc");
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|error| format!("Could not initialize aria2 RPC: {error}"))?;

        let app_data_dir = app
            .path()
            .app_data_dir()
            .ok()
            .unwrap_or_else(|| std::env::temp_dir().join("DeadStream"));
        let _ = std::fs::create_dir_all(&app_data_dir);
        let session_file = app_data_dir.join("aria2.session");
        let dht_file = app_data_dir.join("dht.dat");
        let log_file = app_data_dir.join("aria2.log");

        // Protect against zero-length or corrupted session file crashing aria2 on startup
        if session_file.exists() {
            if let Ok(meta) = std::fs::metadata(&session_file) {
                if meta.len() == 0 {
                    let _ = std::fs::remove_file(&session_file);
                    let _ = std::fs::File::create(&session_file);
                } else if let Ok(content) = std::fs::read_to_string(&session_file) {
                    let cleaned: Vec<String> = content
                        .lines()
                        .filter_map(|line| {
                            let trimmed = line.trim();
                            if trimmed.starts_with("check-integrity=")
                                || trimmed.starts_with("conditional-get=")
                                || trimmed.starts_with("file-allocation=")
                                || trimmed.starts_with("force-save=")
                            {
                                None
                            } else if trimmed == "bt-save-metadata=false" {
                                Some(" bt-save-metadata=true".to_string())
                            } else if trimmed == "follow-torrent=mem" {
                                Some(" follow-torrent=true".to_string())
                            } else {
                                Some(line.to_string())
                            }
                        })
                        .collect();
                    let _ = std::fs::write(&session_file, cleaned.join("\r\n"));
                }
            }
        } else {
            let _ = std::fs::File::create(&session_file);
        }

        let mut command = Command::new(&executable);
        command
            .arg("--no-conf=true")
            .arg("--enable-rpc=true")
            .arg("--rpc-listen-all=false")
            .arg("--rpc-secure=false")
            .arg("--rpc-allow-origin-all=false")
            .arg(format!("--rpc-listen-port={port}"))
            .arg(format!("--rpc-secret={secret}"))
            .arg("--max-concurrent-downloads=1")
            .arg("--max-connection-per-server=16")
            .arg("--split=16")
            .arg("--min-split-size=4M")
            .arg("--max-tries=0")
            .arg("--retry-wait=3")
            .arg("--connect-timeout=15")
            .arg("--timeout=30")
            .arg("--max-file-not-found=0")
            .arg("--continue=true")
            .arg("--auto-save-interval=5")
            .arg(format!("--save-session={}", session_file.to_string_lossy()))
            .arg("--save-session-interval=5")
            .arg(format!("--input-file={}", session_file.to_string_lossy()))
            .arg("--allow-overwrite=true")
            .arg("--auto-file-renaming=false")
            .arg("--file-allocation=none")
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
            .arg("--bt-tracker=udp://tracker.opentrackr.org:1337/announce,http://tracker.opentrackr.org:1337/announce,udp://open.stealth.si:80/announce,udp://tracker.torrent.eu.org:451/announce,udp://tracker.moeking.me:6969/announce,udp://opentor.net:6969/announce,udp://tracker.dler.org:6969/announce,udp://explodie.org:6969/announce,udp://tracker.openbittorrent.com:6969/announce")
            .arg("--seed-time=0")
            .arg("--bt-max-peers=120")
            .arg("--peer-agent=DeadStream/0.1")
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
        // Purge any stale completed/stopped results from previous sessions so dead tasks never recreate folders
        let startup_conn = connection.clone();
        tauri::async_runtime::spawn(async move {
            let _ = startup_conn.call("aria2.purgeDownloadResult", vec![]).await;
            let _ = startup_conn.call("aria2.saveSession", vec![]).await;
        });
        *process_guard = Some(running);
        Ok(connection)
    }

    pub(crate) fn graceful_shutdown(&self) {
        if let Ok(mut guard) = self.process.lock() {
            if let Some(mut running) = guard.take() {
                let connection = running.connection.clone();
                let _ = tauri::async_runtime::block_on(async {
                    let _ = connection.call("aria2.saveSession", vec![]).await;
                    let _ = connection.call("aria2.shutdown", vec![]).await;
                });

                let start = std::time::Instant::now();
                while start.elapsed() < Duration::from_millis(1500) {
                    if let Ok(Some(_)) = running.child.try_wait() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }

                let _ = running.child.kill();
                let _ = running.child.wait();
            }
        }
    }

    pub(crate) fn terminate(&self) {
        self.graceful_shutdown();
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
    async fn call(&self, method: &str, mut params: Vec<Value>) -> Result<Value, String> {
        params.insert(0, Value::String(format!("token:{}", self.secret)));
        let request_id = RPC_REQUEST_ID.fetch_add(1, Ordering::Relaxed);
        let response = self
            .client
            .post(&self.endpoint)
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
    let mut options = serde_json::Map::new();
    options.insert("dir".to_owned(), json!(destination.to_string_lossy()));
    options.insert("continue".to_owned(), json!("true"));
    options.insert("max-connection-per-server".to_owned(), json!("16"));
    options.insert("split".to_owned(), json!("16"));
    options.insert("min-split-size".to_owned(), json!("4M"));
    options.insert("max-tries".to_owned(), json!("0"));
    options.insert("retry-wait".to_owned(), json!("3"));
    options.insert("connect-timeout".to_owned(), json!("15"));
    options.insert("timeout".to_owned(), json!("30"));
    options.insert("max-file-not-found".to_owned(), json!("0"));
    options.insert("auto-save-interval".to_owned(), json!("5"));
    let allow_overwrite = request.allow_overwrite.unwrap_or(true);
    options.insert(
        "allow-overwrite".to_owned(),
        json!(allow_overwrite.to_string()),
    );
    options.insert(
        "auto-file-renaming".to_owned(),
        json!((!allow_overwrite).to_string()),
    );
    options.insert("http-accept-gzip".to_owned(), json!("true"));
    options.insert("remote-time".to_owned(), json!("true"));
    options.insert("reuse-uri".to_owned(), json!("true"));
    options.insert("file-allocation".to_owned(), json!("none"));
    options.insert(
        "user-agent".to_owned(),
        json!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"),
    );

    let is_torrent = urls.iter().any(|u| u.starts_with("magnet:") || u.ends_with(".torrent"));
    if is_torrent {
        options.insert("check-integrity".to_owned(), json!("false"));
        options.insert("bt-enable-lpd".to_owned(), json!("true"));
        options.insert("enable-dht".to_owned(), json!("true"));
        options.insert("bt-save-metadata".to_owned(), json!("true"));
        options.insert("bt-load-saved-metadata".to_owned(), json!("true"));
        options.insert("follow-torrent".to_owned(), json!("true"));
        options.insert("allow-overwrite".to_owned(), json!("true"));
        options.insert("auto-file-renaming".to_owned(), json!("false"));
        options.insert("bt-prioritize-piece".to_owned(), json!("head,tail"));
        options.insert("bt-max-peers".to_owned(), json!("120"));
        options.insert("seed-time".to_owned(), json!("0"));
        options.insert(
            "bt-tracker".to_owned(),
            json!("udp://tracker.opentrackr.org:1337/announce,http://tracker.opentrackr.org:1337/announce,udp://open.stealth.si:80/announce,udp://tracker.torrent.eu.org:451/announce,udp://tracker.moeking.me:6969/announce,udp://opentor.net:6969/announce,udp://tracker.dler.org:6969/announce,udp://explodie.org:6969/announce,udp://tracker.openbittorrent.com:6969/announce"),
        );
    } else {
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

    if let Some(file_name) = request.file_name.as_deref() {
        options.insert("out".to_owned(), json!(file_name.trim()));
    }
    let result = connection
        .call("aria2.addUri", vec![json!(urls), Value::Object(options)])
        .await?;
    let gid = result
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "aria2 did not return a download ID.".to_owned())?;
    let _ = connection.call("aria2.saveSession", vec![]).await;
    Ok(gid)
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
    serde_json::from_value(result)
        .map_err(|error| format!("aria2 returned an invalid download status: {error}"))
}

fn is_safe_to_remove_directory(dir: &Path, app: &AppHandle) -> bool {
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

    // Re-add download with continue enabled
    let mut options = serde_json::Map::new();
    if let Some(ref d) = dir {
        options.insert("dir".to_owned(), json!(d));
    }
    options.insert("continue".to_owned(), json!("true"));
    options.insert("max-connection-per-server".to_owned(), json!("16"));
    options.insert("split".to_owned(), json!("16"));
    options.insert("min-split-size".to_owned(), json!("4M"));
    options.insert("max-tries".to_owned(), json!("0"));
    options.insert("retry-wait".to_owned(), json!("3"));
    options.insert("connect-timeout".to_owned(), json!("15"));
    options.insert("timeout".to_owned(), json!("30"));
    options.insert("max-file-not-found".to_owned(), json!("0"));
    options.insert("auto-save-interval".to_owned(), json!("5"));
    options.insert("allow-overwrite".to_owned(), json!("true"));
    options.insert("auto-file-renaming".to_owned(), json!("false"));
    options.insert("http-accept-gzip".to_owned(), json!("true"));
    options.insert("remote-time".to_owned(), json!("true"));
    options.insert("reuse-uri".to_owned(), json!("true"));
    options.insert("file-allocation".to_owned(), json!("none"));
    options.insert(
        "user-agent".to_owned(),
        json!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"),
    );

    let is_torrent = urls.iter().any(|u| u.starts_with("magnet:") || u.ends_with(".torrent"));
    if is_torrent {
        options.insert("check-integrity".to_owned(), json!("false"));
        options.insert("bt-enable-lpd".to_owned(), json!("true"));
        options.insert("enable-dht".to_owned(), json!("true"));
        options.insert("bt-save-metadata".to_owned(), json!("true"));
        options.insert("bt-load-saved-metadata".to_owned(), json!("true"));
        options.insert("follow-torrent".to_owned(), json!("true"));
        options.insert("allow-overwrite".to_owned(), json!("true"));
        options.insert("auto-file-renaming".to_owned(), json!("false"));
        options.insert("bt-prioritize-piece".to_owned(), json!("head,tail"));
        options.insert("bt-max-peers".to_owned(), json!("120"));
        options.insert("seed-time".to_owned(), json!("0"));
        options.insert(
            "bt-tracker".to_owned(),
            json!("udp://tracker.opentrackr.org:1337/announce,http://tracker.opentrackr.org:1337/announce,udp://open.stealth.si:80/announce,udp://tracker.torrent.eu.org:451/announce,udp://tracker.moeking.me:6969/announce,udp://opentor.net:6969/announce,udp://tracker.dler.org:6969/announce,udp://explodie.org:6969/announce,udp://tracker.openbittorrent.com:6969/announce"),
        );
    } else {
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

    let result = connection
        .call("aria2.addUri", vec![json!(urls), Value::Object(options)])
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

#[tauri::command]
pub(crate) async fn aria2_cancel_download(
    app: AppHandle,
    service: tauri::State<'_, Aria2Service>,
    gid: String,
    delete_files: Option<bool>,
) -> Result<(), String> {
    validate_gid(&gid)?;
    let connection = service.connection(&app)?;
    let should_delete_files = delete_files.unwrap_or(true);

    let mut related_gids = vec![gid.clone()];
    let mut files_to_delete = Vec::new();
    let mut dir_to_delete = None;

    if let Ok(status) = connection
        .call(
            "aria2.tellStatus",
            vec![
                json!(gid),
                json!(["dir", "files", "followedBy", "following"]),
            ],
        )
        .await
    {
        if let Some(following) = status.get("following").and_then(Value::as_str) {
            let s = following.trim();
            if !s.is_empty() {
                related_gids.push(s.to_string());
            }
        }
        if let Some(followed_by) = status.get("followedBy").and_then(Value::as_array) {
            for f in followed_by {
                if let Some(s) = f.as_str() {
                    let st = s.trim();
                    if !st.is_empty() {
                        related_gids.push(st.to_string());
                    }
                }
            }
        }
        if let Some(dir_str) = status.get("dir").and_then(Value::as_str) {
            let trimmed = dir_str.trim();
            if !trimmed.is_empty() {
                dir_to_delete = Some(PathBuf::from(trimmed));
            }
        }
        if let Some(files) = status.get("files").and_then(Value::as_array) {
            for f in files {
                if let Some(path_str) = f.get("path").and_then(Value::as_str) {
                    let trimmed = path_str.trim();
                    if !trimmed.is_empty() {
                        let p = PathBuf::from(trimmed);
                        files_to_delete.push(p);
                        files_to_delete.push(PathBuf::from(format!("{trimmed}.aria2")));
                    }
                }
            }
        }
    }

    for other_gid in &related_gids {
        if other_gid == &gid {
            continue;
        }
        if let Ok(other_status) = connection
            .call(
                "aria2.tellStatus",
                vec![json!(other_gid), json!(["dir", "files"])],
            )
            .await
        {
            if dir_to_delete.is_none() {
                if let Some(dir_str) = other_status.get("dir").and_then(Value::as_str) {
                    let trimmed = dir_str.trim();
                    if !trimmed.is_empty() {
                        dir_to_delete = Some(PathBuf::from(trimmed));
                    }
                }
            }
            if let Some(files) = other_status.get("files").and_then(Value::as_array) {
                for f in files {
                    if let Some(path_str) = f.get("path").and_then(Value::as_str) {
                        let trimmed = path_str.trim();
                        if !trimmed.is_empty() {
                            let p = PathBuf::from(trimmed);
                            files_to_delete.push(p);
                            files_to_delete.push(PathBuf::from(format!("{trimmed}.aria2")));
                        }
                    }
                }
            }
        }
    }

    // 1. Forcibly remove from aria2
    for target_gid in &related_gids {
        let _ = connection.call("aria2.forceRemove", vec![json!(target_gid)]).await;
    }
    std::thread::sleep(Duration::from_millis(100));
    for target_gid in &related_gids {
        let _ = connection.call("aria2.removeDownloadResult", vec![json!(target_gid)]).await;
    }

    let _ = connection.call("aria2.saveSession", vec![]).await;

    // 2. Delete downloaded files and directories if requested
    if should_delete_files {
        // Small delay to let aria2 close any open file handles on Windows
        std::thread::sleep(Duration::from_millis(80));

        // Delete explicit files and .aria2 control files
        for f in &files_to_delete {
            if f.is_file() {
                let _ = std::fs::remove_file(f);
            }
        }

        // If a dedicated safe game directory was created for this download, remove it and all contents
        if let Some(dir) = dir_to_delete {
            if is_safe_to_remove_directory(&dir, &app) {
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
    }

    Ok(())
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
    service.terminate();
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
    })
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

    let active_res = connection.call("aria2.tellActive", vec![keys.clone()]).await;
    let waiting_res = connection
        .call("aria2.tellWaiting", vec![json!(0), json!(100), keys.clone()])
        .await;
    let stopped_res = connection
        .call("aria2.tellStopped", vec![json!(0), json!(100), keys])
        .await;

    if active_res.is_err() && waiting_res.is_err() {
        return Err("Could not query active or waiting downloads from aria2 engine.".to_owned());
    }

    let mut all = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let mut add_items = |val: &Value| {
        if let Some(list) = val.as_array() {
            for item in list {
                if let Some(status) = parse_aria2_status_item(item) {
                    if seen.insert(status.gid.clone()) {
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
}
