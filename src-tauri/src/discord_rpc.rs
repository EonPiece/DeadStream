use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
};

#[cfg(unix)]
use std::os::unix::net::UnixStream;

pub const DEFAULT_DISCORD_CLIENT_ID: &str = "1578037348434837524";

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordRpcButton {
    pub label: String,
    pub url: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordRpcPayload {
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub activity_type: Option<u8>,
    #[serde(default)]
    pub status_display_type: Option<u8>,
    #[serde(default)]
    pub details: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub start_timestamp: Option<u64>,
    #[serde(default)]
    pub large_image: Option<String>,
    #[serde(default)]
    pub large_text: Option<String>,
    #[serde(default)]
    pub small_image: Option<String>,
    #[serde(default)]
    pub small_text: Option<String>,
    #[serde(default)]
    pub buttons: Vec<DiscordRpcButton>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordRpcStatus {
    pub connected: bool,
    pub client_id_configured: bool,
    pub message: String,
}

enum IpcStream {
    #[cfg(windows)]
    Pipe(std::fs::File),
    #[cfg(unix)]
    Socket(UnixStream),
}

impl Read for IpcStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            #[cfg(windows)]
            IpcStream::Pipe(file) => file.read(buf),
            #[cfg(unix)]
            IpcStream::Socket(stream) => stream.read(buf),
        }
    }
}

impl Write for IpcStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            #[cfg(windows)]
            IpcStream::Pipe(file) => file.write(buf),
            #[cfg(unix)]
            IpcStream::Socket(stream) => stream.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            #[cfg(windows)]
            IpcStream::Pipe(file) => file.flush(),
            #[cfg(unix)]
            IpcStream::Socket(stream) => stream.flush(),
        }
    }
}

struct RpcConnection {
    client_id: String,
    stream: IpcStream,
}

#[derive(Clone, Default)]
pub struct DiscordRpcService {
    inner: Arc<Mutex<Option<RpcConnection>>>,
}

impl DiscordRpcService {
    pub fn update_presence(&self, payload: DiscordRpcPayload) -> DiscordRpcStatus {
        let client_id = resolve_client_id(&payload.client_id);
        let Some(client_id) = client_id else {
            self.clear();
            return DiscordRpcStatus {
                connected: false,
                client_id_configured: false,
                message: "Enter a Discord Application ID in Settings to connect.".to_owned(),
            };
        };

        let existing = {
            let Ok(mut guard) = self.inner.lock() else {
                return DiscordRpcStatus {
                    connected: false,
                    client_id_configured: true,
                    message: "Discord RPC lock unavailable.".to_owned(),
                };
            };
            guard.take()
        };

        let mut reusable = match existing {
            Some(mut old) if old.client_id != client_id => {
                let _ = std::thread::spawn(move || {
                    let _ = write_frame(&mut old.stream, 2, "{}");
                });
                None
            }
            other => other,
        };

        let has_display_overrides = payload.activity_type.is_some() || payload.status_display_type.is_some();
        let build_set_activity_frame = |activity_value: serde_json::Value| {
            serde_json::json!({
                "cmd": "SET_ACTIVITY",
                "args": {
                    "pid": std::process::id(),
                    "activity": activity_value,
                },
                "nonce": format!("ds-{}", NONCE_COUNTER.fetch_add(1, Ordering::Relaxed)),
            })
            .to_string()
        };
        let frame_str = build_set_activity_frame(build_activity_json(&payload));

        if let Some(mut conn) = reusable.take() {
            if send_and_read_ack(&mut conn.stream, &frame_str).is_ok() {
                if let Ok(mut guard) = self.inner.lock() {
                    if guard.is_none() {
                        *guard = Some(conn);
                    }
                }
                return DiscordRpcStatus {
                    connected: true,
                    client_id_configured: true,
                    message: "Connected to Discord.".to_owned(),
                };
            }
        }

        match connect_and_handshake(&client_id) {
            Ok(mut stream) => {
                match send_and_read_ack(&mut stream, &frame_str) {
                    Ok(()) => {
                        if let Ok(mut guard) = self.inner.lock() {
                            if guard.is_none() {
                                *guard = Some(RpcConnection { client_id, stream });
                            }
                        }
                        DiscordRpcStatus {
                            connected: true,
                            client_id_configured: true,
                            message: "Connected to Discord.".to_owned(),
                        }
                    }
                    Err(err) if has_display_overrides => {
                        let fallback_frame =
                            build_set_activity_frame(build_activity_json_with_display(&payload, false));
                        if send_and_read_ack(&mut stream, &fallback_frame).is_ok() {
                            if let Ok(mut guard) = self.inner.lock() {
                                if guard.is_none() {
                                    *guard = Some(RpcConnection { client_id, stream });
                                }
                            }
                            DiscordRpcStatus {
                                connected: true,
                                client_id_configured: true,
                                message: "Connected to Discord.".to_owned(),
                            }
                        } else {
                            DiscordRpcStatus {
                                connected: false,
                                client_id_configured: true,
                                message: format!("Discord rejected presence update: {err}"),
                            }
                        }
                    }
                    Err(err) => DiscordRpcStatus {
                        connected: false,
                        client_id_configured: true,
                        message: format!("Discord rejected presence update: {err}"),
                    },
                }
            }
            Err(err) => DiscordRpcStatus {
                connected: false,
                client_id_configured: true,
                message: err,
            },
        }
    }

