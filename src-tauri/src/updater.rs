use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

static UPDATER_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static UPDATER_DOWNLOAD_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn updater_client() -> &'static reqwest::Client {
    UPDATER_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(6))
            .user_agent("DeadStream-Client/1.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn updater_download_client() -> &'static reqwest::Client {
    UPDATER_DOWNLOAD_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(600))
            .user_agent("DeadStream-Client/1.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn is_allowed_update_url(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    host == "github.com"
        || host.ends_with(".github.com")
        || host == "githubusercontent.com"
        || host.ends_with(".githubusercontent.com")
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
    pub browser_download_url: String,
}

#[derive(Debug, Deserialize)]
pub struct GitHubRelease {
    pub tag_name: String,
    pub name: Option<String>,
    pub body: Option<String>,
    pub published_at: Option<String>,
    pub target_commitish: Option<String>,
    pub draft: Option<bool>,
    pub prerelease: Option<bool>,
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

    let response = client
        .get("https://api.github.com/repos/EonPiece/DeadStream/releases?per_page=10")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Failed to connect to update server: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Update server returned status {}",
            response.status()
        ));
    }

    let releases: Vec<GitHubRelease> = response
        .json()
        .await
        .map_err(|e| format!("Invalid release metadata: {e}"))?;

    // Strictly find the latest official release targeting the main branch (excluding drafts and prereleases)
    let release = releases
        .into_iter()
        .find(|r| {
            !r.draft.unwrap_or(false)
                && !r.prerelease.unwrap_or(false)
                && r.target_commitish.as_deref().unwrap_or("main") == "main"
        });

    let release = match release {
        Some(r) => r,
        None => {
            return Ok(UpdateInfo {
                update_available: false,
                current_version: current_version_str.clone(),
                latest_version: current_version_str,
                release_name: "DeadStream".to_string(),
                release_notes: String::new(),
                published_at: String::new(),
                download_url: None,
                asset_name: None,
                asset_size: 0,
            });
        }
    };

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

    let download_url = installer_asset.map(|a| a.browser_download_url.clone());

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
    let client = updater_download_client();

    let parsed_url = reqwest::Url::parse(&download_url)
        .map_err(|e| format!("Invalid download URL: {e}"))?;
    if !is_allowed_update_url(&parsed_url) {
        return Err("Update URL host is not trusted. Only official GitHub release URLs over HTTPS are permitted.".to_string());
    }

    let is_msi = parsed_url.path().to_ascii_lowercase().ends_with(".msi");
    let temp_dir = std::env::temp_dir();
    let clean_version = version.replace(|c: char| !c.is_alphanumeric() && c != '.', "_");
    let ext = if is_msi { "msi" } else { "exe" };
    let target_filename = format!("deadstream_update_{clean_version}_{}.{ext}", std::process::id());
    let dest_path = temp_dir.join(&target_filename);

    let req = client
        .get(parsed_url)
        .header("Accept", "application/octet-stream");

    let mut response = req
        .send()
        .await
        .map_err(|e| format!("Failed to initiate download: {e}"))?;

    if !is_allowed_update_url(response.url()) {
        return Err("Update download redirected to an untrusted host.".to_string());
    }

    if !response.status().is_success() {
        return Err(format!("Download failed with HTTP {}", response.status()));
    }

    let total_bytes = response.content_length().unwrap_or(0);
    let mut downloaded_bytes: u64 = 0;

    let (chunk_tx, chunk_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(16);
    let writer_path = dest_path.clone();
    let writer_handle = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        use std::io::{BufWriter, Write};
        let file = fs::File::create(&writer_path)
            .map_err(|e| format!("Failed to create update file at {}: {e}", writer_path.display()))?;
        let mut writer = BufWriter::new(file);
        while let Ok(bytes) = chunk_rx.recv() {
            writer
                .write_all(&bytes)
                .map_err(|e| format!("Failed to write update chunk: {e}"))?;
        }
        writer
            .flush()
            .map_err(|e| format!("Failed to flush update file: {e}"))?;
        Ok(())
    });

    let mut last_progress_emit = std::time::Instant::now();
    let mut stream_err: Option<String> = None;

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                downloaded_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);
                if chunk_tx.send(chunk.to_vec()).is_err() {
                    stream_err = Some("Failed writing update file to disk.".to_string());
                    break;
                }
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
            Ok(None) => break,
            Err(e) => {
                stream_err = Some(format!("Error streaming update chunk: {e}"));
                break;
            }
        }
    }

    drop(chunk_tx);
    let write_res = writer_handle
        .await
        .map_err(|e| format!("Update writer task failed: {e}"))?;
    if let Some(err) = stream_err {
        let _ = fs::remove_file(&dest_path);
        return Err(err);
    }
    if let Err(err) = write_res {
        let _ = fs::remove_file(&dest_path);
        return Err(err);
    }

    let verify_path = dest_path.clone();
    let app_for_flush = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let metadata = fs::metadata(&verify_path)
            .map_err(|e| format!("Failed to verify downloaded installer: {e}"))?;
        if metadata.len() < 1_000_000 {
            let _ = fs::remove_file(&verify_path);
            return Err("Downloaded update file is corrupt or too small".to_string());
        }

        if !is_msi {
            use std::io::Read;
            let mut header = [0u8; 2];
            let mut f = fs::File::open(&verify_path).map_err(|e| {
                let _ = fs::remove_file(&verify_path);
                format!("Failed to open downloaded installer for verification: {e}")
            })?;
            if f.read_exact(&mut header).is_err() || &header != b"MZ" {
                let _ = fs::remove_file(&verify_path);
                return Err("Downloaded update file is not a valid Windows installer".to_string());
            }
        }

        if let Ok(storage_data) = crate::storage::load_all_storage_sync(&app_for_flush) {
            let _ = crate::storage::save_all_storage_sync(&app_for_flush, storage_data);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Update verification task failed: {e}"))??;

    let _ = app.emit(
        "updater-progress",
        DownloadProgressPayload {
            downloaded_bytes,
            total_bytes: downloaded_bytes,
            percent: 100.0,
            status: "ready".to_string(),
        },
    );

    #[cfg(windows)]
    {
        if is_msi {
            std::process::Command::new("msiexec")
                .args(["/i", &dest_path.to_string_lossy(), "/passive"])
                .spawn()
                .map_err(|e| format!("Failed to spawn MSI updater process: {e}"))?;
        } else {
            std::process::Command::new(&dest_path)
                .args(["/UPDATE", "/P", "/R", "/ARGS", ""])
                .spawn()
                .map_err(|e| format!("Failed to spawn updater process: {e}"))?;
        }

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
                name: "DeadStream_1.0.1_x64_portable.zip".to_string(),
                size: 20000000,
                browser_download_url: "https://example.com/portable.zip".to_string(),
            },
            GitHubAsset {
                name: "DeadStream_1.0.1_x64-setup.exe".to_string(),
                size: 15000000,
                browser_download_url: "https://example.com/setup.exe".to_string(),
            },
            GitHubAsset {
                name: "DeadStream_1.0.1_x64_en-US.msi".to_string(),
                size: 18000000,
                browser_download_url: "https://example.com/installer.msi".to_string(),
            },
        ];

        let chosen = find_installer_asset(&assets).unwrap();
        assert_eq!(chosen.name, "DeadStream_1.0.1_x64-setup.exe");
    }
}
