use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};

#[cfg(windows)]
use std::ffi::OsStr;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;

pub(crate) struct SingleInstanceGuard {
    #[cfg(windows)]
    mutex_handle: windows_sys::Win32::Foundation::HANDLE,
    lock_file: PathBuf,
    listener: Option<TcpListener>,
    secret: String,
}

#[cfg(windows)]
unsafe impl Send for SingleInstanceGuard {}
#[cfg(windows)]
unsafe impl Sync for SingleInstanceGuard {}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        self.listener.take();
        if let Ok(contents) = fs::read_to_string(&self.lock_file) {
            let pid_prefix = format!("{}:", std::process::id());
            if contents.starts_with(&pid_prefix) {
                let _ = fs::remove_file(&self.lock_file);
            }
        }
        #[cfg(windows)]
        unsafe {
            if !self.mutex_handle.is_null() {
                windows_sys::Win32::Foundation::CloseHandle(self.mutex_handle);
            }
        }
    }
}

pub(crate) enum SingleInstanceAcquire {
    Primary(SingleInstanceGuard),
    AlreadyRunning,
}

fn default_lock_file_path() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("DeadStream").join("instance.lock")
}

fn generate_wakeup_secret() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hash, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};

    let mut hasher = RandomState::new().build_hasher();
    std::process::id().hash(&mut hasher);
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

#[cfg(windows)]
fn try_create_named_mutex(mutex_name: &str) -> Result<Option<windows_sys::Win32::Foundation::HANDLE>, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let wide: Vec<u16> = OsStr::new(mutex_name)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let handle = unsafe { CreateMutexW(std::ptr::null(), 0, wide.as_ptr()) };
    if handle.is_null() {
        return Err("Failed to create single-instance mutex.".to_owned());
    }
    let last_err = unsafe { GetLastError() };
    if last_err == ERROR_ALREADY_EXISTS {
        unsafe {
            CloseHandle(handle);
        }
        return Ok(None);
    }
    Ok(Some(handle))
}

fn notify_running_instance(lock_file: &Path) {
    let Ok(raw) = fs::read_to_string(lock_file) else {
        return;
    };
    let mut parts = raw.trim().splitn(3, ':');
    let pid = parts.next().and_then(|s| s.parse::<u32>().ok());
    let port = parts.next().and_then(|s| s.parse::<u16>().ok());
    let secret = parts.next().unwrap_or("").trim();

    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
        unsafe {
            let _ = AllowSetForegroundWindow(pid.unwrap_or(ASFW_ANY));
        }
    }

    let Some(port) = port else {
        return;
    };
    if secret.is_empty() {
        return;
    }

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    if let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) {
        let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
        let _ = stream.write_all(secret.as_bytes());
        let _ = stream.flush();
    }
}

pub(crate) fn acquire_single_instance_with(
    mutex_name: &str,
    lock_file: PathBuf,
    grace_attempts: usize,
) -> SingleInstanceAcquire {
    #[cfg(windows)]
    let mut acquired_handle = None;

    #[cfg(windows)]
    for attempt in 0..grace_attempts.max(1) {
        match try_create_named_mutex(mutex_name) {
            Ok(Some(handle)) => {
                acquired_handle = Some(handle);
                break;
            }
            Ok(None) => {
                if attempt + 1 < grace_attempts.max(1) {
                    std::thread::sleep(Duration::from_millis(60));
                }
            }
            Err(_) => {
                // Fall back to allowing startup only if OS mutex creation itself fails
                return SingleInstanceAcquire::Primary(SingleInstanceGuard {
                    mutex_handle: std::ptr::null_mut(),
                    lock_file,
                    listener: None,
                    secret: String::new(),
                });
            }
        }
    }

    #[cfg(windows)]
    let Some(mutex_handle) = acquired_handle else {
        notify_running_instance(&lock_file);
        return SingleInstanceAcquire::AlreadyRunning;
    };

    if let Some(parent) = lock_file.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let secret = generate_wakeup_secret();
    let listener = TcpListener::bind(("127.0.0.1", 0)).ok();
    if let Some(ref l) = listener {
        if let Ok(addr) = l.local_addr() {
            let info = format!("{}:{}:{}", std::process::id(), addr.port(), secret);
            let _ = fs::write(&lock_file, info);
        }
    }

    SingleInstanceAcquire::Primary(SingleInstanceGuard {
        #[cfg(windows)]
        mutex_handle,
        lock_file,
        listener,
        secret,
    })
}

pub(crate) fn acquire_single_instance() -> SingleInstanceAcquire {
    acquire_single_instance_with(
        "Local\\DeadStream_SingleInstance_v1",
        default_lock_file_path(),
        6,
    )
}

impl SingleInstanceGuard {
    pub(crate) fn start_wakeup_listener<F>(&mut self, on_focus: F)
    where
        F: Fn() + Send + 'static,
    {
        let Some(listener) = self.listener.take() else {
            return;
        };
        let expected_secret = self.secret.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
                let mut buf = [0u8; 64];
                if let Ok(n) = stream.read(&mut buf) {
                    if let Ok(received) = std::str::from_utf8(&buf[..n]) {
                        if !expected_secret.is_empty() && received.trim() == expected_secret {
                            on_focus();
                        }
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_single_instance_blocks_second_launch_and_releases_on_drop() {
        let dir = std::env::temp_dir().join(format!("ds_single_inst_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let lock_file = dir.join("instance.lock");
        let mutex_name = format!("Local\\DeadStream_Test_SingleInstance_{}", std::process::id());

        let first = match acquire_single_instance_with(&mutex_name, lock_file.clone(), 1) {
            SingleInstanceAcquire::Primary(guard) => guard,
            SingleInstanceAcquire::AlreadyRunning => panic!("first acquire should succeed"),
        };

        assert!(matches!(
            acquire_single_instance_with(&mutex_name, lock_file.clone(), 1),
            SingleInstanceAcquire::AlreadyRunning
        ));

        drop(first);

        let third = acquire_single_instance_with(&mutex_name, lock_file.clone(), 1);
        assert!(matches!(third, SingleInstanceAcquire::Primary(_)));

        drop(third);
        let _ = fs::remove_dir_all(&dir);
    }
}