    pub fn clear(&self) -> DiscordRpcStatus {
        let taken = match self.inner.lock() {
            Ok(mut guard) => guard.take(),
            Err(_) => {
                return DiscordRpcStatus {
                    connected: false,
                    client_id_configured: !DEFAULT_DISCORD_CLIENT_ID.is_empty(),
                    message: "Discord RPC disabled.".to_owned(),
                };
            }
        };

        if let Some(mut conn) = taken {
            let clear_body = serde_json::json!({
                "cmd": "SET_ACTIVITY",
                "args": {
                    "pid": std::process::id(),
                    "activity": serde_json::Value::Null,
                },
                "nonce": format!("ds-clear-{}", NONCE_COUNTER.fetch_add(1, Ordering::Relaxed)),
            });
            let handle = std::thread::spawn(move || {
                let _ = send_and_read_ack(&mut conn.stream, &clear_body.to_string());
                let _ = write_frame(&mut conn.stream, 2, "{}");
            });
            let _ = handle;
        }

        DiscordRpcStatus {
            connected: false,
            client_id_configured: !DEFAULT_DISCORD_CLIENT_ID.is_empty(),
            message: "Discord Rich Presence is off.".to_owned(),
        }
    }

    pub fn status(&self) -> DiscordRpcStatus {
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => {
                return DiscordRpcStatus {
                    connected: false,
                    client_id_configured: !DEFAULT_DISCORD_CLIENT_ID.is_empty(),
                    message: "Discord RPC lock unavailable.".to_owned(),
                };
            }
        };
        if let Some(conn) = guard.as_ref() {
            DiscordRpcStatus {
                connected: true,
                client_id_configured: !conn.client_id.is_empty(),
                message: "Connected to Discord.".to_owned(),
            }
        } else {
            DiscordRpcStatus {
                connected: false,
                client_id_configured: !DEFAULT_DISCORD_CLIENT_ID.is_empty(),
                message: "Not connected to Discord.".to_owned(),
            }
        }
    }
}

pub fn resolve_client_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let candidate = if trimmed.is_empty() {
        DEFAULT_DISCORD_CLIENT_ID.trim()
    } else {
        trimmed
    };
    if !candidate.is_empty() && candidate.chars().all(|c| c.is_ascii_digit()) {
        Some(candidate.to_owned())
    } else {
        None
    }
}

fn sanitize_discord_text(raw: Option<&str>, max_chars: usize) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let truncated: String = trimmed.chars().take(max_chars).collect();
    // Discord Rich Presence requires text fields to be at least 2 characters when present
    if truncated.chars().count() == 1 {
        Some(format!("{truncated} "))
    } else {
        Some(truncated)
    }
}

fn sanitize_url(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Some(trimmed.to_owned())
    } else {
        None
    }
}

pub fn build_activity_json(payload: &DiscordRpcPayload) -> serde_json::Value {
    build_activity_json_with_display(payload, true)
}

