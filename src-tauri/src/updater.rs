use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

static UPDATER_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn updater_client() -> &'static reqwest::Client {
    UPDATER_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(6))
            .user_agent("DeadSteam-Client/1.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// Retrieve authentication token if running on a developer machine or if configured in environment.
/// This allows testing releases on private repositories seamlessly before making them public.
fn get_auth_token() -> Option<String> {
    if let Ok(tok) = std::env::var("GITHUB_TOKEN") {
        let t = tok.trim().to_string();
        if !t.is_empty() {
            return Some(t);
        }
    }
    if let Ok(tok) = std::env::var("GH_TOKEN") {
        let t = tok.trim().to_string();
        if !t.is_empty() {
            return Some(t);
        }
    }

    #[cfg(windows)]
    {
        use std::io::Write;
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let mut child = Command::new("git")
            .args(["credential", "fill"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .ok()?;

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(b"protocol=https\nhost=github.com\nusername=unt1tler\n\n");
        }
        let output = child.wait_with_output().ok()?;
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                if let Some(pwd) = line.strip_prefix("password=") {
                    let p = pwd.trim().to_string();
                    if !p.is_empty() {
                        return Some(p);
                    }
                }
            }
        }
    }

    None
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Option<String>,
}

impl SemVer {
    pub fn parse(s: &str) -> Option<Self> {
        let trimmed = s.trim().trim_start_matches(|c| c == 'v' || c == 'V');
        let (ver_part, pre_part) = match trimmed.split_once('-') {
            Some((v, p)) => (v, Some(p.to_string())),
            None => (trimmed, None),
        };
        let mut parts = ver_part.split('.');
        let major = parts.next()?.parse().ok()?;
        let minor = parts.next().unwrap_or("0").parse().ok()?;
        let patch = parts.next().unwrap_or("0").parse().ok()?;
        Some(Self {
            major,
            minor,
            patch,
            prerelease: pre_part,
        })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch)) {
            Ordering::Equal => match (&self.prerelease, &other.prerelease) {
                (None, None) => Ordering::Equal,
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (Some(a), Some(b)) => a.cmp(b),
            },
            ord => ord,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubAsset {
    pub name: String,
    pub size: u64,
    pub url: String,
    pub browser_download_url: String,
}

#[derive(Debug, Deserialize)]
pub struct GitHubRelease {
    pub tag_name: String,
    pub name: Option<String>,
    pub body: Option<String>,
    pub published_at: Option<String>,
    pub assets: Vec<GitHubAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub update_available: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_name: String,
    pub release_notes: String,
    pub published_at: String,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadProgressPayload {
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f32,
    pub status: String,
}

pub fn find_installer_asset(assets: &[GitHubAsset]) -> Option<&GitHubAsset> {
    // 1. Prefer NSIS setup executable: *_x64-setup.exe or *-setup.exe
    if let Some(asset) = assets.iter().find(|a| {
        let n = a.name.to_lowercase();
        n.ends_with("-setup.exe") || (n.contains("setup") && n.ends_with(".exe"))
    }) {
        return Some(asset);
    }
    // 2. Next prefer any Windows executable (.exe)
    if let Some(asset) = assets
        .iter()
        .find(|a| a.name.to_lowercase().ends_with(".exe"))
    {
        return Some(asset);
    }
    // 3. Fallback to MSI
    assets
        .iter()
        .find(|a| a.name.to_lowercase().ends_with(".msi"))
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<UpdateInfo, String> {
    let current_version_str = app.package_info().version.to_string();
    let current_ver = SemVer::parse(&current_version_str).unwrap_or(SemVer {
        major: 0,
        minor: 0,
        patch: 0,
        prerelease: None,
    });

    let client = updater_client();
    let token = get_auth_token();

    let mut request = client
        .get("https://api.github.com/repos/EonPiece/DeadSteam/releases/latest")
        .header("Accept", "application/vnd.github+json");

    if let Some(ref tok) = token {
        request = request.header("Authorization", format!("Bearer {tok}"));
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Failed to connect to update server: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Update server returned status {}",
            response.status()
        ));
    }

    let release: GitHubRelease = response
        .json()
        .await
        .map_err(|e| format!("Invalid release metadata: {e}"))?;

    let latest_version_str = release
        .tag_name
        .trim()
        .trim_start_matches(|c| c == 'v' || c == 'V')
        .to_string();

    let latest_ver = match SemVer::parse(&latest_version_str) {
        Some(v) => v,
        None => {
            return Ok(UpdateInfo {
                update_available: false,
                current_version: current_version_str,
                latest_version: latest_version_str,
                release_name: release.name.unwrap_or_else(|| release.tag_name.clone()),
                release_notes: release.body.unwrap_or_default(),
                published_at: release.published_at.unwrap_or_default(),
                download_url: None,
                asset_name: None,
                asset_size: 0,
            });
        }
    };

    let is_newer = latest_ver > current_ver;
    let installer_asset = find_installer_asset(&release.assets);

    // If private repo (using token), download via api asset url; if public, use browser_download_url
    let download_url = installer_asset.map(|a| {
        if token.is_some() {
            a.url.clone()
        } else {
            a.browser_download_url.clone()
        }
    });

    Ok(UpdateInfo {
        update_available: is_newer && installer_asset.is_some(),
        current_version: current_version_str,
        latest_version: latest_version_str,
        release_name: release.name.unwrap_or_else(|| release.tag_name.clone()),
        release_notes: release.body.unwrap_or_default(),
        published_at: release.published_at.unwrap_or_default(),
        download_url,
        asset_name: installer_asset.map(|a| a.name.clone()),
        asset_size: installer_asset.map(|a| a.size).unwrap_or(0),
    })
}

#[tauri::command]
pub async fn download_and_apply_update(
    app: AppHandle,
    download_url: String,
    version: String,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .user_agent("DeadSteam-Client/1.0 (Windows NT 10.0; Win64; x64)")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let token = get_auth_token();

    let parsed_url = reqwest::Url::parse(&download_url)
        .map_err(|e| format!("Invalid download URL: {e}"))?;
    if parsed_url.scheme() != "https" {
        return Err("Insecure update URL protocol. HTTPS required.".to_string());
    }

    let temp_dir = std::env::temp_dir();
    let clean_version = version.replace(|c: char| !c.is_alphanumeric() && c != '.', "_");
    let target_filename = format!("deadsteam_update_{clean_version}.exe");
    let dest_path = temp_dir.join(&target_filename);

    let mut req = client
        .get(parsed_url)
        .header("Accept", "application/octet-stream");

    // If downloading via GitHub API endpoint (private repository), attach authorization header
    if let Some(ref tok) = token {
        if download_url.contains("api.github.com") {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
    }

    let mut response = req
        .send()
        .await
        .map_err(|e| format!("Failed to initiate download: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("Download failed with HTTP {}", response.status()));
    }

    let total_bytes = response.content_length().unwrap_or(0);
    let mut downloaded_bytes: u64 = 0;

    let mut dest_file = fs::File::create(&dest_path)
        .map_err(|e| format!("Failed to create update file at {}: {e}", dest_path.display()))?;

    let mut last_progress_emit = std::time::Instant::now();

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Error streaming update chunk: {e}"))?
    {
        use std::io::Write;
        dest_file
            .write_all(&chunk)
            .map_err(|e| format!("Failed to write chunk: {e}"))?;

        downloaded_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);

        if last_progress_emit.elapsed().as_millis() >= 80 || downloaded_bytes == total_bytes {
            last_progress_emit = std::time::Instant::now();
            let percent = if total_bytes > 0 {
                (downloaded_bytes as f32 / total_bytes as f32) * 100.0
            } else {
                0.0
            };

            let _ = app.emit(
                "updater-progress",
                DownloadProgressPayload {
                    downloaded_bytes,
                    total_bytes,
                    percent,
                    status: "downloading".to_string(),
                },
            );
        }
    }

    use std::io::Write;
    let _ = dest_file.flush();
    drop(dest_file);

    let metadata = fs::metadata(&dest_path)
        .map_err(|e| format!("Failed to verify downloaded installer: {e}"))?;
    if metadata.len() < 1_000_000 {
        let _ = fs::remove_file(&dest_path);
        return Err("Downloaded update file is corrupt or too small".to_string());
    }

    // Verify it is a valid Windows executable (PE header starting with MZ)
    let mut header = [0u8; 2];
    use std::io::Read;
    if let Ok(mut f) = fs::File::open(&dest_path) {
        if f.read_exact(&mut header).is_err() || &header != b"MZ" {
            let _ = fs::remove_file(&dest_path);
            return Err("Downloaded update file is not a valid Windows installer".to_string());
        }
    }

    let _ = app.emit(
        "updater-progress",
        DownloadProgressPayload {
            downloaded_bytes,
            total_bytes: downloaded_bytes,
            percent: 100.0,
            status: "ready".to_string(),
        },
    );

    // Flush persistent storage so user state is completely up-to-date before updating
    if let Ok(storage_data) = crate::storage::load_all_storage_sync(&app) {
        let _ = crate::storage::save_all_storage_sync(&app, storage_data);
    }

    // Launch update installer detached and exit app cleanly
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const DETACHED_PROCESS: u32 = 0x00000008;

        let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let installer_str = dest_path.to_string_lossy();
        let current_exe_str = current_exe.to_string_lossy();

        // Wait 1.5s for DeadSteam process to release file handles, run NSIS installer in update mode,
        // which leaves user data (%APPDATA%\com.deadsteam.client) completely intact, and relaunch DeadSteam.
        let cmd_script = format!(
            "ping 127.0.0.1 -n 2 > NUL & \"{}\" /UPDATE /P & start \"\" \"{}\"",
            installer_str, current_exe_str
        );

        std::process::Command::new("cmd.exe")
            .args(["/C", &cmd_script])
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .spawn()
            .map_err(|e| format!("Failed to spawn updater process: {e}"))?;

        app.exit(0);
        Ok(())
    }

    #[cfg(not(windows))]
    {
        Err("Auto-updater is currently configured for Windows installations".to_string())
    }
}

#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_parsing() {
        let v1 = SemVer::parse("1.0.0").unwrap();
        assert_eq!(v1.major, 1);
        assert_eq!(v1.minor, 0);
        assert_eq!(v1.patch, 0);
        assert_eq!(v1.prerelease, None);

        let v2 = SemVer::parse("v2.4.12").unwrap();
        assert_eq!(v2.major, 2);
        assert_eq!(v2.minor, 4);
        assert_eq!(v2.patch, 12);

        let v3 = SemVer::parse("1.2.0-beta.1").unwrap();
        assert_eq!(v3.major, 1);
        assert_eq!(v3.minor, 2);
        assert_eq!(v3.patch, 0);
        assert_eq!(v3.prerelease, Some("beta.1".to_string()));
    }

    #[test]
    fn test_semver_comparison() {
        let v1_0_0 = SemVer::parse("1.0.0").unwrap();
        let v1_0_1 = SemVer::parse("1.0.1").unwrap();
        let v1_1_0 = SemVer::parse("1.1.0").unwrap();
        let v2_0_0 = SemVer::parse("2.0.0").unwrap();

        assert!(v1_0_1 > v1_0_0);
        assert!(v1_1_0 > v1_0_1);
        assert!(v2_0_0 > v1_1_0);
        assert_eq!(v1_0_0, SemVer::parse("v1.0.0").unwrap());

        let v1_0_0_rc = SemVer::parse("1.0.0-rc1").unwrap();
        assert!(v1_0_0 > v1_0_0_rc);
    }

    #[test]
    fn test_find_installer_asset() {
        let assets = vec![
            GitHubAsset {
                name: "DeadSteam_1.0.1_x64_portable.zip".to_string(),
                size: 20000000,
                url: "https://api.github.com/repos/EonPiece/DeadSteam/releases/assets/1".to_string(),
                browser_download_url: "https://example.com/portable.zip".to_string(),
            },
            GitHubAsset {
                name: "DeadSteam_1.0.1_x64-setup.exe".to_string(),
                size: 15000000,
                url: "https://api.github.com/repos/EonPiece/DeadSteam/releases/assets/2".to_string(),
                browser_download_url: "https://example.com/setup.exe".to_string(),
            },
            GitHubAsset {
                name: "DeadSteam_1.0.1_x64_en-US.msi".to_string(),
                size: 18000000,
                url: "https://api.github.com/repos/EonPiece/DeadSteam/releases/assets/3".to_string(),
                browser_download_url: "https://example.com/installer.msi".to_string(),
            },
        ];

        let chosen = find_installer_asset(&assets).unwrap();
        assert_eq!(chosen.name, "DeadSteam_1.0.1_x64-setup.exe");
    }
}