pub fn build_activity_json_with_display(
    payload: &DiscordRpcPayload,
    include_display_overrides: bool,
) -> serde_json::Value {
    let mut activity = serde_json::Map::new();

    if include_display_overrides {
        if let Some(activity_type) = payload.activity_type.filter(|&v| v <= 5) {
            activity.insert("type".to_owned(), serde_json::json!(activity_type));
        }
        if let Some(status_display_type) = payload.status_display_type.filter(|&v| v <= 2) {
            activity.insert(
                "status_display_type".to_owned(),
                serde_json::json!(status_display_type),
            );
        }
    }

    if let Some(details) = sanitize_discord_text(payload.details.as_deref(), 128) {
        activity.insert("details".to_owned(), serde_json::Value::String(details));
    }
    if let Some(state) = sanitize_discord_text(payload.state.as_deref(), 128) {
        activity.insert("state".to_owned(), serde_json::Value::String(state));
    }
    if let Some(start) = payload.start_timestamp.filter(|&ts| ts > 0) {
        activity.insert("timestamps".to_owned(), serde_json::json!({ "start": start }));
    }

    let mut assets = serde_json::Map::new();
    if let Some(large_img) = payload.large_image.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        assets.insert("large_image".to_owned(), serde_json::Value::String(large_img.to_owned()));
        if let Some(large_text) = sanitize_discord_text(payload.large_text.as_deref(), 128) {
            assets.insert("large_text".to_owned(), serde_json::Value::String(large_text));
        }
    }
    if let Some(small_img) = payload.small_image.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        assets.insert("small_image".to_owned(), serde_json::Value::String(small_img.to_owned()));
        if let Some(small_text) = sanitize_discord_text(payload.small_text.as_deref(), 128) {
            assets.insert("small_text".to_owned(), serde_json::Value::String(small_text));
        }
    }
    if !assets.is_empty() {
        activity.insert("assets".to_owned(), serde_json::Value::Object(assets));
    }

    let valid_buttons: Vec<serde_json::Value> = payload
        .buttons
        .iter()
        .filter_map(|btn| {
            let label = sanitize_discord_text(Some(&btn.label), 32)?;
            let url = sanitize_url(Some(&btn.url))?;
            Some(serde_json::json!({ "label": label, "url": url }))
        })
        .take(2)
        .collect();
    if !valid_buttons.is_empty() {
        activity.insert("buttons".to_owned(), serde_json::Value::Array(valid_buttons));
    }

    serde_json::Value::Object(activity)
}

fn encode_frame(opcode: u32, json_payload: &str) -> Vec<u8> {
    let bytes = json_payload.as_bytes();
    let mut packet = Vec::with_capacity(8 + bytes.len());
    packet.extend_from_slice(&opcode.to_le_bytes());
    packet.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    packet.extend_from_slice(bytes);
    packet
}

fn write_frame(stream: &mut IpcStream, opcode: u32, json_payload: &str) -> io::Result<()> {
    let packet = encode_frame(opcode, json_payload);
    stream.write_all(&packet)?;
    stream.flush()
}

fn read_frame(stream: &mut IpcStream) -> Result<(u32, String), String> {
    let mut header = [0u8; 8];
    stream
        .read_exact(&mut header)
        .map_err(|e| format!("Failed reading Discord IPC header: {e}"))?;
    let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let length = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if length > 1024 * 1024 {
        return Err("Discord IPC frame exceeded size limit.".to_owned());
    }
    let mut payload = vec![0u8; length];
    stream
        .read_exact(&mut payload)
        .map_err(|e| format!("Failed reading Discord IPC payload: {e}"))?;
    let text = String::from_utf8_lossy(&payload).into_owned();
    Ok((opcode, text))
}

fn send_and_read_ack(stream: &mut IpcStream, frame_json: &str) -> Result<(), String> {
    write_frame(stream, 1, frame_json)
        .map_err(|e| format!("Failed sending Discord IPC frame: {e}"))?;
    let (opcode, resp) = read_frame(stream)?;
    if opcode == 2 {
        return Err(format!("Discord closed connection: {resp}"));
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&resp) {
        if val.get("evt").and_then(|v| v.as_str()) == Some("ERROR") {
            let msg = val
                .get("data")
                .and_then(|d| d.get("message"))
                .and_then(|m| m.as_str())
                .unwrap_or("Unknown error");
            return Err(msg.to_owned());
        }
    }
    Ok(())
}

fn open_ipc_stream() -> Result<IpcStream, String> {
    #[cfg(windows)]
    {
        for idx in 0..10 {
            let path = format!(r"\\.\pipe\discord-ipc-{idx}");
            if let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).open(&path) {
                return Ok(IpcStream::Pipe(file));
            }
        }
        Err("Discord desktop client not detected (no active IPC pipe).".to_owned())
    }

    #[cfg(unix)]
    {
        let bases = [
            std::env::var("XDG_RUNTIME_DIR").ok(),
            std::env::var("TMPDIR").ok(),
            std::env::var("TMP").ok(),
            Some("/tmp".to_owned()),
        ];
        for base in bases.into_iter().flatten() {
            for idx in 0..10 {
                let path = std::path::PathBuf::from(&base).join(format!("discord-ipc-{idx}"));
                if let Ok(stream) = UnixStream::connect(&path) {
                    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(3)));
                    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(3)));
                    return Ok(IpcStream::Socket(stream));
                }
            }
        }
        Err("Discord desktop client not detected (no active IPC socket).".to_owned())
    }
}

fn connect_and_handshake(client_id: &str) -> Result<IpcStream, String> {
    let mut stream = open_ipc_stream()?;
    let handshake = serde_json::json!({
        "v": 1,
        "client_id": client_id,
    })
    .to_string();
    write_frame(&mut stream, 0, &handshake)
        .map_err(|e| format!("Failed sending Discord handshake: {e}"))?;
    let (opcode, resp) = read_frame(&mut stream)?;
    if opcode == 2 {
        return Err(format!("Discord handshake rejected: {resp}"));
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&resp) {
        if val.get("evt").and_then(|v| v.as_str()) == Some("ERROR") {
            let msg = val
                .get("data")
                .and_then(|d| d.get("message"))
                .and_then(|m| m.as_str())
                .unwrap_or("Handshake failed");
            return Err(format!("Discord handshake error: {msg}"));
        }
    }
    Ok(stream)
}

fn game_logo_cache() -> &'static Mutex<HashMap<u32, String>> {
    static CACHE: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn build_steam_icon_url(app_id: u32, icon_hash: &str, full_size: bool) -> Option<String> {
    let trimmed = icon_hash.trim();
    if app_id == 0 || trimmed.is_empty() || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let suffix = if full_size { "_full" } else { "" };
    Some(format!(
        "https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/{app_id}/{trimmed}{suffix}.jpg"
    ))
}

pub async fn resolve_discord_game_logo_impl(app_id: u32) -> Result<Option<String>, String> {
    if app_id == 0 {
        return Ok(None);
    }

    if let Ok(guard) = game_logo_cache().lock() {
        if let Some(cached) = guard.get(&app_id) {
            return Ok(Some(cached.clone()));
        }
    }

    let client = crate::installer::shared_http_client();
    let info_url = format!("https://api.steamcmd.net/v1/info/{app_id}");
    let mut small_icon_fallback: Option<String> = None;

    if let Ok(resp) = client.get(&info_url).send().await {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                let app_key = app_id.to_string();
                let icon_hash = json
                    .get("data")
                    .and_then(|d| d.get(&app_key))
                    .and_then(|a| a.get("common"))
                    .and_then(|c| c.get("icon"))
                    .and_then(|v| v.as_str());

                if let Some(full_url) = icon_hash.and_then(|h| build_steam_icon_url(app_id, h, true)) {
                    if let Ok(head_res) = client.head(&full_url).send().await {
                        if head_res.status().is_success() {
                            if let Ok(mut guard) = game_logo_cache().lock() {
                                guard.insert(app_id, full_url.clone());
                            }
                            return Ok(Some(full_url));
                        }
                    }
                }
                small_icon_fallback = icon_hash.and_then(|h| build_steam_icon_url(app_id, h, false));
            }
        }
    }

    // Fallback to Steam transparent game title logo if _full icon is unavailable
    let logo_url = format!("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{app_id}/logo.png");
    if let Ok(head_res) = client.head(&logo_url).send().await {
        if head_res.status().is_success() {
            if let Ok(mut guard) = game_logo_cache().lock() {
                guard.insert(app_id, logo_url.clone());
            }
            return Ok(Some(logo_url));
        }
    }

    if let Some(small_url) = small_icon_fallback {
        if let Ok(mut guard) = game_logo_cache().lock() {
            guard.insert(app_id, small_url.clone());
        }
        return Ok(Some(small_url));
    }

    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_client_id_validation() {
        assert_eq!(resolve_client_id("123456789012345678"), Some("123456789012345678".to_owned()));
        assert_eq!(resolve_client_id("  9876543210  "), Some("9876543210".to_owned()));
        assert_eq!(resolve_client_id("not-numeric"), None);
        assert_eq!(resolve_client_id(""), Some(DEFAULT_DISCORD_CLIENT_ID.to_owned()));
        assert_eq!(resolve_client_id("   "), Some(DEFAULT_DISCORD_CLIENT_ID.to_owned()));
    }

    #[test]
    fn test_encode_frame_header_and_payload() {
        let packet = encode_frame(0, r#"{"v":1}"#);
        assert_eq!(&packet[0..4], &0u32.to_le_bytes());
        assert_eq!(&packet[4..8], &7u32.to_le_bytes());
        assert_eq!(&packet[8..], br#"{"v":1}"#);
    }

    #[test]
    fn test_build_activity_json_sanitizes_and_limits_buttons() {
        let payload = DiscordRpcPayload {
            client_id: "123456".to_owned(),
            activity_type: Some(0),
            status_display_type: Some(2),
            details: Some("Playing Black Myth: Wukong".to_owned()),
            state: Some("In Game".to_owned()),
            start_timestamp: Some(1700000000),
            large_image: Some("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2358720/header.jpg".to_owned()),
            large_text: Some("Black Myth: Wukong".to_owned()),
            small_image: Some("https://deadstream.gg/logo.png".to_owned()),
            small_text: Some("DeadStream".to_owned()),
            buttons: vec![
                DiscordRpcButton {
                    label: "Get DeadStream".to_owned(),
                    url: "https://deadstream.gg".to_owned(),
                },
                DiscordRpcButton {
                    label: "Invalid JS URL".to_owned(),
                    url: "javascript:alert(1)".to_owned(),
                },
            ],
        };

        let activity = build_activity_json(&payload);
        assert_eq!(activity["type"], 0);
        assert_eq!(activity["status_display_type"], 2);
        assert_eq!(activity["details"], "Playing Black Myth: Wukong");
        assert_eq!(activity["state"], "In Game");
        assert_eq!(activity["timestamps"]["start"], 1700000000);
        assert_eq!(activity["assets"]["small_image"], "https://deadstream.gg/logo.png");
        assert_eq!(activity["assets"]["small_text"], "DeadStream");
        let buttons = activity["buttons"].as_array().unwrap();
        assert_eq!(buttons.len(), 1);
        assert_eq!(buttons[0]["label"], "Get DeadStream");
        assert_eq!(buttons[0]["url"], "https://deadstream.gg");
    }

    #[test]
    fn test_build_steam_icon_url_validation() {
        assert_eq!(
            build_steam_icon_url(3164500, "3d9f9ed56cb6e1ba995883207290c39674e9c411", true),
            Some("https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/3164500/3d9f9ed56cb6e1ba995883207290c39674e9c411_full.jpg".to_owned())
        );
        assert_eq!(
            build_steam_icon_url(3164500, "3d9f9ed56cb6e1ba995883207290c39674e9c411", false),
            Some("https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/3164500/3d9f9ed56cb6e1ba995883207290c39674e9c411.jpg".to_owned())
        );
        assert_eq!(build_steam_icon_url(0, "abc123", true), None);
        assert_eq!(build_steam_icon_url(3164500, "../evil", true), None);
        assert_eq!(build_steam_icon_url(3164500, "", true), None);
    }
}
