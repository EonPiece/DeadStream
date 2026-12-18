use crate::{
    game_bypasses::{
        check_local_dir_for_drm, classify_drm_string, collect_steam_api_dlls,
        find_goldberg_settings_dirs, get_goldberg_game_settings_sync, get_goldberg_saves_dir,
        install_goldberg_bypass_impl, is_goldberg_applied_sync, is_goldberg_dll_bytes,
        resolve_goldberg_root, set_goldberg_game_settings_sync, GOLDBERG_MARKER_FILE,
        GOLDBERG_MARKER_JSON,
    },
    installer::shared_http_client,
};
use peerbus_node::{
    loopback_nic, AppNicHandle, GuestConfig, GuestHandle, GuestNode, HostConfig, HostHandle,
    HostHub, InviteTicket, TunIO,
};
#[cfg(windows)]
use peerbus_node::{locate_wintun_dll, WintunNic, WintunNicConfig};
#[cfg(windows)]
type PlatformWintunNic = WintunNic;
#[cfg(not(windows))]
type PlatformWintunNic = ();
use peerbus_proto::{
    identity::{sanitize_display_name, PeerId, PeerIdentity, SavedIdentity},
    lobby::{BlockEntry, ConnectedPeerInfo, GameDescriptor, LobbyInfo, LobbyVisibility},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};
use tokio::sync::{oneshot, Mutex, Semaphore};

const CACHE_TTL_SECS: u64 = 7 * 24 * 60 * 60;
const DEFAULT_BACKEND_URL: &str = "https://deadstream-backend.unt1tletalks.workers.dev";
const LAN_CATEGORY_IDS: &[u64] = &[1, 9, 27, 36, 38, 47, 48, 49];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbySettings {
    pub stun_enabled: bool,
    pub upnp_enabled: bool,
    pub bind_port: u16,
    pub wintun_dll_path: Option<String>,
    pub adapter_name: String,
    pub interface_metric: u32,
    pub allow_firewall_rule: bool,
    pub default_max_players: u16,
    pub sync_goldberg_broadcasts: bool,
}

impl Default for LobbySettings {
    fn default() -> Self {
        Self {
            stun_enabled: true,
            upnp_enabled: true,
            bind_port: 0,
            wintun_dll_path: None,
            adapter_name: "DeadStream".into(),
            interface_metric: 5,
            allow_firewall_rule: true,
            default_max_players: 8,
            sync_goldberg_broadcasts: true,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLobbyEntry {
    pub lobby_id: String,
    pub app_id: u32,
    pub game_title: String,
    pub name: String,
    pub role: String,
    pub invite_ticket: Option<String>,
    pub last_used_at: u64,
    #[serde(default)]
    pub saved: bool,
    #[serde(default)]
    pub max_players: Option<u16>,
    #[serde(default)]
    pub whitelist_only: Option<bool>,
    #[serde(default)]
    pub visibility: Option<String>,
    #[serde(default)]
    pub mode_tag: Option<String>,
    #[serde(default)]
    pub host_token: Option<String>,
    #[serde(default)]
    pub has_password: bool,
    #[serde(default)]
    pub blocked_peers: Vec<BlockEntry>,
    #[serde(default)]
    pub whitelist: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedLobbiesConfig {
    identity: SavedIdentity,
    settings: LobbySettings,
    #[serde(default)]
    recent_rooms: Vec<SavedLobbyEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedGameLobbyMeta {
    pub app_id: u32,
    pub supports_lan: bool,
    #[serde(default)]
    pub lan_tags: Vec<String>,
    #[serde(default)]
    pub has_third_party_drm: bool,
    #[serde(default)]
    pub drm_name: Option<String>,
    pub checked_at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NicMode {
    None,
    Wintun,
    Userspace,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyDriverStatus {
    pub wintun_found: bool,
    pub wintun_path: Option<String>,
    pub is_admin: bool,
    pub nic_mode: NicMode,
    pub nic_note: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyIdentityView {
    pub peer_id: String,
    pub display_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicLobbyItem {
    pub lobby_id: String,
    pub app_id: u32,
    pub game_title: String,
    pub name: String,
    pub host_name: String,
    pub host_peer_id: String,
    pub visibility: String,
    pub has_password: bool,
    pub locked: bool,
    pub whitelist_only: bool,
    pub max_players: u16,
    pub player_count: u16,
    #[serde(default)]
    pub mode_tag: String,
    pub invite_ticket: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default)]
pub struct DirectorySyncMeta {
    pub visibility: String,
    pub mode_tag: String,
    pub listed: bool,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveLobbyView {
    pub lobby_id: String,
    pub app_id: u32,
    pub game_title: String,
    pub mode: String,
    pub is_connected: bool,
    pub room_name: String,
    pub visibility: String,
    pub mode_tag: String,
    pub public_listed: bool,
    pub directory_error: Option<String>,
    pub virtual_ip: Ipv4Addr,
    pub host_ip: Ipv4Addr,
    pub invite_ticket: Option<String>,
    pub endpoints: Vec<String>,
    pub lobby_info: LobbyInfo,
    pub peers: Vec<ConnectedPeerInfo>,
    pub whitelist: Vec<String>,
    pub blocklist: Vec<BlockEntry>,
    pub ping_ms: Option<u32>,
    pub disconnect_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbiesSnapshot {
    pub identity: LobbyIdentityView,
    pub settings: LobbySettings,
    pub driver: LobbyDriverStatus,
    pub networks: Vec<ActiveLobbyView>,
    pub recent_rooms: Vec<SavedLobbyEntry>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyCandidateInput {
    pub app_id: u32,
    pub name: Option<String>,
    pub custom_target_folder: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyEligibleGame {
    pub app_id: u32,
    pub name: String,
    pub goldberg_applied: bool,
    pub goldberg_compatible: bool,
    pub supports_lan: bool,
    pub lan_tags: Vec<String>,
    pub goldberg_nickname: String,
    pub listen_port: u16,
    pub install_dir: String,
    pub custom_target_folder: Option<String>,
}

pub struct HostRuntime {
    pub lobby_id: String,
    pub app_id: u32,
    pub game_title: String,
    pub room_name: String,
    pub subnet_octet: u8,
    pub adapter_name: String,
    pub bind_port: u16,
    pub steam_folder: Option<String>,
    pub custom_target_folder: Option<String>,
    pub last_broadcasts: String,
    pub host_token: String,
    pub backend_url: String,
    pub directory_meta: Arc<std::sync::RwLock<DirectorySyncMeta>>,
    pub heartbeat_stop_tx: Option<oneshot::Sender<()>>,
    pub heartbeat_task: Option<tokio::task::JoinHandle<()>>,
    pub handle: HostHandle,
    #[cfg(windows)]
    pub nic: Option<WintunNic>,
    pub _fallback_nic: Option<AppNicHandle>,
    pub nic_mode: NicMode,
    pub nic_note: Option<String>,
}

pub struct GuestRuntime {
    pub lobby_id: String,
    pub app_id: u32,
    pub game_title: String,
    pub room_name: String,
    pub adapter_name: String,
    pub steam_folder: Option<String>,
    pub custom_target_folder: Option<String>,
    pub last_broadcasts: String,
    pub handle: GuestHandle,
    #[cfg(windows)]
    pub nic: Option<WintunNic>,
    pub _fallback_nic: Option<AppNicHandle>,
    pub nic_mode: NicMode,
    pub nic_note: Option<String>,
}

pub enum ActiveSession {
    Host(HostRuntime),
    Guest(GuestRuntime),
}

pub struct LobbyInner {
    pub config_path: PathBuf,
    pub identity: PeerIdentity,
    pub settings: LobbySettings,
    pub recent_rooms: Vec<SavedLobbyEntry>,
    pub sessions: Vec<ActiveSession>,
    pub cached_wintun_custom: Option<String>,
    pub cached_wintun_path: Option<PathBuf>,
    pub in_flight_octets: HashSet<u8>,
    pub in_flight_adapters: HashSet<String>,
    pub in_flight_ports: HashSet<u16>,
    pub in_flight_lobby_ids: HashSet<String>,
    pub in_flight_host_names: HashSet<(u32, String)>,
    pub in_flight_guest_lobby: Option<String>,
    pub relaunching: bool,
}

fn write_json_atomic(path: &Path, json: &str) {
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json).is_ok() {
        if fs::rename(&tmp, path).is_ok() {
            return;
        }
        let _ = fs::remove_file(&tmp);
    }
    let _ = fs::write(path, json);
}

fn parse_peer_id(raw: &str) -> Result<PeerId, String> {
    let pid = PeerId(raw.trim().to_owned());
    if !pid.is_valid_format() {
        return Err("Invalid Peer ID (expected pb_...).".into());
    }
    Ok(pid)
}

async fn shutdown_platform_nic(nic: Option<PlatformWintunNic>) {
    #[cfg(windows)]
    if let Some(wintun) = nic {
        let _ = tokio::time::timeout(Duration::from_secs(3), wintun.shutdown()).await;
    }
    #[cfg(not(windows))]
    let _ = nic;
}

pub struct LobbyService {
    pub inner: Arc<Mutex<LobbyInner>>,
    meta_cache: Arc<Mutex<HashMap<u32, CachedGameLobbyMeta>>>,
    pub cache_path: PathBuf,
}

impl Default for LobbyService {
    fn default() -> Self {
        Self::load()
    }
}

impl LobbyService {
    pub fn load() -> Self {
        let dir = app_data_dir();
        let _ = fs::create_dir_all(&dir);
        let config_path = dir.join("lobbies_config.json");
        let cache_path = dir.join("lobbies_game_cache.json");

        let mut config_missing_or_corrupt = false;
        let persisted = match fs::read_to_string(&config_path) {
            Ok(raw) => match serde_json::from_str::<PersistedLobbiesConfig>(&raw) {
                Ok(cfg) => Some(cfg),
                Err(_) => {
                    config_missing_or_corrupt = true;
                    let backup = config_path.with_extension(format!("corrupt.{}.json", unix_now()));
                    let _ = fs::rename(&config_path, &backup);
                    None
                }
            },
            Err(_) => {
                config_missing_or_corrupt = true;
                None
            }
        };

        let (identity, settings, recent_rooms) = match persisted {
            Some(cfg) => {
                let id = match PeerIdentity::from_saved(&cfg.identity) {
                    Ok(saved) => saved,
                    Err(_) => {
                        config_missing_or_corrupt = true;
                        PeerIdentity::generate(default_username())
                    }
                };
                (id, cfg.settings, cfg.recent_rooms)
            }
            None => (
                PeerIdentity::generate(default_username()),
                LobbySettings::default(),
                Vec::new(),
            ),
        };

        let cached = fs::read_to_string(&cache_path)
            .ok()
            .and_then(|s| serde_json::from_str::<HashMap<u32, CachedGameLobbyMeta>>(&s).ok())
            .unwrap_or_default();

        let mut inner = LobbyInner {
            config_path,
            identity,
            settings,
            recent_rooms,
            sessions: Vec::new(),
            cached_wintun_custom: None,
            cached_wintun_path: None,
            in_flight_octets: HashSet::new(),
            in_flight_adapters: HashSet::new(),
            in_flight_ports: HashSet::new(),
            in_flight_lobby_ids: HashSet::new(),
            in_flight_host_names: HashSet::new(),
            in_flight_guest_lobby: None,
            relaunching: false,
        };
        if config_missing_or_corrupt {
            inner.save_config();
        }

        Self {
            inner: Arc::new(Mutex::new(inner)),
            meta_cache: Arc::new(Mutex::new(cached)),
            cache_path,
        }
    }

    pub fn shutdown_blocking(&self) {
        let inner = self.inner.clone();
        tauri::async_runtime::block_on(async move {
            let drained = {
                let mut guard = inner.lock().await;
                let taken = guard.take_all();
                guard.cleanup_unused_goldberg_broadcasts(&taken);
                taken
            };
            LobbyInner::shutdown_many(drained).await;
        });
    }

    async fn save_meta_cache(&self) {
        let snapshot = self.meta_cache.lock().await.clone();
        if let Ok(json) = serde_json::to_string_pretty(&snapshot) {
            write_json_atomic(&self.cache_path, &json);
        }
    }
}

impl LobbyInner {
    pub fn save_config(&mut self) {
        let cfg = PersistedLobbiesConfig {
            identity: self.identity.to_saved(),
            settings: self.settings.clone(),
            recent_rooms: self.recent_rooms.clone(),
        };
        if let Ok(json) = serde_json::to_string_pretty(&cfg) {
            write_json_atomic(&self.config_path, &json);
        }
    }

    pub fn upsert_recent(&mut self, mut entry: SavedLobbyEntry, preserve_saved: bool) {
        let prev = self
            .recent_rooms
            .iter()
            .find(|r| r.lobby_id == entry.lobby_id)
            .cloned();
        if preserve_saved {
            entry.saved = prev.as_ref().is_some_and(|r| r.saved) || entry.saved;
        }
        if entry.max_players.is_none() {
            entry.max_players = prev.as_ref().and_then(|r| r.max_players);
        }
        if entry.whitelist_only.is_none() {
            entry.whitelist_only = prev.as_ref().and_then(|r| r.whitelist_only);
        }
        if entry.visibility.is_none() {
            entry.visibility = prev.as_ref().and_then(|r| r.visibility.clone());
        }
        if entry.mode_tag.is_none() {
            entry.mode_tag = prev.as_ref().and_then(|r| r.mode_tag.clone());
        }
        if entry.blocked_peers.is_empty() {
            if let Some(ref old) = prev {
                entry.blocked_peers = old.blocked_peers.clone();
            }
        }
        if entry.whitelist.is_empty() {
            if let Some(ref old) = prev {
                entry.whitelist = old.whitelist.clone();
            }
        }
        if entry.last_used_at == 0 {
            entry.last_used_at = prev.as_ref().map(|r| r.last_used_at).unwrap_or(0);
        }
        let target_norm = normalize_lobby_name(&entry.name);
        let active_ids: HashSet<String> = self
            .sessions
            .iter()
            .map(|s| Self::session_lobby_id(s).to_owned())
            .collect();
        self.recent_rooms.retain(|r| {
            if r.lobby_id == entry.lobby_id {
                return false;
            }
            if entry.role == "host"
                && r.role == "host"
                && !r.saved
                && !active_ids.contains(&r.lobby_id)
                && r.app_id == entry.app_id
                && normalize_lobby_name(&r.name) == target_norm
            {
                return false;
            }
            true
        });
        self.recent_rooms.insert(0, entry);
        let mut unsaved_count = 0usize;
        self.recent_rooms.retain(|r| {
            if r.saved || active_ids.contains(&r.lobby_id) {
                return true;
            }
            unsaved_count += 1;
            unsaved_count <= 48
        });
        self.save_config();
    }

    pub fn sync_host_acl_to_saved(
        &mut self,
        lobby_id: &str,
        whitelist: Vec<String>,
        mut blocklist: Vec<BlockEntry>,
    ) {
        let Some(room) = self.recent_rooms.iter_mut().find(|r| r.lobby_id == lobby_id) else {
            return;
        };
        for entry in &mut blocklist {
            if entry.display_name == "Unknown" {
                if let Some(prev) = room.blocked_peers.iter().find(|p| p.peer_id == entry.peer_id) {
                    if prev.display_name != "Unknown" && !prev.display_name.is_empty() {
                        entry.display_name = prev.display_name.clone();
                    }
                }
            }
        }
        room.whitelist = whitelist;
        room.blocked_peers = blocklist;
        self.save_config();
    }

    pub fn session_lobby_id(session: &ActiveSession) -> &str {
        match session {
            ActiveSession::Host(rt) => &rt.lobby_id,
            ActiveSession::Guest(rt) => &rt.lobby_id,
        }
    }

    fn session_subnet_octet(session: &ActiveSession) -> u8 {
        match session {
            ActiveSession::Host(rt) => rt.subnet_octet,
            ActiveSession::Guest(rt) => rt.handle.assigned_ip().octets()[1],
        }
    }

    fn session_adapter_name(session: &ActiveSession) -> &str {
        match session {
            ActiveSession::Host(rt) => &rt.adapter_name,
            ActiveSession::Guest(rt) => &rt.adapter_name,
        }
    }

    pub fn next_subnet_octet(&self) -> u8 {
        for oct in (88u8..=127).chain(64u8..=87) {
            let in_use = self.in_flight_octets.contains(&oct)
                || self
                    .sessions
                    .iter()
                    .any(|s| Self::session_subnet_octet(s) == oct);
            if !in_use {
                return oct;
            }
        }
        88
    }

    pub fn next_adapter_name(&self) -> String {
        let base = if self.settings.adapter_name.trim().is_empty() {
            "DeadStream"
        } else {
            self.settings.adapter_name.trim()
        };
        let is_used = |name: &str| {
            self.in_flight_adapters.contains(name)
                || self
                    .sessions
                    .iter()
                    .any(|s| Self::session_adapter_name(s) == name)
        };
        if !is_used(base) {
            return base.to_owned();
        }
        for idx in 2..=64 {
            let candidate = format!("{base} {idx}");
            if !is_used(&candidate) {
                return candidate;
            }
        }
        format!("{base} Live")
    }

    pub fn next_bind_port(&self) -> u16 {
        let port = self.settings.bind_port;
        if port == 0 {
            return 0;
        }
        let in_use = self.in_flight_ports.contains(&port)
            || self.sessions.iter().any(|s| match s {
                ActiveSession::Host(rt) => rt.bind_port == port,
                ActiveSession::Guest(_) => false,
            });
        if in_use {
            0
        } else {
            port
        }
    }

    pub fn release_reservation(
        &mut self,
        octet: u8,
        adapter_name: &str,
        bind_port: u16,
        lobby_id: &str,
        host_name: Option<&(u32, String)>,
        is_guest: bool,
    ) {
        self.in_flight_octets.remove(&octet);
        self.in_flight_adapters.remove(adapter_name);
        if bind_port != 0 {
            self.in_flight_ports.remove(&bind_port);
        }
        self.in_flight_lobby_ids.remove(lobby_id);
        if let Some(key) = host_name {
            self.in_flight_host_names.remove(key);
        }
        if is_guest && self.in_flight_guest_lobby.as_deref() == Some(lobby_id) {
            self.in_flight_guest_lobby = None;
        }
    }

    pub fn find_host(&self, lobby_id: Option<&str>) -> Result<&HostRuntime, String> {
        match lobby_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => self
                .sessions
                .iter()
                .find_map(|s| match s {
                    ActiveSession::Host(rt) if rt.lobby_id == id => Some(rt),
                    _ => None,
                })
                .ok_or_else(|| "Hosted lobby is not active.".into()),
            None => self
                .sessions
                .iter()
                .find_map(|s| match s {
                    ActiveSession::Host(rt) => Some(rt),
                    _ => None,
                })
                .ok_or_else(|| "Not currently hosting a lobby.".into()),
        }
    }

    pub async fn shutdown_many(sessions: Vec<ActiveSession>) {
        if sessions.is_empty() {
            return;
        }
        let mut set = tokio::task::JoinSet::new();
        for session in sessions {
            set.spawn(Self::shutdown_one(session));
        }
        while set.join_next().await.is_some() {}
    }

    pub async fn shutdown_one(session: ActiveSession) {
        match session {
            ActiveSession::Host(mut rt) => {
                if let Some(tx) = rt.heartbeat_stop_tx.take() {
                    let _ = tx.send(());
                }
                if let Some(task) = rt.heartbeat_task.take() {
                    task.abort();
                    let _ = tokio::time::timeout(Duration::from_secs(2), task).await;
                }
                close_directory_lobby(&rt.backend_url, &rt.lobby_id, &rt.host_token).await;
                let _ = tokio::time::timeout(Duration::from_secs(4), rt.handle.shutdown()).await;
                #[cfg(windows)]
                if let Some(nic) = rt.nic {
                    let _ = tokio::time::timeout(Duration::from_secs(3), nic.shutdown()).await;
                }
            }
            ActiveSession::Guest(rt) => {
                let _ = tokio::time::timeout(Duration::from_secs(4), rt.handle.disconnect()).await;
                #[cfg(windows)]
                if let Some(nic) = rt.nic {
                    let _ = tokio::time::timeout(Duration::from_secs(3), nic.shutdown()).await;
                }
            }
        }
    }

    fn session_app_id(session: &ActiveSession) -> u32 {
        match session {
            ActiveSession::Host(rt) => rt.app_id,
            ActiveSession::Guest(rt) => rt.app_id,
        }
    }

    fn cleanup_unused_goldberg_broadcasts(&self, removed_sessions: &[ActiveSession]) {
        for session in removed_sessions {
            let (app_id, sf, cf) = match session {
                ActiveSession::Host(rt) => (
                    rt.app_id,
                    rt.steam_folder.as_deref(),
                    rt.custom_target_folder.as_deref(),
                ),
                ActiveSession::Guest(rt) => (
                    rt.app_id,
                    rt.steam_folder.as_deref(),
                    rt.custom_target_folder.as_deref(),
                ),
            };
            if app_id > 0
                && !self
                    .sessions
                    .iter()
                    .any(|s| Self::session_app_id(s) == app_id)
            {
                clear_goldberg_custom_broadcasts(app_id, sf, cf, self.sessions.is_empty());
            }
        }
    }

    pub fn take_session(&mut self, lobby_id: &str) -> Option<ActiveSession> {
        let pos = self
            .sessions
            .iter()
            .position(|s| Self::session_lobby_id(s) == lobby_id)?;
        Some(self.sessions.remove(pos))
    }

    pub fn take_all(&mut self) -> Vec<ActiveSession> {
        self.sessions.drain(..).collect()
    }

    pub async fn snapshot(&mut self) -> LobbiesSnapshot {
        let custom_key = self
            .settings
            .wintun_dll_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let located_dll = if self.cached_wintun_custom == custom_key {
            if let Some(ref cached) = self.cached_wintun_path {
                if cached.is_file() {
                    Some(cached.clone())
                } else {
                    let found = locate_wintun(custom_key.as_deref().map(Path::new));
                    self.cached_wintun_path = found.clone();
                    found
                }
            } else {
                let found = locate_wintun(custom_key.as_deref().map(Path::new));
                self.cached_wintun_path = found.clone();
                found
            }
        } else {
            let found = locate_wintun(custom_key.as_deref().map(Path::new));
            self.cached_wintun_custom = custom_key;
            self.cached_wintun_path = found.clone();
            found
        };
        let is_admin = is_elevated();

        let sync_broadcasts = self.settings.sync_goldberg_broadcasts;
        let mut networks = Vec::with_capacity(self.sessions.len());
        let mut nic_mode = NicMode::None;
        let mut nic_note: Option<String> = None;
        let mut dead_host_ids: Vec<String> = Vec::new();

        for session in &mut self.sessions {
            match session {
                ActiveSession::Host(rt) => {
                    let (info_res, peers_res, wl_res, bl_res, ticket_res) = tokio::join!(
                        rt.handle.lobby_info(),
                        rt.handle.connected_peers(),
                        rt.handle.whitelist(),
                        rt.handle.blocklist(),
                        rt.handle.invite_ticket(),
                    );
                    let Ok(info) = info_res else {
                        dead_host_ids.push(rt.lobby_id.clone());
                        continue;
                    };
                    if rt.nic_mode == NicMode::Wintun {
                        nic_mode = NicMode::Wintun;
                    } else if nic_mode == NicMode::None {
                        nic_mode = rt.nic_mode;
                    }
                    if nic_note.is_none() {
                        nic_note = rt.nic_note.clone();
                    }
                    let peers = peers_res.unwrap_or_default();
                    let whitelist = wl_res
                        .unwrap_or_default()
                        .into_iter()
                        .map(|p| p.0)
                        .collect();
                    let mut blocklist = bl_res.unwrap_or_default();
                    if let Some(saved_room) = self.recent_rooms.iter().find(|r| r.lobby_id == rt.lobby_id) {
                        for entry in &mut blocklist {
                            if entry.display_name == "Unknown" {
                                if let Some(prev) = saved_room
                                    .blocked_peers
                                    .iter()
                                    .find(|p| p.peer_id == entry.peer_id)
                                {
                                    if prev.display_name != "Unknown" && !prev.display_name.is_empty() {
                                        entry.display_name = prev.display_name.clone();
                                    }
                                }
                            }
                        }
                    }
                    let invite_ticket = ticket_res.ok();
                    let endpoints = rt
                        .handle
                        .endpoints()
                        .into_iter()
                        .map(|a| a.to_string())
                        .collect();

                    if sync_broadcasts && rt.app_id > 0 {
                        let ips: Vec<Ipv4Addr> = peers.iter().map(|p| p.virtual_ip).collect();
                        let encoded = format_broadcast_lines(rt.handle.virtual_ip(), &ips);
                        if encoded != rt.last_broadcasts {
                            write_goldberg_custom_broadcasts(
                                rt.app_id,
                                rt.steam_folder.as_deref(),
                                rt.custom_target_folder.as_deref(),
                                &encoded,
                            );
                            rt.last_broadcasts = encoded;
                        }
                    }

                    let dir_meta = rt
                        .directory_meta
                        .read()
                        .map(|m| m.clone())
                        .unwrap_or_default();
                    let vis = if info.visibility == LobbyVisibility::Public {
                        "public".to_owned()
                    } else {
                        "private".to_owned()
                    };
                    networks.push(ActiveLobbyView {
                        lobby_id: rt.lobby_id.clone(),
                        app_id: rt.app_id,
                        game_title: rt.game_title.clone(),
                        mode: "host".into(),
                        is_connected: true,
                        room_name: if info.name.is_empty() {
                            info.lobby_id.clone()
                        } else {
                            info.name.clone()
                        },
                        visibility: vis,
                        mode_tag: dir_meta.mode_tag,
                        public_listed: dir_meta.listed && info.visibility == LobbyVisibility::Public,
                        directory_error: dir_meta.last_error,
                        virtual_ip: rt.handle.virtual_ip(),
                        host_ip: rt.handle.virtual_ip(),
                        invite_ticket,
                        endpoints,
                        lobby_info: info,
                        peers,
                        whitelist,
                        blocklist,
                        ping_ms: Some(0),
                        disconnect_reason: None,
                    });
                }
                ActiveSession::Guest(rt) => {
                    if rt.nic_mode == NicMode::Wintun {
                        nic_mode = NicMode::Wintun;
                    } else if nic_mode == NicMode::None {
                        nic_mode = rt.nic_mode;
                    }
                    if nic_note.is_none() {
                        nic_note = rt.nic_note.clone();
                    }
                    let info = rt.handle.lobby_info();
                    let peers = rt.handle.peers();
                    let is_conn = rt.handle.is_connected();

                    if sync_broadcasts && is_conn && rt.app_id > 0 {
                        let ips: Vec<Ipv4Addr> = peers.iter().map(|p| p.virtual_ip).collect();
                        let encoded = format_broadcast_lines(rt.handle.assigned_ip(), &ips);
                        if encoded != rt.last_broadcasts {
                            write_goldberg_custom_broadcasts(
                                rt.app_id,
                                rt.steam_folder.as_deref(),
                                rt.custom_target_folder.as_deref(),
                                &encoded,
                            );
                            rt.last_broadcasts = encoded;
                        }
                    }

                    let room_name = if !info.name.is_empty() {
                        info.name.clone()
                    } else if !rt.room_name.is_empty() {
                        rt.room_name.clone()
                    } else {
                        info.lobby_id.clone()
                    };
                    let vis = if info.visibility == LobbyVisibility::Public {
                        "public".to_owned()
                    } else {
                        "private".to_owned()
                    };
                    let mode_tag = info
                        .game
                        .as_ref()
                        .map(|g| g.mode_tag.trim().to_owned())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "LAN".into());
                    networks.push(ActiveLobbyView {
                        lobby_id: rt.lobby_id.clone(),
                        app_id: rt.app_id,
                        game_title: rt.game_title.clone(),
                        mode: "guest".into(),
                        is_connected: is_conn,
                        room_name,
                        visibility: vis,
                        mode_tag,
                        public_listed: false,
                        directory_error: None,
                        virtual_ip: rt.handle.assigned_ip(),
                        host_ip: rt.handle.host_ip(),
                        invite_ticket: None,
                        endpoints: Vec::new(),
                        lobby_info: info,
                        peers,
                        whitelist: Vec::new(),
                        blocklist: Vec::new(),
                        ping_ms: rt.handle.ping_ms(),
                        disconnect_reason: rt.handle.disconnect_reason(),
                    });
                }
            }
        }

        if !dead_host_ids.is_empty() {
            let mut dead_sessions = Vec::with_capacity(dead_host_ids.len());
            for dead_id in dead_host_ids {
                if let Some(sess) = self.take_session(&dead_id) {
                    dead_sessions.push(sess);
                }
            }
            if !dead_sessions.is_empty() {
                self.cleanup_unused_goldberg_broadcasts(&dead_sessions);
                tokio::spawn(async move {
                    Self::shutdown_many(dead_sessions).await;
                });
            }
        }

        LobbiesSnapshot {
            identity: LobbyIdentityView {
                peer_id: self.identity.peer_id.0.clone(),
                display_name: self.identity.display_name.clone(),
            },
            settings: self.settings.clone(),
            driver: LobbyDriverStatus {
                wintun_found: located_dll.is_some(),
                wintun_path: located_dll.map(|p| p.to_string_lossy().to_string()),
                is_admin,
                nic_mode,
                nic_note,
            },
            networks,
            recent_rooms: self.recent_rooms.clone(),
        }
    }
}

fn format_broadcast_lines(local_ip: Ipv4Addr, peer_ips: &[Ipv4Addr]) -> String {
    let oct = local_ip.octets();
    let bcast = Ipv4Addr::new(oct[0], oct[1], 0, 255);
    let mut lines: Vec<String> = Vec::with_capacity(peer_ips.len() + 1);
    lines.push(bcast.to_string());
    for ip in peer_ips {
        if *ip != local_ip {
            let s = ip.to_string();
            if !lines.contains(&s) {
                lines.push(s);
            }
        }
    }
    lines.join("\n")
}

fn write_goldberg_custom_broadcasts(
    app_id: u32,
    steam_folder: Option<&str>,
    custom_target_folder: Option<&str>,
    content: &str,
) {
    if let Ok(root) = resolve_goldberg_root(
        app_id,
        steam_folder.map(str::to_owned),
        custom_target_folder.map(str::to_owned),
    ) {
        for sdir in find_goldberg_settings_dirs(&root) {
            let parent_has_dll = sdir
                .parent()
                .map(|p| p.is_dir() && (p.join("steam_api64.dll").is_file() || p.join("steam_api.dll").is_file()))
                .unwrap_or(false);
            if sdir.is_dir() || parent_has_dll {
                let _ = fs::create_dir_all(&sdir);
                let _ = fs::write(sdir.join("custom_broadcasts.txt"), content);
            }
        }
    }
    let saves_dir = get_goldberg_saves_dir();
    if saves_dir.is_dir() {
        let global_settings = saves_dir.join("settings");
        let _ = fs::create_dir_all(&global_settings);
        let _ = fs::write(global_settings.join("custom_broadcasts.txt"), content);
    }
    let appdata_settings = saves_dir.join(app_id.to_string()).join("settings");
    if appdata_settings.is_dir() {
        let _ = fs::write(appdata_settings.join("custom_broadcasts.txt"), content);
    }
}

fn clear_goldberg_custom_broadcasts(
    app_id: u32,
    steam_folder: Option<&str>,
    custom_target_folder: Option<&str>,
    clear_global: bool,
) {
    if app_id == 0 {
        return;
    }
    if let Ok(root) = resolve_goldberg_root(
        app_id,
        steam_folder.map(str::to_owned),
        custom_target_folder.map(str::to_owned),
    ) {
        for sdir in find_goldberg_settings_dirs(&root) {
            let target = sdir.join("custom_broadcasts.txt");
            if target.is_file() {
                let _ = fs::remove_file(target);
            }
        }
    }
    let saves_dir = get_goldberg_saves_dir();
    if clear_global {
        let global_target = saves_dir.join("settings").join("custom_broadcasts.txt");
        if global_target.is_file() {
            let _ = fs::remove_file(global_target);
        }
    }
    let target = saves_dir
        .join(app_id.to_string())
        .join("settings")
        .join("custom_broadcasts.txt");
    if target.is_file() {
        let _ = fs::remove_file(target);
    }
}

fn derive_steam_id64(peer_id: &str) -> String {
    let mut h = Sha256::new();
    h.update(b"deadstream-steamid64:");
    h.update(peer_id.as_bytes());
    let digest = h.finalize();
    let suffix = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) as u64;
    (76561198000000000u64 + suffix).to_string()
}

fn sync_identity_to_goldberg(
    app_id: u32,
    steam_folder: Option<&str>,
    custom_target_folder: Option<&str>,
    peer_id: &str,
    display_name: &str,
) {
    if cfg!(test) || app_id == 0 {
        return;
    }
    let sf = steam_folder.map(str::to_owned);
    let cf = custom_target_folder.map(str::to_owned);
    if let Ok(mut current) = get_goldberg_game_settings_sync(app_id, sf.clone(), cf.clone()) {
        let unique_id = derive_steam_id64(peer_id);
        let mut changed = false;
        if current.user_steam_id.trim().is_empty()
            || current.user_steam_id.trim() == "76561197960287930"
        {
            current.user_steam_id = unique_id;
            changed = true;
        }
        let clean_name = display_name.trim();
        if !clean_name.is_empty()
            && (current.nickname.trim().is_empty() || current.nickname.trim() == "DeadStream Player")
        {
            current.nickname = clean_name.chars().take(32).collect();
            changed = true;
        }
        if changed {
            let _ = set_goldberg_game_settings_sync(app_id, sf, cf, current);
        }
    }
}

fn has_goldberg_dll_in_root(root: &Path) -> bool {
    let dlls = collect_steam_api_dlls(root);
    for (dll_path, _) in dlls {
        if let Ok(bytes) = fs::read(&dll_path) {
            if is_goldberg_dll_bytes(&bytes) {
                return true;
            }
        }
    }
    false
}

fn detect_goldberg_applied_local(
    app_id: u32,
    steam_folder: Option<&str>,
    custom_target_folder: Option<&str>,
    root: &Path,
) -> bool {
    if is_goldberg_applied_sync(
        app_id,
        steam_folder.map(str::to_owned),
        custom_target_folder.map(str::to_owned),
    )
    .unwrap_or(false)
    {
        return true;
    }
    if root.join(GOLDBERG_MARKER_FILE).is_file() || root.join(GOLDBERG_MARKER_JSON).is_file() {
        return true;
    }
    has_goldberg_dll_in_root(root)
}

fn extract_lan_categories(app_data: &serde_json::Value) -> (bool, Vec<String>) {
    let Some(cats) = app_data.get("categories").and_then(|v| v.as_array()) else {
        return (false, Vec::new());
    };
    let mut tags = Vec::new();
    for cat in cats {
        let id = cat.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let desc = cat
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        let lower = desc.to_lowercase();
        let is_lan_or_mp = LAN_CATEGORY_IDS.contains(&id)
            || lower.contains("lan")
            || lower.contains("multi-player")
            || lower.contains("co-op")
            || lower.contains("pvp");
        if is_lan_or_mp && !desc.is_empty() && !tags.iter().any(|t: &String| t == desc) {
            tags.push(desc.to_owned());
        }
    }
    tags.sort_by(|a, b| {
        let a_lan = a.to_lowercase().contains("lan");
        let b_lan = b.to_lowercase().contains("lan");
        b_lan.cmp(&a_lan).then_with(|| a.cmp(b))
    });
    tags.truncate(3);
    (!tags.is_empty(), tags)
}

async fn fetch_game_lobby_meta(app_id: u32) -> Option<CachedGameLobbyMeta> {
    let url = "https://store.steampowered.com/api/appdetails";
    let mut res = None;
    for attempt in 0..3 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(500 * attempt as u64)).await;
        }
        let Ok(resp) = shared_http_client()
            .get(url)
            .query(&[
                ("appids", app_id.to_string()),
                ("l", "english".to_owned()),
                ("cc", "us".to_owned()),
            ])
            .timeout(Duration::from_secs(6))
            .send()
            .await
        else {
            continue;
        };
        if resp.status().as_u16() == 429 && attempt < 2 {
            continue;
        }
        res = Some(resp);
        break;
    }
    let res = res?;
    let json = res.json::<serde_json::Value>().await.ok()?;
    let entry = json.get(&app_id.to_string())?;
    if entry.get("success").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    let data = entry.get("data")?;
    let (supports_lan, lan_tags) = extract_lan_categories(data);

    let mut detected_drm = data
        .get("drm_notice")
        .and_then(|v| v.as_str())
        .and_then(|s| classify_drm_string(s, false));

    if detected_drm.is_none() {
        if let Some(ext) = data.get("ext_user_account_notice").and_then(|v| v.as_str()) {
            let lower = ext.to_lowercase();
            if lower.contains("ubisoft")
                || lower.contains("uplay")
                || lower.contains("rockstar")
                || lower.contains("ea ")
                || lower.contains("ea app")
                || lower.contains("origin")
                || lower.contains("electronic arts")
                || lower.contains("battle.net")
                || lower.contains("battlenet")
            {
                detected_drm = classify_drm_string(ext, false);
            }
        }
    }
    if detected_drm.is_none() {
        if let Some(legal) = data.get("legal_notice").and_then(|v| v.as_str()) {
            detected_drm = classify_drm_string(legal, true);
        }
    }

    Some(CachedGameLobbyMeta {
        app_id,
        supports_lan,
        lan_tags,
        has_third_party_drm: detected_drm.is_some(),
        drm_name: detected_drm,
        checked_at: unix_now(),
    })
}

fn normalize_lobby_name(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn clean_lobby_display_name(name: &str, fallback_title: &str) -> String {
    let collapsed = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        format!("{} Lobby", fallback_title.chars().take(28).collect::<String>())
    } else {
        collapsed.chars().take(48).collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DuplicateNameReason {
    Active,
    Saved,
}

fn find_duplicate_hosted_name(
    recent_rooms: &[SavedLobbyEntry],
    sessions: &[ActiveSession],
    app_id: u32,
    clean_name: &str,
    excluding_lobby_id: Option<&str>,
) -> Option<DuplicateNameReason> {
    let target = normalize_lobby_name(clean_name);
    if target.is_empty() {
        return None;
    }
    let dup_active = sessions.iter().any(|s| match s {
        ActiveSession::Host(rt) => {
            rt.app_id == app_id
                && excluding_lobby_id != Some(rt.lobby_id.as_str())
                && normalize_lobby_name(&rt.room_name) == target
        }
        ActiveSession::Guest(_) => false,
    });
    if dup_active {
        return Some(DuplicateNameReason::Active);
    }
    let dup_saved = recent_rooms.iter().any(|r| {
        r.saved
            && r.role == "host"
            && r.app_id == app_id
            && excluding_lobby_id != Some(r.lobby_id.as_str())
            && normalize_lobby_name(&r.name) == target
    });
    if dup_saved {
        Some(DuplicateNameReason::Saved)
    } else {
        None
    }
}

fn check_single_joined_lobby_limit(
    sessions: &[ActiveSession],
    target_lobby_id: &str,
) -> Result<(), String> {
    for session in sessions {
        match session {
            ActiveSession::Host(rt) if rt.lobby_id == target_lobby_id => {
                return Err("You are already hosting this lobby.".into());
            }
            ActiveSession::Guest(rt) => {
                if rt.lobby_id == target_lobby_id {
                    return Err("Already connected to this lobby.".into());
                }
                return Err(format!(
                    "You can only join one lobby at a time. Leave \"{}\" first.",
                    rt.room_name
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn lobbies_get_state(
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_scan_eligible_games(
    candidates: Vec<LobbyCandidateInput>,
    steam_folder: Option<String>,
    force_refresh: Option<bool>,
    service: State<'_, LobbyService>,
) -> Result<Vec<LobbyEligibleGame>, String> {
    let force = force_refresh.unwrap_or(false);
    let mut seen = HashSet::new();
    let mut filtered = Vec::new();
    for item in candidates {
        if item.app_id == 0 || item.app_id == 480 || item.app_id == 228980 {
            continue;
        }
        if seen.insert(item.app_id) {
            filtered.push(item);
        }
    }

    let now = unix_now();
    let sem = Arc::new(Semaphore::new(4));
    let mut tasks = Vec::with_capacity(filtered.len());

    for cand in filtered {
        let sem = sem.clone();
        let cache = service.meta_cache.clone();
        let sf = steam_folder.clone();
        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.ok()?;
            let app_id = cand.app_id;
            let custom_folder = cand.custom_target_folder.clone();
            let sf_local = sf.clone();

            let local_info = tokio::task::spawn_blocking(move || {
                let root = resolve_goldberg_root(app_id, sf_local.clone(), custom_folder.clone()).ok()?;
                if !root.is_dir() {
                    return None;
                }
                let goldberg_applied =
                    detect_goldberg_applied_local(app_id, sf_local.as_deref(), custom_folder.as_deref(), &root);
                let local_drm = check_local_dir_for_drm(&root, 0);
                let gb_cfg = get_goldberg_game_settings_sync(app_id, sf_local, custom_folder).ok();
                let install_dir = root.to_string_lossy().to_string();
                Some((goldberg_applied, local_drm, gb_cfg, install_dir))
            })
            .await
            .ok()??;

            let (goldberg_applied, local_drm, gb_cfg, install_dir) = local_info;
            if local_drm.is_some() && !goldberg_applied {
                return None;
            }

            let cached = if force {
                None
            } else {
                cache
                    .lock()
                    .await
                    .get(&app_id)
                    .filter(|m| now.saturating_sub(m.checked_at) < CACHE_TTL_SECS)
                    .cloned()
            };

            let meta = match cached {
                Some(m) => Some(m),
                None => {
                    let fetched = fetch_game_lobby_meta(app_id).await;
                    if let Some(ref m) = fetched {
                        cache.lock().await.insert(app_id, m.clone());
                    }
                    fetched
                }
            };

            let (supports_lan, lan_tags, remote_drm) = match meta {
                Some(m) => (m.supports_lan, m.lan_tags, m.has_third_party_drm),
                None => {
                    if !goldberg_applied {
                        return None;
                    }
                    (true, vec!["Goldberg LAN".into()], false)
                }
            };

            if !supports_lan {
                return None;
            }

            let goldberg_compatible = !remote_drm && local_drm.is_none();
            if !goldberg_applied && !goldberg_compatible {
                return None;
            }

            let name = cand
                .name
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("Game {app_id}"));

            let (goldberg_nickname, listen_port) = match gb_cfg {
                Some(c) => (c.nickname, c.listen_port),
                None => ("DeadStream Player".into(), 4788),
            };

            Some(LobbyEligibleGame {
                app_id,
                name,
                goldberg_applied,
                goldberg_compatible,
                supports_lan,
                lan_tags,
                goldberg_nickname,
                listen_port,
                install_dir,
                custom_target_folder: cand.custom_target_folder,
            })
        }));
    }

    let mut out = Vec::new();
    for handle in tasks {
        if let Ok(Some(item)) = handle.await {
            out.push(item);
        }
    }
    service.save_meta_cache().await;

    out.sort_by(|a, b| {
        b.goldberg_applied
            .cmp(&a.goldberg_applied)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

#[tauri::command]
pub async fn lobbies_apply_goldberg(
    app: AppHandle,
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    nickname: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<bool, String> {
    let (peer_id, identity_name) = {
        let guard = service.inner.lock().await;
        (
            guard.identity.peer_id.0.clone(),
            guard.identity.display_name.clone(),
        )
    };
    let effective_nick = nickname
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "DeadStream Player")
        .map(str::to_owned)
        .unwrap_or_else(|| identity_name.clone());
    install_goldberg_bypass_impl(
        app,
        app_id,
        steam_folder.clone(),
        custom_target_folder.clone(),
        Some(effective_nick),
    )
    .await?;
    sync_identity_to_goldberg(
        app_id,
        steam_folder.as_deref(),
        custom_target_folder.as_deref(),
        &peer_id,
        &identity_name,
    );
    Ok(true)
}

#[tauri::command]
pub async fn lobbies_update_goldberg_prefs(
    app_id: u32,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    nickname: String,
    listen_port: u16,
    service: State<'_, LobbyService>,
) -> Result<(), String> {
    let (peer_id, identity_name) = {
        let guard = service.inner.lock().await;
        (
            guard.identity.peer_id.0.clone(),
            guard.identity.display_name.clone(),
        )
    };
    let mut current = get_goldberg_game_settings_sync(
        app_id,
        steam_folder.clone(),
        custom_target_folder.clone(),
    )?;
    let clean_nick = nickname.trim();
    if !clean_nick.is_empty() {
        current.nickname = clean_nick.chars().take(32).collect();
    }
    if listen_port > 0 {
        current.listen_port = listen_port;
    }
    if current.user_steam_id.trim().is_empty()
        || current.user_steam_id.trim() == "76561197960287930"
    {
        current.user_steam_id = derive_steam_id64(&peer_id);
    }
    let _ = identity_name;
    set_goldberg_game_settings_sync(app_id, steam_folder, custom_target_folder, current)?;
    Ok(())
}

fn normalize_backend_url(raw: Option<&str>) -> String {
    let candidate = raw.unwrap_or("").trim().trim_end_matches('/');
    if candidate.starts_with("http://") || candidate.starts_with("https://") {
        candidate.to_owned()
    } else {
        DEFAULT_BACKEND_URL.to_owned()
    }
}

fn build_relay_ws_url(base_url: &str, lobby_id: &str, role: &str, auth_param: &str) -> String {
    let clean = base_url.trim().trim_end_matches('/');
    let ws_base = if let Some(rest) = clean.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = clean.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        format!("wss://{clean}")
    };
    if role == "host" {
        format!("{ws_base}/api/lobbies/ws/{lobby_id}?role=host&token={auth_param}")
    } else {
        format!("{ws_base}/api/lobbies/ws/{lobby_id}?role=guest&peerId={auth_param}")
    }
}

fn generate_host_token() -> String {
    let ephem = PeerIdentity::generate("tok");
    let mut h = Sha256::new();
    h.update(ephem.verifying_key_bytes());
    h.update(uuid_short().as_bytes());
    let digest = h.finalize();
    digest.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn visibility_str(vis: LobbyVisibility) -> &'static str {
    if vis == LobbyVisibility::Public {
        "public"
    } else {
        "private"
    }
}

#[derive(Deserialize)]
struct DirectoryListEnvelope {
    lobbies: Vec<PublicLobbyItem>,
}

#[derive(Deserialize)]
struct DirectorySingleEnvelope {
    lobby: PublicLobbyItem,
}

#[derive(Deserialize)]
struct DirectoryErrorEnvelope {
    message: Option<String>,
}

const DIRECTORY_CONFLICT_PREFIX: &str = "CONFLICT:";

async fn publish_directory_lobby(
    backend_url: &str,
    info: &LobbyInfo,
    invite_ticket: &str,
    mode_tag: &str,
    host_token: &str,
) -> Result<(), String> {
    let app_id = info.game.as_ref().and_then(|g| g.app_id).unwrap_or(0);
    let game_title = info
        .game
        .as_ref()
        .map(|g| g.title.as_str())
        .unwrap_or("");
    let url = format!("{backend_url}/api/lobbies/publish");
    let body = serde_json::json!({
        "lobbyId": info.lobby_id,
        "appId": app_id,
        "gameTitle": game_title,
        "name": info.name,
        "hostName": info.host_name,
        "hostPeerId": info.host_peer_id.0,
        "visibility": visibility_str(info.visibility),
        "hasPassword": info.has_password,
        "locked": info.locked,
        "whitelistOnly": info.whitelist_only,
        "maxPlayers": info.max_players,
        "playerCount": info.player_count,
        "modeTag": mode_tag,
        "inviteTicket": invite_ticket,
        "hostToken": host_token,
    });
    let resp = shared_http_client()
        .post(&url)
        .timeout(Duration::from_secs(6))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Directory request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if status.as_u16() == 409 || status.as_u16() == 403 {
            let msg = serde_json::from_str::<DirectoryErrorEnvelope>(&text)
                .ok()
                .and_then(|e| e.message)
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| format!("Directory conflict ({status})"));
            return Err(format!("{DIRECTORY_CONFLICT_PREFIX}{msg}"));
        }
        return Err(format!("Directory returned {status}: {text}"));
    }
    Ok(())
}

async fn heartbeat_directory_lobby(
    backend_url: &str,
    info: &LobbyInfo,
    invite_ticket: Option<&str>,
    mode_tag: &str,
    host_token: &str,
) -> Result<(), String> {
    let url = format!("{backend_url}/api/lobbies/heartbeat");
    let mut body = serde_json::json!({
        "lobbyId": info.lobby_id,
        "name": info.name,
        "visibility": visibility_str(info.visibility),
        "hasPassword": info.has_password,
        "locked": info.locked,
        "whitelistOnly": info.whitelist_only,
        "maxPlayers": info.max_players,
        "playerCount": info.player_count,
        "modeTag": mode_tag,
        "hostToken": host_token,
    });
    if let Some(ticket) = invite_ticket {
        body["inviteTicket"] = serde_json::Value::String(ticket.to_owned());
    }
    let resp = shared_http_client()
        .post(&url)
        .timeout(Duration::from_secs(5))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Heartbeat failed: {e}"))?;
    if resp.status().as_u16() == 404 {
        if let Some(ticket) = invite_ticket {
            return publish_directory_lobby(backend_url, info, ticket, mode_tag, host_token).await;
        }
    }
    if !resp.status().is_success() {
        return Err(format!("Directory heartbeat returned {}", resp.status()));
    }
    Ok(())
}

async fn close_directory_lobby(backend_url: &str, lobby_id: &str, host_token: &str) {
    let url = format!("{backend_url}/api/lobbies/close");
    let body = serde_json::json!({
        "lobbyId": lobby_id,
        "hostToken": host_token,
    });
    let _ = shared_http_client()
        .post(&url)
        .timeout(Duration::from_secs(3))
        .json(&body)
        .send()
        .await;
}

async fn fetch_directory_lobby_raw(
    backend_url: &str,
    lobby_id: &str,
) -> Result<Option<PublicLobbyItem>, String> {
    let url = format!("{backend_url}/api/lobbies/lookup/{lobby_id}");
    let resp = shared_http_client()
        .get(&url)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| format!("Could not reach DeadStream lobby directory: {e}"))?;
    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!("Lobby lookup returned HTTP {}", resp.status()));
    }
    let env: DirectorySingleEnvelope = resp
        .json()
        .await
        .map_err(|e| format!("Invalid directory response: {e}"))?;
    Ok(Some(env.lobby))
}

async fn lookup_directory_lobby(backend_url: &str, lobby_id: &str) -> Result<PublicLobbyItem, String> {
    let clean_id = lobby_id.trim();
    if clean_id.is_empty() {
        return Err("Enter a Room ID or pb1: invite code.".into());
    }
    if clean_id.len() == 6 && clean_id.chars().all(|c| c.is_ascii_alphanumeric()) {
        let upper = clean_id.to_ascii_uppercase();
        if let Some(item) = fetch_directory_lobby_raw(backend_url, &upper).await? {
            return Ok(item);
        }
        if upper != clean_id {
            if let Some(item) = fetch_directory_lobby_raw(backend_url, clean_id).await? {
                return Ok(item);
            }
        }
    } else if let Some(item) = fetch_directory_lobby_raw(backend_url, clean_id).await? {
        return Ok(item);
    }
    Err(format!("Lobby \"{clean_id}\" was not found or is offline."))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn lobbies_list_public_lobbies(
    app_ids: Option<Vec<u32>>,
    app_id: Option<u32>,
    query: Option<String>,
    backend_url: Option<String>,
) -> Result<Vec<PublicLobbyItem>, String> {
    let base = normalize_backend_url(backend_url.as_deref());
    let mut url = format!("{base}/api/lobbies");
    let mut params: Vec<(&str, String)> = Vec::new();
    if let Some(single) = app_id.filter(|&id| id > 0) {
        params.push(("appId", single.to_string()));
    } else if let Some(ids) = app_ids.filter(|v| !v.is_empty()) {
        let joined = ids
            .into_iter()
            .filter(|&id| id > 0)
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        if !joined.is_empty() {
            params.push(("appIds", joined));
        }
    }
    if let Some(q) = query.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
        params.push(("q", q));
    }
    if !params.is_empty() {
        let qs = reqwest::Url::parse_with_params("https://local.invalid/", &params)
            .ok()
            .and_then(|u| u.query().map(str::to_owned));
        if let Some(qs) = qs {
            url.push('?');
            url.push_str(&qs);
        }
    }
    let resp = shared_http_client()
        .get(&url)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| format!("Could not load public lobbies: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Public lobby directory returned {}", resp.status()));
    }
    let env: DirectoryListEnvelope = resp
        .json()
        .await
        .map_err(|e| format!("Invalid public lobbies response: {e}"))?;
    Ok(env.lobbies)
}

struct InFlightReservation {
    inner: Arc<Mutex<LobbyInner>>,
    octet: u8,
    adapter_name: String,
    bind_port: u16,
    lobby_id: String,
    host_name: Option<(u32, String)>,
    is_guest: bool,
    released: bool,
}

impl InFlightReservation {
    fn release_locked(&mut self, inner: &mut LobbyInner) {
        if !self.released {
            inner.release_reservation(
                self.octet,
                &self.adapter_name,
                self.bind_port,
                &self.lobby_id,
                self.host_name.as_ref(),
                self.is_guest,
            );
            self.released = true;
        }
    }

    async fn release(&mut self) {
        if !self.released {
            let inner = self.inner.clone();
            let mut guard = inner.lock().await;
            self.release_locked(&mut guard);
        }
    }
}

impl Drop for InFlightReservation {
    fn drop(&mut self) {
        if self.released {
            return;
        }
        let inner = self.inner.clone();
        let octet = self.octet;
        let adapter_name = std::mem::take(&mut self.adapter_name);
        let bind_port = self.bind_port;
        let lobby_id = std::mem::take(&mut self.lobby_id);
        let host_name = self.host_name.take();
        let is_guest = self.is_guest;
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                let mut guard = inner.lock().await;
                guard.release_reservation(
                    octet,
                    &adapter_name,
                    bind_port,
                    &lobby_id,
                    host_name.as_ref(),
                    is_guest,
                );
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn lobbies_host_room(
    app_id: u32,
    game_title: String,
    name: String,
    password: Option<String>,
    max_players: u16,
    whitelist_only: bool,
    visibility: Option<String>,
    mode_tag: Option<String>,
    lobby_id: Option<String>,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    backend_url: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let clean_title = if game_title.trim().is_empty() {
        format!("Game {app_id}")
    } else {
        game_title.trim().to_owned()
    };
    let clean_name = clean_lobby_display_name(&name, &clean_title);
    let vis_is_public = !matches!(
        visibility.as_deref().map(str::trim),
        Some(v) if v.eq_ignore_ascii_case("private")
    );
    let lobby_vis = if vis_is_public {
        LobbyVisibility::Public
    } else {
        LobbyVisibility::Private
    };
    let clean_mode_tag: String = mode_tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(24).collect())
        .unwrap_or_else(|| "LAN".into());
    let base_url = normalize_backend_url(backend_url.as_deref());
    let provided_id = lobby_id
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());

    let host_name_key = (app_id, normalize_lobby_name(&clean_name));
    let has_password = password.as_deref().is_some_and(|p| !p.trim().is_empty());

    let (
        subnet_octet,
        adapter_name,
        bind_port,
        settings_snapshot,
        identity,
        resolved_lobby_id,
        host_token,
        restored_acl,
    ) = {
        let mut guard = service.inner.lock().await;
        if guard.relaunching {
            return Err("DeadStream is restarting as Administrator.".into());
        }
        if let Some(ref id) = provided_id {
            if guard.in_flight_lobby_ids.contains(id)
                || guard
                    .sessions
                    .iter()
                    .any(|s| LobbyInner::session_lobby_id(s) == id)
            {
                return Err(format!("Lobby \"{clean_name}\" is already live."));
            }
        }

        if guard.in_flight_host_names.contains(&host_name_key) {
            return Err(format!(
                "You already have an active \"{clean_name}\" lobby for this game."
            ));
        }

        match find_duplicate_hosted_name(
            &guard.recent_rooms,
            &guard.sessions,
            app_id,
            &clean_name,
            provided_id.as_deref(),
        ) {
            Some(DuplicateNameReason::Active) => {
                return Err(format!(
                    "You already have an active \"{clean_name}\" lobby for this game."
                ));
            }
            Some(DuplicateNameReason::Saved) => {
                return Err(format!(
                    "A lobby named \"{clean_name}\" is already saved for this game. Host it from Saved Lobbies or choose a different name."
                ));
            }
            None => {}
        }

        let subnet_octet = guard.next_subnet_octet();
        let adapter_name = guard.next_adapter_name();
        let bind_port = guard.next_bind_port();
        let settings_snapshot = guard.settings.clone();
        let identity = guard.identity.clone();

        let resolved_lobby_id = if let Some(id) = provided_id.clone() {
            id
        } else {
            let mut candidate = generate_room_id();
            for _ in 0..12 {
                let clash = guard.in_flight_lobby_ids.contains(&candidate)
                    || guard
                        .sessions
                        .iter()
                        .any(|s| LobbyInner::session_lobby_id(s) == candidate)
                    || guard.recent_rooms.iter().any(|r| r.lobby_id == candidate);
                if !clash {
                    break;
                }
                candidate = generate_room_id();
            }
            candidate
        };

        let host_token = provided_id
            .as_deref()
            .and_then(|id| {
                guard
                    .recent_rooms
                    .iter()
                    .find(|r| r.lobby_id == id)
                    .and_then(|r| r.host_token.clone())
                    .filter(|t| t.len() >= 16)
            })
            .unwrap_or_else(generate_host_token);
        let restored_acl = guard
            .recent_rooms
            .iter()
            .find(|r| r.lobby_id == resolved_lobby_id)
            .map(|r| (r.blocked_peers.clone(), r.whitelist.clone()));

        guard.in_flight_octets.insert(subnet_octet);
        guard.in_flight_adapters.insert(adapter_name.clone());
        if bind_port != 0 {
            guard.in_flight_ports.insert(bind_port);
        }
        guard.in_flight_lobby_ids.insert(resolved_lobby_id.clone());
        guard.in_flight_host_names.insert(host_name_key.clone());

        (
            subnet_octet,
            adapter_name,
            bind_port,
            settings_snapshot,
            identity,
            resolved_lobby_id,
            host_token,
            restored_acl,
        )
    };

    let mut reservation = InFlightReservation {
        inner: service.inner.clone(),
        octet: subnet_octet,
        adapter_name: adapter_name.clone(),
        bind_port,
        lobby_id: resolved_lobby_id.clone(),
        host_name: Some(host_name_key),
        is_guest: false,
        released: false,
    };

    let custom_dll = settings_snapshot
        .wintun_dll_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let nic_adapter = adapter_name.clone();
    let nic_settings = settings_snapshot.clone();
    let (tun, wintun_nic, fallback_nic, nic_mode, nic_note) =
        match tokio::task::spawn_blocking(move || {
            open_nic(
                &nic_adapter,
                Ipv4Addr::new(100, subnet_octet, 0, 1),
                custom_dll.as_deref(),
                &nic_settings,
            )
        })
        .await
        {
            Ok(res) => res,
            Err(err) => {
                reservation.release().await;
                return Err(format!("Failed to initialize virtual adapter: {err}"));
            }
        };

    let bind_addr: SocketAddr = match format!("0.0.0.0:{bind_port}").parse() {
        Ok(addr) => addr,
        Err(err) => {
            shutdown_platform_nic(wintun_nic).await;
            reservation.release().await;
            return Err(format!("Invalid bind port: {err}"));
        }
    };

    let relay_ws_url = Some(build_relay_ws_url(
        &base_url,
        &resolved_lobby_id,
        "host",
        &host_token,
    ));

    let cfg = HostConfig {
        lobby_id: resolved_lobby_id.clone(),
        name: clean_name.clone(),
        game: Some(GameDescriptor {
            app_id: Some(app_id),
            title: clean_title.clone(),
            version_tag: String::new(),
            mode_tag: clean_mode_tag.clone(),
        }),
        tags: vec![clean_mode_tag.clone()],
        visibility: lobby_vis,
        password: password.filter(|p| !p.trim().is_empty()),
        max_players: max_players.clamp(2, 64),
        bind_addr,
        subnet_prefix: [100, subnet_octet],
        enable_stun: settings_snapshot.stun_enabled,
        enable_upnp: settings_snapshot.upnp_enabled,
        relay_ws_url,
    };

    let handle = match HostHub::start(identity.clone(), cfg, tun).await {
        Ok(h) => h,
        Err(err) => {
            shutdown_platform_nic(wintun_nic).await;
            reservation.release().await;
            return Err(err.to_string());
        }
    };

    if whitelist_only {
        let _ = handle.set_whitelist_only(true).await;
    }
    if let Some((saved_blocks, saved_wl)) = restored_acl {
        for pid_str in saved_wl {
            if let Ok(pid) = parse_peer_id(&pid_str) {
                let _ = handle.add_whitelist(pid).await;
            }
        }
        for entry in saved_blocks {
            if !entry.peer_id.is_valid_format() {
                continue;
            }
            let reason = if entry.reason.trim().is_empty() {
                "Blocked by host".to_owned()
            } else {
                entry.reason
            };
            let _ = handle.block_peer(entry.peer_id, reason).await;
        }
    }

    let actual_port = handle.local_addr().port();
    let (invite_ticket, lobby_info) = tokio::join!(
        async { handle.invite_ticket().await.ok() },
        async { handle.lobby_info().await.ok() },
    );

    let dir_meta = Arc::new(std::sync::RwLock::new(DirectorySyncMeta {
        visibility: visibility_str(lobby_vis).into(),
        mode_tag: clean_mode_tag.clone(),
        listed: false,
        last_error: None,
    }));

    if let (Some(info), Some(ticket)) = (lobby_info.as_ref(), invite_ticket.as_deref()) {
        match publish_directory_lobby(&base_url, info, ticket, &clean_mode_tag, &host_token).await {
            Ok(()) => {
                if let Ok(mut m) = dir_meta.write() {
                    m.listed = vis_is_public;
                    m.last_error = None;
                }
            }
            Err(err) => {
                if let Some(conflict_msg) = err.strip_prefix(DIRECTORY_CONFLICT_PREFIX) {
                    handle.shutdown().await;
                    shutdown_platform_nic(wintun_nic).await;
                    reservation.release().await;
                    return Err(conflict_msg.to_owned());
                }
                if let Ok(mut m) = dir_meta.write() {
                    m.listed = false;
                    m.last_error = Some(err);
                }
            }
        }
    }

    if app_id > 0 {
        let sf = steam_folder.clone();
        let ctf = custom_target_folder.clone();
        let pid_str = identity.peer_id.0.clone();
        let nick = identity.display_name.clone();
        let _ = tokio::task::spawn_blocking(move || {
            sync_identity_to_goldberg(app_id, sf.as_deref(), ctf.as_deref(), &pid_str, &nick);
        })
        .await;
    }

    let (hb_stop_tx, mut hb_stop_rx) = oneshot::channel::<()>();
    let hb_base_url = base_url.clone();
    let hb_token = host_token.clone();
    let hb_meta = dir_meta.clone();
    let service_inner = service.inner.clone();
    let hb_lobby_id = resolved_lobby_id.clone();

    let hb_task = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(20));
        interval.tick().await;
        loop {
            tokio::select! {
                _ = &mut hb_stop_rx => break,
                _ = interval.tick() => {
                    let payload = {
                        let g = service_inner.lock().await;
                        match g.find_host(Some(&hb_lobby_id)) {
                            Ok(rt) => {
                                let (info_res, ticket_res) = tokio::join!(
                                    rt.handle.lobby_info(),
                                    rt.handle.invite_ticket(),
                                );
                                Some((info_res, ticket_res.ok()))
                            }
                            Err(_) => None,
                        }
                    };
                    let Some((info_res, ticket)) = payload else {
                        break;
                    };
                    let Ok(info) = info_res else { continue; };
                    let mode_tag = hb_meta
                        .read()
                        .map(|m| m.mode_tag.clone())
                        .unwrap_or_else(|_| "LAN".into());
                    match heartbeat_directory_lobby(
                        &hb_base_url,
                        &info,
                        ticket.as_deref(),
                        &mode_tag,
                        &hb_token,
                    )
                    .await
                    {
                        Ok(()) => {
                            if let Ok(mut m) = hb_meta.write() {
                                m.listed = info.visibility == LobbyVisibility::Public;
                                m.visibility = visibility_str(info.visibility).into();
                                m.last_error = None;
                            }
                        }
                        Err(err) => {
                            if let Ok(mut m) = hb_meta.write() {
                                m.last_error = Some(err);
                            }
                        }
                    }
                }
            }
        }
    });

    let mut guard = service.inner.lock().await;
    reservation.release_locked(&mut guard);

    if guard.relaunching {
        drop(guard);
        let _ = hb_stop_tx.send(());
        let _ = hb_task.await;
        handle.shutdown().await;
        shutdown_platform_nic(wintun_nic).await;
        let _ = close_directory_lobby(&base_url, &resolved_lobby_id, &host_token).await;
        return Err("DeadStream is restarting as Administrator.".into());
    }

    let same_id_active = guard
        .sessions
        .iter()
        .any(|s| LobbyInner::session_lobby_id(s) == resolved_lobby_id);
    let duplicate_name_conflict = find_duplicate_hosted_name(
        &guard.recent_rooms,
        &guard.sessions,
        app_id,
        &clean_name,
        provided_id.as_deref(),
    );

    if same_id_active || duplicate_name_conflict.is_some() {
        drop(guard);
        let _ = hb_stop_tx.send(());
        let _ = hb_task.await;
        handle.shutdown().await;
        shutdown_platform_nic(wintun_nic).await;
        if !same_id_active {
            let _ = close_directory_lobby(&base_url, &resolved_lobby_id, &host_token).await;
        }
        let msg = match duplicate_name_conflict {
            Some(DuplicateNameReason::Saved) => format!(
                "A lobby named \"{clean_name}\" is already saved for this game. Host it from Saved Lobbies or choose a different name."
            ),
            _ => format!("Lobby \"{clean_name}\" is already live."),
        };
        return Err(msg);
    }

    guard.upsert_recent(
        SavedLobbyEntry {
            lobby_id: resolved_lobby_id.clone(),
            app_id,
            game_title: clean_title.clone(),
            name: clean_name.clone(),
            role: "host".into(),
            invite_ticket: invite_ticket.clone(),
            last_used_at: unix_now(),
            saved: false,
            max_players: Some(max_players.clamp(2, 64)),
            whitelist_only: Some(whitelist_only),
            visibility: Some(visibility_str(lobby_vis).into()),
            mode_tag: Some(clean_mode_tag.clone()),
            host_token: Some(host_token.clone()),
            has_password,
            blocked_peers: Vec::new(),
            whitelist: Vec::new(),
        },
        true,
    );

    guard.sessions.push(ActiveSession::Host(HostRuntime {
        lobby_id: resolved_lobby_id,
        app_id,
        game_title: clean_title,
        room_name: clean_name,
        subnet_octet,
        adapter_name,
        bind_port: actual_port,
        steam_folder,
        custom_target_folder,
        last_broadcasts: String::new(),
        host_token,
        backend_url: base_url,
        directory_meta: dir_meta,
        heartbeat_stop_tx: Some(hb_stop_tx),
        heartbeat_task: Some(hb_task),
        handle,
        #[cfg(windows)]
        nic: wintun_nic,
        _fallback_nic: fallback_nic,
        nic_mode,
        nic_note,
    }));

    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_join_room(
    invite_code: String,
    password: Option<String>,
    expected_app_id: Option<u32>,
    steam_folder: Option<String>,
    custom_target_folder: Option<String>,
    backend_url: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let trimmed = invite_code.trim();
    if trimmed.is_empty() {
        return Err("Enter a Room ID or pb1: invite code.".into());
    }
    {
        let guard = service.inner.lock().await;
        if guard.relaunching {
            return Err("DeadStream is restarting as Administrator.".into());
        }
        if guard.in_flight_guest_lobby.is_some() {
            return Err("Already connecting to a lobby.".into());
        }
        if let Some(existing) = guard.sessions.iter().find_map(|s| match s {
            ActiveSession::Guest(rt) => Some(rt.room_name.clone()),
            _ => None,
        }) {
            return Err(format!(
                "You can only join one lobby at a time. Leave \"{existing}\" first."
            ));
        }
    }
    let join_base_url = normalize_backend_url(backend_url.as_deref());
    let resolved_ticket_str = if trimmed
        .get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("pb1:"))
    {
        format!("pb1:{}", &trimmed[4..])
    } else {
        let item = lookup_directory_lobby(&join_base_url, trimmed).await?;
        if item.locked {
            return Err(format!("Lobby \"{}\" is locked by the host.", item.name));
        }
        item.invite_ticket
    };
    let ticket = InviteTicket::decode(&resolved_ticket_str).map_err(|e| e.to_string())?;
    let ticket_app_id = ticket.game.as_ref().and_then(|g| g.app_id).unwrap_or(0);
    if let Some(exp) = expected_app_id.filter(|&id| id > 0) {
        if ticket_app_id > 0 && ticket_app_id != exp {
            let ticket_title = ticket
                .game
                .as_ref()
                .map(|g| g.title.as_str())
                .unwrap_or("another game");
            return Err(format!("Invite belongs to {ticket_title} (App ID {ticket_app_id})."));
        }
    }

    let app_id = if ticket_app_id > 0 {
        ticket_app_id
    } else {
        expected_app_id.unwrap_or(0)
    };
    let game_title = ticket
        .game
        .as_ref()
        .map(|g| g.title.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("Game {app_id}"));

    let stored_invite = ticket
        .encode()
        .ok()
        .unwrap_or_else(|| invite_code.trim().to_owned());

    let (subnet_octet, adapter_name, settings_snapshot, identity) = {
        let mut guard = service.inner.lock().await;
        check_single_joined_lobby_limit(&guard.sessions, &ticket.lobby_id)?;
        if guard.in_flight_guest_lobby.is_some() {
            return Err("Already connecting to a lobby.".into());
        }
        if guard.in_flight_lobby_ids.contains(&ticket.lobby_id) {
            return Err("You are already hosting this lobby.".into());
        }
        if ticket.host_peer_id == guard.identity.peer_id {
            return Err("You cannot join your own lobby as a guest.".into());
        }

        let subnet_octet = guard.next_subnet_octet();
        let adapter_name = guard.next_adapter_name();
        let settings_snapshot = guard.settings.clone();
        let identity = guard.identity.clone();

        guard.in_flight_octets.insert(subnet_octet);
        guard.in_flight_adapters.insert(adapter_name.clone());
        guard.in_flight_lobby_ids.insert(ticket.lobby_id.clone());
        guard.in_flight_guest_lobby = Some(ticket.lobby_id.clone());

        (subnet_octet, adapter_name, settings_snapshot, identity)
    };

    let mut reservation = InFlightReservation {
        inner: service.inner.clone(),
        octet: subnet_octet,
        adapter_name: adapter_name.clone(),
        bind_port: 0,
        lobby_id: ticket.lobby_id.clone(),
        host_name: None,
        is_guest: true,
        released: false,
    };

    let custom_dll = settings_snapshot
        .wintun_dll_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let nic_adapter = adapter_name.clone();
    let nic_settings = settings_snapshot.clone();
    #[allow(unused_mut)]
    let (tun, mut wintun_nic, fallback_nic, nic_mode, nic_note) =
        match tokio::task::spawn_blocking(move || {
            open_nic(
                &nic_adapter,
                Ipv4Addr::new(100, subnet_octet, 0, 254),
                custom_dll.as_deref(),
                &nic_settings,
            )
        })
        .await
        {
            Ok(res) => res,
            Err(err) => {
                reservation.release().await;
                return Err(format!("Failed to initialize virtual adapter: {err}"));
            }
        };

    let relay_ws_url = build_relay_ws_url(
        &join_base_url,
        &ticket.lobby_id,
        "guest",
        &identity.peer_id.0,
    );
    let cfg = GuestConfig::from_invite(
        ticket.clone(),
        password.filter(|p| !p.trim().is_empty()),
    )
    .with_relay_ws_url(relay_ws_url);
    let handle = match GuestNode::connect(identity.clone(), cfg, tun).await {
        Ok(h) => h,
        Err(err) => {
            shutdown_platform_nic(wintun_nic).await;
            reservation.release().await;
            return Err(err.to_string());
        }
    };

    #[cfg(windows)]
    if let Some(ref mut nic) = wintun_nic {
        if let Err(err) = nic.set_virtual_ip(handle.assigned_ip(), handle.subnet_mask()) {
            let _ = tokio::time::timeout(Duration::from_secs(3), handle.disconnect()).await;
            if let Some(n) = wintun_nic.take() {
                shutdown_platform_nic(Some(n)).await;
            }
            reservation.release().await;
            return Err(err.to_string());
        }
    }

    let room_name = if ticket.lobby_name.trim().is_empty() {
        ticket.lobby_id.clone()
    } else {
        ticket.lobby_name.clone()
    };

    if app_id > 0 {
        let sf = steam_folder.clone();
        let ctf = custom_target_folder.clone();
        let pid_str = identity.peer_id.0.clone();
        let nick = identity.display_name.clone();
        let _ = tokio::task::spawn_blocking(move || {
            sync_identity_to_goldberg(app_id, sf.as_deref(), ctf.as_deref(), &pid_str, &nick);
        })
        .await;
    }

    let mut guard = service.inner.lock().await;
    reservation.release_locked(&mut guard);

    if guard.relaunching {
        drop(guard);
        let _ = tokio::time::timeout(Duration::from_secs(3), handle.disconnect()).await;
        shutdown_platform_nic(wintun_nic).await;
        return Err("DeadStream is restarting as Administrator.".into());
    }

    if let Err(err) = check_single_joined_lobby_limit(&guard.sessions, &ticket.lobby_id) {
        drop(guard);
        let _ = tokio::time::timeout(Duration::from_secs(3), handle.disconnect()).await;
        shutdown_platform_nic(wintun_nic).await;
        return Err(err);
    }

    guard.upsert_recent(
        SavedLobbyEntry {
            lobby_id: ticket.lobby_id.clone(),
            app_id,
            game_title: game_title.clone(),
            name: room_name.clone(),
            role: "guest".into(),
            invite_ticket: Some(stored_invite),
            last_used_at: unix_now(),
            saved: false,
            max_players: None,
            whitelist_only: None,
            visibility: None,
            mode_tag: None,
            host_token: None,
            has_password: false,
            blocked_peers: Vec::new(),
            whitelist: Vec::new(),
        },
        true,
    );

    guard.sessions.push(ActiveSession::Guest(GuestRuntime {
        lobby_id: ticket.lobby_id,
        app_id,
        game_title,
        room_name,
        adapter_name,
        steam_folder,
        custom_target_folder,
        last_broadcasts: String::new(),
        handle,
        #[cfg(windows)]
        nic: wintun_nic,
        _fallback_nic: fallback_nic,
        nic_mode,
        nic_note,
    }));

    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_leave_room(
    lobby_id: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let sessions_to_stop = {
        let mut guard = service.inner.lock().await;
        let taken = match lobby_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => guard.take_session(id).into_iter().collect::<Vec<_>>(),
            None => guard.take_all(),
        };
        guard.cleanup_unused_goldberg_broadcasts(&taken);
        taken
    };
    LobbyInner::shutdown_many(sessions_to_stop).await;
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_set_password(
    lobby_id: Option<String>,
    password: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let has_pw = password.as_deref().is_some_and(|p| !p.trim().is_empty());
    let (info, ticket, backend_url, host_token, meta) = {
        let mut guard = service.inner.lock().await;
        let (target_id, info, ticket, backend_url, host_token, meta) = {
            let rt = guard.find_host(lobby_id.as_deref())?;
            rt.handle
                .set_password(password)
                .await
                .map_err(|e| e.to_string())?;
            let (info_res, ticket_res) = tokio::join!(
                rt.handle.lobby_info(),
                rt.handle.invite_ticket(),
            );
            (
                rt.lobby_id.clone(),
                info_res.ok(),
                ticket_res.ok(),
                rt.backend_url.clone(),
                rt.host_token.clone(),
                rt.directory_meta.clone(),
            )
        };
        if let Some(room) = guard.recent_rooms.iter_mut().find(|r| r.lobby_id == target_id) {
            room.has_password = has_pw;
            guard.save_config();
        }
        (info, ticket, backend_url, host_token, meta)
    };
    if let Some(info) = info {
        let mode_tag = meta
            .read()
            .map(|m| m.mode_tag.clone())
            .unwrap_or_else(|_| "LAN".into());
        let res = heartbeat_directory_lobby(
            &backend_url,
            &info,
            ticket.as_deref(),
            &mode_tag,
            &host_token,
        )
        .await;
        if let Ok(mut m) = meta.write() {
            m.last_error = res.err();
        }
    }
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_set_locked(
    lobby_id: Option<String>,
    locked: bool,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let (info, ticket, backend_url, host_token, meta) = {
        let guard = service.inner.lock().await;
        let rt = guard.find_host(lobby_id.as_deref())?;
        rt.handle.set_locked(locked).await.map_err(|e| e.to_string())?;
        let (info_res, ticket_res) = tokio::join!(
            rt.handle.lobby_info(),
            rt.handle.invite_ticket(),
        );
        (
            info_res.ok(),
            ticket_res.ok(),
            rt.backend_url.clone(),
            rt.host_token.clone(),
            rt.directory_meta.clone(),
        )
    };
    if let Some(info) = info {
        let mode_tag = meta
            .read()
            .map(|m| m.mode_tag.clone())
            .unwrap_or_else(|_| "LAN".into());
        let res = heartbeat_directory_lobby(
            &backend_url,
            &info,
            ticket.as_deref(),
            &mode_tag,
            &host_token,
        )
        .await;
        if let Ok(mut m) = meta.write() {
            m.last_error = res.err();
        }
    }
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_set_visibility(
    lobby_id: Option<String>,
    visibility: String,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let vis_is_public = !visibility.trim().eq_ignore_ascii_case("private");
    let vis = if vis_is_public {
        LobbyVisibility::Public
    } else {
        LobbyVisibility::Private
    };
    let (info, ticket, backend_url, host_token, meta) = {
        let mut guard = service.inner.lock().await;
        let (target_id, info, ticket, backend_url, host_token, meta) = {
            let rt = guard.find_host(lobby_id.as_deref())?;
            rt.handle.set_visibility(vis).await.map_err(|e| e.to_string())?;
            (
                rt.lobby_id.clone(),
                rt.handle.lobby_info().await.ok(),
                rt.handle.invite_ticket().await.ok(),
                rt.backend_url.clone(),
                rt.host_token.clone(),
                rt.directory_meta.clone(),
            )
        };
        if let Some(room) = guard.recent_rooms.iter_mut().find(|r| r.lobby_id == target_id) {
            room.visibility = Some(visibility_str(vis).into());
            guard.save_config();
        }
        (info, ticket, backend_url, host_token, meta)
    };
    if let Some(info) = info {
        let mode_tag = meta
            .read()
            .map(|m| m.mode_tag.clone())
            .unwrap_or_else(|_| "LAN".into());
        let mut res = heartbeat_directory_lobby(
            &backend_url,
            &info,
            ticket.as_deref(),
            &mode_tag,
            &host_token,
        )
        .await;
        if res.is_err() {
            if let Some(ticket_str) = ticket.as_deref() {
                res = publish_directory_lobby(
                    &backend_url,
                    &info,
                    ticket_str,
                    &mode_tag,
                    &host_token,
                )
                .await;
            }
        }
        if let Ok(mut m) = meta.write() {
            m.visibility = visibility_str(vis).into();
            m.listed = res.is_ok() && vis_is_public;
            m.last_error = res.err();
        }
    }
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_set_whitelist_only(
    lobby_id: Option<String>,
    enabled: bool,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let (info, ticket, backend_url, host_token, meta) = {
        let mut guard = service.inner.lock().await;
        let (target_id, info, ticket, backend_url, host_token, meta) = {
            let rt = guard.find_host(lobby_id.as_deref())?;
            rt.handle
                .set_whitelist_only(enabled)
                .await
                .map_err(|e| e.to_string())?;
            let (info_res, ticket_res) = tokio::join!(
                rt.handle.lobby_info(),
                rt.handle.invite_ticket(),
            );
            (
                rt.lobby_id.clone(),
                info_res.ok(),
                ticket_res.ok(),
                rt.backend_url.clone(),
                rt.host_token.clone(),
                rt.directory_meta.clone(),
            )
        };
        if let Some(room) = guard.recent_rooms.iter_mut().find(|r| r.lobby_id == target_id) {
            room.whitelist_only = Some(enabled);
            guard.save_config();
        }
        (info, ticket, backend_url, host_token, meta)
    };
    if let Some(info) = info {
        let mode_tag = meta
            .read()
            .map(|m| m.mode_tag.clone())
            .unwrap_or_else(|_| "LAN".into());
        let res = heartbeat_directory_lobby(
            &backend_url,
            &info,
            ticket.as_deref(),
            &mode_tag,
            &host_token,
        )
        .await;
        if let Ok(mut m) = meta.write() {
            m.last_error = res.err();
        }
    }
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_add_whitelist(
    lobby_id: Option<String>,
    peer_id: String,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let pid = parse_peer_id(&peer_id)?;
    let mut guard = service.inner.lock().await;
    let acl_sync = {
        let rt = guard.find_host(lobby_id.as_deref())?;
        rt.handle
            .add_whitelist(pid)
            .await
            .map_err(|e| e.to_string())?;
        let (wl_res, bl_res) = tokio::join!(rt.handle.whitelist(), rt.handle.blocklist());
        (
            rt.lobby_id.clone(),
            wl_res
                .unwrap_or_default()
                .into_iter()
                .map(|p| p.0)
                .collect::<Vec<_>>(),
            bl_res.unwrap_or_default(),
        )
    };
    guard.sync_host_acl_to_saved(&acl_sync.0, acl_sync.1, acl_sync.2);
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_remove_whitelist(
    lobby_id: Option<String>,
    peer_id: String,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let pid = parse_peer_id(&peer_id)?;
    let mut guard = service.inner.lock().await;
    let acl_sync = {
        let rt = guard.find_host(lobby_id.as_deref())?;
        rt.handle
            .remove_whitelist(pid)
            .await
            .map_err(|e| e.to_string())?;
        let (wl_res, bl_res) = tokio::join!(rt.handle.whitelist(), rt.handle.blocklist());
        (
            rt.lobby_id.clone(),
            wl_res
                .unwrap_or_default()
                .into_iter()
                .map(|p| p.0)
                .collect::<Vec<_>>(),
            bl_res.unwrap_or_default(),
        )
    };
    guard.sync_host_acl_to_saved(&acl_sync.0, acl_sync.1, acl_sync.2);
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_kick_peer(
    lobby_id: Option<String>,
    peer_id: String,
    reason: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let pid = parse_peer_id(&peer_id)?;
    let (info, ticket, backend_url, host_token, meta) = {
        let guard = service.inner.lock().await;
        let rt = guard.find_host(lobby_id.as_deref())?;
        rt.handle
            .kick_peer(pid, reason.unwrap_or_else(|| "Kicked by host".into()))
            .await
            .map_err(|e| e.to_string())?;
        let (info_res, ticket_res) = tokio::join!(
            rt.handle.lobby_info(),
            rt.handle.invite_ticket(),
        );
        (
            info_res.ok(),
            ticket_res.ok(),
            rt.backend_url.clone(),
            rt.host_token.clone(),
            rt.directory_meta.clone(),
        )
    };
    if let Some(info) = info {
        let mode_tag = meta
            .read()
            .map(|m| m.mode_tag.clone())
            .unwrap_or_else(|_| "LAN".into());
        let res = heartbeat_directory_lobby(
            &backend_url,
            &info,
            ticket.as_deref(),
            &mode_tag,
            &host_token,
        )
        .await;
        if let Ok(mut m) = meta.write() {
            m.last_error = res.err();
        }
    }
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_block_peer(
    lobby_id: Option<String>,
    peer_id: String,
    reason: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let pid = parse_peer_id(&peer_id)?;
    let (info, ticket, backend_url, host_token, meta) = {
        let mut guard = service.inner.lock().await;
        let (resolved_id, wl_list, bl_list, info, ticket, backend_url, host_token, meta) = {
            let rt = guard.find_host(lobby_id.as_deref())?;
            rt.handle
                .block_peer(pid, reason.unwrap_or_else(|| "Blocked by host".into()))
                .await
                .map_err(|e| e.to_string())?;
            let (info_res, ticket_res, wl_res, bl_res) = tokio::join!(
                rt.handle.lobby_info(),
                rt.handle.invite_ticket(),
                rt.handle.whitelist(),
                rt.handle.blocklist(),
            );
            (
                rt.lobby_id.clone(),
                wl_res
                    .unwrap_or_default()
                    .into_iter()
                    .map(|p| p.0)
                    .collect::<Vec<_>>(),
                bl_res.unwrap_or_default(),
                info_res.ok(),
                ticket_res.ok(),
                rt.backend_url.clone(),
                rt.host_token.clone(),
                rt.directory_meta.clone(),
            )
        };
        guard.sync_host_acl_to_saved(&resolved_id, wl_list, bl_list);
        (info, ticket, backend_url, host_token, meta)
    };
    if let Some(info) = info {
        let mode_tag = meta
            .read()
            .map(|m| m.mode_tag.clone())
            .unwrap_or_else(|_| "LAN".into());
        let res = heartbeat_directory_lobby(
            &backend_url,
            &info,
            ticket.as_deref(),
            &mode_tag,
            &host_token,
        )
        .await;
        if let Ok(mut m) = meta.write() {
            m.last_error = res.err();
        }
    }
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_unblock_peer(
    lobby_id: Option<String>,
    peer_id: String,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let pid = parse_peer_id(&peer_id)?;
    let mut guard = service.inner.lock().await;
    let acl_sync = {
        let rt = guard.find_host(lobby_id.as_deref())?;
        rt.handle
            .unblock_peer(pid)
            .await
            .map_err(|e| e.to_string())?;
        let (wl_res, bl_res) = tokio::join!(rt.handle.whitelist(), rt.handle.blocklist());
        (
            rt.lobby_id.clone(),
            wl_res
                .unwrap_or_default()
                .into_iter()
                .map(|p| p.0)
                .collect::<Vec<_>>(),
            bl_res.unwrap_or_default(),
        )
    };
    guard.sync_host_acl_to_saved(&acl_sync.0, acl_sync.1, acl_sync.2);
    Ok(guard.snapshot().await)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn lobbies_save_room(
    app_id: u32,
    game_title: String,
    lobby_id: Option<String>,
    name: String,
    max_players: u16,
    whitelist_only: bool,
    visibility: Option<String>,
    mode_tag: Option<String>,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let mut guard = service.inner.lock().await;
    let clean_title = if game_title.trim().is_empty() {
        format!("Game {app_id}")
    } else {
        game_title.trim().to_owned()
    };
    let clean_name = clean_lobby_display_name(&name, &clean_title);
    let provided_id = lobby_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    match find_duplicate_hosted_name(
        &guard.recent_rooms,
        &guard.sessions,
        app_id,
        &clean_name,
        provided_id.as_deref(),
    ) {
        Some(DuplicateNameReason::Active) => {
            return Err(format!(
                "An active lobby named \"{clean_name}\" already exists for this game."
            ));
        }
        Some(DuplicateNameReason::Saved) => {
            return Err(format!(
                "A lobby named \"{clean_name}\" is already saved for this game."
            ));
        }
        None => {}
    }

    let existing_by_id = provided_id
        .as_deref()
        .and_then(|id| guard.recent_rooms.iter().find(|r| r.lobby_id == id).cloned());

    let target_id = existing_by_id
        .as_ref()
        .map(|r| r.lobby_id.clone())
        .or(provided_id)
        .unwrap_or_else(generate_room_id);
    let preserved_last_used = existing_by_id.as_ref().map(|r| r.last_used_at).unwrap_or(0);
    let preserved_host_token = existing_by_id.as_ref().and_then(|r| r.host_token.clone());
    let preserved_has_password = existing_by_id.as_ref().is_some_and(|r| r.has_password);
    let invite_ticket = existing_by_id.and_then(|r| r.invite_ticket);

    guard.upsert_recent(
        SavedLobbyEntry {
            lobby_id: target_id,
            app_id,
            game_title: clean_title,
            name: clean_name,
            role: "host".into(),
            invite_ticket,
            last_used_at: preserved_last_used,
            saved: true,
            max_players: Some(max_players.clamp(2, 64)),
            whitelist_only: Some(whitelist_only),
            visibility: visibility.or_else(|| Some("public".into())),
            mode_tag: mode_tag.or_else(|| Some("LAN".into())),
            host_token: preserved_host_token,
            has_password: preserved_has_password,
            blocked_peers: Vec::new(),
            whitelist: Vec::new(),
        },
        false,
    );
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_set_room_saved(
    lobby_id: String,
    saved: bool,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let mut guard = service.inner.lock().await;
    if let Some(room) = guard
        .recent_rooms
        .iter_mut()
        .find(|r| r.lobby_id == lobby_id)
    {
        room.saved = saved;
        guard.save_config();
    } else if saved {
        let active_entry = guard.sessions.iter().find_map(|s| match s {
            ActiveSession::Host(rt) if rt.lobby_id == lobby_id => Some((
                rt.app_id,
                rt.game_title.clone(),
                rt.room_name.clone(),
                "host",
            )),
            ActiveSession::Guest(rt) if rt.lobby_id == lobby_id => Some((
                rt.app_id,
                rt.game_title.clone(),
                rt.room_name.clone(),
                "guest",
            )),
            _ => None,
        });
        if let Some((app_id, game_title, name, role)) = active_entry {
            guard.upsert_recent(
                SavedLobbyEntry {
                    lobby_id,
                    app_id,
                    game_title,
                    name,
                    role: role.into(),
                    invite_ticket: None,
                    last_used_at: 0,
                    saved: true,
                    max_players: None,
                    whitelist_only: None,
                    visibility: None,
                    mode_tag: None,
                    host_token: None,
                    has_password: false,
                    blocked_peers: Vec::new(),
                    whitelist: Vec::new(),
                },
                false,
            );
        }
    }
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_remove_room(
    lobby_id: String,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let removed = {
        let mut guard = service.inner.lock().await;
        let removed = guard.take_session(&lobby_id);
        if let Some(ref sess) = removed {
            guard.cleanup_unused_goldberg_broadcasts(std::slice::from_ref(sess));
        }
        guard.recent_rooms.retain(|r| r.lobby_id != lobby_id);
        guard.save_config();
        removed
    };
    if let Some(session) = removed {
        LobbyInner::shutdown_one(session).await;
    }
    let mut guard = service.inner.lock().await;
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_update_identity_name(
    name: String,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let mut guard = service.inner.lock().await;
    guard.identity.display_name = sanitize_display_name(name);
    guard.save_config();
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_update_settings(
    mut settings: LobbySettings,
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    settings.wintun_dll_path = settings
        .wintun_dll_path
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let clean_adapter = settings.adapter_name.trim();
    settings.adapter_name = if clean_adapter.is_empty() {
        "DeadStream".into()
    } else {
        clean_adapter.chars().take(32).collect()
    };
    settings.interface_metric = settings.interface_metric.clamp(1, 999);
    settings.default_max_players = settings.default_max_players.clamp(2, 64);

    let mut guard = service.inner.lock().await;
    guard.settings = settings;
    guard.cached_wintun_path = None;
    guard.cached_wintun_custom = None;
    guard.save_config();
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_download_wintun(
    service: State<'_, LobbyService>,
) -> Result<LobbiesSnapshot, String> {
    let dest_dir = app_data_dir();
    fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest_dll = dest_dir.join("wintun.dll");

    let arch_folder = if cfg!(target_arch = "aarch64") {
        "wintun/bin/arm64/wintun.dll"
    } else if cfg!(target_arch = "x86") {
        "wintun/bin/x86/wintun.dll"
    } else {
        "wintun/bin/amd64/wintun.dll"
    };

    let bytes = shared_http_client()
        .get("https://www.wintun.net/builds/wintun-0.14.1.zip")
        .send()
        .await
        .map_err(|e| format!("Failed to download Wintun: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Wintun download returned error: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("Failed reading Wintun archive: {e}"))?;

    let dll_bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let cursor = std::io::Cursor::new(bytes);
        let mut archive =
            zip::ZipArchive::new(cursor).map_err(|e| format!("Invalid Wintun zip: {e}"))?;
        let mut entry = archive
            .by_name(arch_folder)
            .map_err(|_| format!("Missing {arch_folder} inside archive"))?;
        let mut out = Vec::with_capacity(entry.size() as usize);
        entry
            .read_to_end(&mut out)
            .map_err(|e| format!("Failed extracting wintun.dll: {e}"))?;
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())??;

    fs::write(&dest_dll, dll_bytes).map_err(|e| format!("Failed saving wintun.dll: {e}"))?;

    let mut guard = service.inner.lock().await;
    let custom_str = dest_dll.to_string_lossy().to_string();
    guard.settings.wintun_dll_path = Some(custom_str.clone());
    guard.cached_wintun_custom = Some(custom_str);
    guard.cached_wintun_path = Some(dest_dll);
    guard.save_config();
    Ok(guard.snapshot().await)
}

#[tauri::command]
pub async fn lobbies_relaunch_as_admin(
    app: AppHandle,
    service: State<'_, LobbyService>,
) -> Result<(), String> {
    let drained = {
        let mut guard = service.inner.lock().await;
        guard.relaunching = true;
        let taken = guard.take_all();
        guard.cleanup_unused_goldberg_broadcasts(&taken);
        taken
    };
    LobbyInner::shutdown_many(drained).await;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        };
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let exe = match std::env::current_exe() {
            Ok(path) => path,
            Err(err) => {
                let mut guard = service.inner.lock().await;
                guard.relaunching = false;
                return Err(err.to_string());
            }
        };

        let exe_dir = exe.parent().map(|p| p.to_path_buf());
        let parent_pid = std::process::id();
        let params_str = format!("--relaunch-wait-pid {parent_pid}");

        let shell_ok = tokio::task::spawn_blocking(move || unsafe {
            let com_hr = CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            );
            let verb: Vec<u16> = "runas\0".encode_utf16().collect();
            let file: Vec<u16> = exe.as_os_str().encode_wide().chain(Some(0)).collect();
            let params: Vec<u16> = params_str.encode_utf16().chain(Some(0)).collect();
            let dir: Option<Vec<u16>> = exe_dir
                .as_ref()
                .map(|p| p.as_os_str().encode_wide().chain(Some(0)).collect());
            let dir_ptr = dir.as_ref().map_or(std::ptr::null(), |d| d.as_ptr());
            let res = ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                params.as_ptr(),
                dir_ptr,
                SW_SHOWNORMAL,
            );
            if com_hr >= 0 {
                CoUninitialize();
            }
            (res as isize) > 32
        })
        .await
        .map_err(|e| format!("Failed starting elevated process: {e}"))?;

        if !shell_ok {
            let mut guard = service.inner.lock().await;
            guard.relaunching = false;
            return Err("Elevation was cancelled or failed.".into());
        }
        let late_drained = {
            let mut guard = service.inner.lock().await;
            let taken = guard.take_all();
            guard.cleanup_unused_goldberg_broadcasts(&taken);
            taken
        };
        LobbyInner::shutdown_many(late_drained).await;
        crate::trigger_clean_exit_from_async(&app);
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(())
    }
}

#[cfg(windows)]
fn open_nic(
    adapter_name: &str,
    initial_ip: Ipv4Addr,
    custom_dll: Option<&Path>,
    settings: &LobbySettings,
) -> (
    TunIO,
    Option<WintunNic>,
    Option<AppNicHandle>,
    NicMode,
    Option<String>,
) {
    match locate_wintun_dll(custom_dll) {
        Ok(path) => {
            if !is_elevated() {
                let (tun, fallback) = loopback_nic(256);
                return (
                    tun,
                    None,
                    Some(fallback),
                    NicMode::Userspace,
                    Some("Run DeadStream as Administrator to attach the virtual LAN adapter.".into()),
                );
            }
            let cfg = WintunNicConfig {
                adapter_name: adapter_name.to_owned(),
                dll_path: Some(path),
                virtual_ip: initial_ip,
                metric: settings.interface_metric.clamp(1, 999),
                allow_subnet_firewall: settings.allow_firewall_rule,
                ..Default::default()
            };
            match WintunNic::start(cfg) {
                Ok((nic, tun)) => (tun, Some(nic), None, NicMode::Wintun, None),
                Err(err) => {
                    let (tun, fallback) = loopback_nic(256);
                    (
                        tun,
                        None,
                        Some(fallback),
                        NicMode::Userspace,
                        Some(format!("Virtual adapter unavailable: {err}")),
                    )
                }
            }
        }
        Err(_) => {
            let (tun, fallback) = loopback_nic(256);
            (
                tun,
                None,
                Some(fallback),
                NicMode::Userspace,
                Some("Install Wintun to route LAN multiplayer game traffic.".into()),
            )
        }
    }
}

#[cfg(not(windows))]
fn open_nic(
    _adapter_name: &str,
    _initial_ip: Ipv4Addr,
    _custom_dll: Option<&Path>,
    _settings: &LobbySettings,
) -> (
    TunIO,
    Option<PlatformWintunNic>,
    Option<AppNicHandle>,
    NicMode,
    Option<String>,
) {
    let _ = is_elevated();
    let (tun, fallback) = loopback_nic(256);
    (
        tun,
        None,
        Some(fallback),
        NicMode::Userspace,
        Some("Running in userspace tunnel mode.".into()),
    )
}

fn locate_wintun(explicit: Option<&Path>) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        locate_wintun_dll(explicit).ok()
    }
    #[cfg(not(windows))]
    {
        let _ = explicit;
        None
    }
}

fn app_data_dir() -> PathBuf {
    #[cfg(windows)]
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join("DeadStream");
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".config").join("DeadStream");
    }
    PathBuf::from("DeadStreamData")
}

#[cfg(windows)]
fn is_elevated() -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE},
        Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut returned = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut _ as *mut _,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        );
        CloseHandle(token);
        ok != 0 && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
fn is_elevated() -> bool {
    true
}

fn default_username() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "DeadStream Player".into())
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn uuid_short() -> String {
    let ephem = PeerIdentity::generate("id");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut h = Sha256::new();
    h.update(ephem.verifying_key_bytes());
    h.update(nanos.to_le_bytes());
    let digest = h.finalize();
    digest.iter().take(6).map(|b| format!("{b:02x}")).collect()
}

fn generate_room_id() -> String {
    const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for attempt in 0u64..16 {
        let ephem = PeerIdentity::generate("id");
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let mut h = Sha256::new();
        h.update(ephem.verifying_key_bytes());
        h.update(nanos.to_le_bytes());
        h.update(attempt.to_le_bytes());
        let digest = h.finalize();
        let mut code = String::with_capacity(6);
        for &b in digest.iter() {
            if code.len() == 6 {
                break;
            }
            if b < 252 {
                code.push(ALPHABET[(b % 36) as usize] as char);
            }
        }
        if code.len() == 6
            && code.bytes().any(|b| b.is_ascii_digit())
            && code.bytes().any(|b| b.is_ascii_uppercase())
        {
            return code;
        }
    }
    format!("A{}Z", &uuid_short()[..4].to_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_id_generates_six_char_alphanumeric_codes() {
        for _ in 0..32 {
            let id = generate_room_id();
            assert_eq!(id.len(), 6);
            assert!(id.chars().all(|c| c.is_ascii_digit() || c.is_ascii_uppercase()));
            assert!(id.chars().any(|c| c.is_ascii_digit()));
            assert!(id.chars().any(|c| c.is_ascii_uppercase()));
        }
    }

    #[test]
    fn extract_lan_categories_filters_singleplayer_only_and_detects_lan() {
        let sp = serde_json::json!({
            "categories": [
                { "id": 2, "description": "Single-player" },
                { "id": 22, "description": "Steam Achievements" }
            ]
        });
        assert_eq!(extract_lan_categories(&sp), (false, Vec::<String>::new()));

        let coop = serde_json::json!({
            "categories": [
                { "id": 2, "description": "Single-player" },
                { "id": 1, "description": "Multi-player" },
                { "id": 48, "description": "LAN Co-op" },
                { "id": 38, "description": "Online Co-op" }
            ]
        });
        let (ok, tags) = extract_lan_categories(&coop);
        assert!(ok);
        assert_eq!(tags[0], "LAN Co-op");
    }

    #[test]
    fn format_broadcast_lines_includes_subnet_broadcast_and_other_peers() {
        let out = format_broadcast_lines(
            Ipv4Addr::new(100, 88, 0, 1),
            &[
                Ipv4Addr::new(100, 88, 0, 1),
                Ipv4Addr::new(100, 88, 0, 2),
                Ipv4Addr::new(100, 88, 0, 3),
            ],
        );
        assert_eq!(out, "100.88.0.255\n100.88.0.2\n100.88.0.3");
    }

    #[test]
    fn duplicate_hosted_name_scoped_and_ignores_unsaved_history() {
        let saved_entry = SavedLobbyEntry {
            lobby_id: "ds-1".into(),
            app_id: 730,
            game_title: "Counter-Strike".into(),
            name: "Squad".into(),
            role: "host".into(),
            invite_ticket: None,
            last_used_at: 1,
            saved: true,
            max_players: Some(8),
            whitelist_only: Some(false),
            visibility: Some("public".into()),
            mode_tag: Some("Co-op".into()),
            host_token: None,
            has_password: false,
            blocked_peers: Vec::new(),
            whitelist: Vec::new(),
        };
        let unsaved_history = SavedLobbyEntry {
            lobby_id: "ds-2".into(),
            app_id: 730,
            game_title: "Counter-Strike".into(),
            name: "Past Room".into(),
            role: "host".into(),
            invite_ticket: None,
            last_used_at: 2,
            saved: false,
            max_players: Some(8),
            whitelist_only: Some(false),
            visibility: Some("public".into()),
            mode_tag: Some("Co-op".into()),
            host_token: None,
            has_password: false,
            blocked_peers: Vec::new(),
            whitelist: Vec::new(),
        };
        let guest_saved = SavedLobbyEntry {
            lobby_id: "ds-3".into(),
            app_id: 730,
            game_title: "Counter-Strike".into(),
            name: "Friends Only".into(),
            role: "guest".into(),
            invite_ticket: None,
            last_used_at: 3,
            saved: true,
            max_players: None,
            whitelist_only: None,
            visibility: None,
            mode_tag: None,
            host_token: None,
            has_password: false,
            blocked_peers: Vec::new(),
            whitelist: Vec::new(),
        };
        let rooms = vec![saved_entry, unsaved_history, guest_saved];

        assert_eq!(
            find_duplicate_hosted_name(&rooms, &[], 730, "  squad  ", None),
            Some(DuplicateNameReason::Saved)
        );
        assert_eq!(find_duplicate_hosted_name(&rooms, &[], 570, "squad", None), None);
        assert_eq!(
            find_duplicate_hosted_name(&rooms, &[], 730, "squad", Some("ds-1")),
            None
        );
        // Unsaved stopped history must NOT block hosting that name again
        assert_eq!(find_duplicate_hosted_name(&rooms, &[], 730, "Past Room", None), None);
        // Guest entry does NOT block hosting your own lobby with that name
        assert_eq!(find_duplicate_hosted_name(&rooms, &[], 730, "Friends Only", None), None);
    }

    #[test]
    fn uuid_short_generates_distinct_twelve_char_ids() {
        let mut seen = HashSet::new();
        for _ in 0..50 {
            let id = uuid_short();
            assert_eq!(id.len(), 12);
            assert!(seen.insert(id));
        }
    }

    #[tokio::test]
    async fn single_joined_lobby_limit_blocks_second_guest_connection() {
        let host_a = PeerIdentity::generate("HostA");
        let guest = PeerIdentity::generate("SingleGuest");
        let (htun, _hnic) = loopback_nic(32);
        let (gtun, _gnic) = loopback_nic(32);

        let hub_a = HostHub::start(
            host_a,
            HostConfig {
                lobby_id: "ds-single-1".into(),
                name: "Room One".into(),
                game: None,
                tags: vec![],
                visibility: LobbyVisibility::Private,
                password: None,
                max_players: 4,
                bind_addr: "127.0.0.1:0".parse().unwrap(),
                subnet_prefix: [100, 91],
                enable_stun: false,
                enable_upnp: false,
                relay_ws_url: None,
            },
            htun,
        )
        .await
        .unwrap();

        let ticket = InviteTicket::decode(&hub_a.invite_ticket().await.unwrap()).unwrap();
        let guest_handle = GuestNode::connect(guest, GuestConfig::from_invite(ticket, None), gtun)
            .await
            .unwrap();

        let sessions = vec![ActiveSession::Guest(GuestRuntime {
            lobby_id: "ds-single-1".into(),
            app_id: 2780980,
            game_title: "LOCKDOWN Protocol".into(),
            room_name: "Room One".into(),
            adapter_name: "DeadStream".into(),
            steam_folder: None,
            custom_target_folder: None,
            last_broadcasts: String::new(),
            handle: guest_handle,
            #[cfg(windows)]
            nic: None,
            _fallback_nic: None,
            nic_mode: NicMode::Userspace,
            nic_note: None,
        })];

        let same_err = check_single_joined_lobby_limit(&sessions, "ds-single-1").unwrap_err();
        assert!(same_err.contains("Already connected"));

        let other_err = check_single_joined_lobby_limit(&sessions, "ds-single-2").unwrap_err();
        assert!(other_err.contains("only join one lobby at a time"));
        assert!(other_err.contains("Room One"));

        LobbyInner::shutdown_many(sessions).await;
        hub_a.shutdown().await;
    }

    #[tokio::test]
    async fn two_different_hosts_can_run_same_named_lobbies_concurrently() {
        let host_a = PeerIdentity::generate("Alice");
        let host_b = PeerIdentity::generate("Bob");
        let guest = PeerIdentity::generate("Charlie");

        let (tun_a, _na) = loopback_nic(32);
        let (tun_b, _nb) = loopback_nic(32);
        let (tun_ga, _nga) = loopback_nic(32);
        let (tun_gb, _ngb) = loopback_nic(32);

        let hub_a = HostHub::start(
            host_a,
            HostConfig {
                lobby_id: "ds-alice-001".into(),
                name: "Chill Co-op".into(),
                game: Some(GameDescriptor {
                    app_id: Some(2780980),
                    title: "LOCKDOWN Protocol".into(),
                    version_tag: String::new(),
                    mode_tag: "Co-op".into(),
                }),
                tags: vec!["Co-op".into()],
                visibility: LobbyVisibility::Public,
                password: None,
                max_players: 8,
                bind_addr: "127.0.0.1:0".parse().unwrap(),
                subnet_prefix: [100, 88],
                enable_stun: false,
                enable_upnp: false,
                relay_ws_url: None,
            },
            tun_a,
        )
        .await
        .unwrap();

        let hub_b = HostHub::start(
            host_b,
            HostConfig {
                lobby_id: "ds-bob-002".into(),
                name: "Chill Co-op".into(),
                game: Some(GameDescriptor {
                    app_id: Some(2780980),
                    title: "LOCKDOWN Protocol".into(),
                    version_tag: String::new(),
                    mode_tag: "Co-op".into(),
                }),
                tags: vec!["Co-op".into()],
                visibility: LobbyVisibility::Public,
                password: None,
                max_players: 8,
                bind_addr: "127.0.0.1:0".parse().unwrap(),
                subnet_prefix: [100, 89],
                enable_stun: false,
                enable_upnp: false,
                relay_ws_url: None,
            },
            tun_b,
        )
        .await
        .unwrap();

        let ticket_a = InviteTicket::decode(&hub_a.invite_ticket().await.unwrap()).unwrap();
        let ticket_b = InviteTicket::decode(&hub_b.invite_ticket().await.unwrap()).unwrap();
        assert_eq!(ticket_a.lobby_name, "Chill Co-op");
        assert_eq!(ticket_b.lobby_name, "Chill Co-op");
        assert_ne!(ticket_a.lobby_id, ticket_b.lobby_id);
        assert_ne!(ticket_a.host_peer_id, ticket_b.host_peer_id);

        let guest_a = GuestNode::connect(
            guest.clone(),
            GuestConfig::from_invite(ticket_a, None),
            tun_ga,
        )
        .await
        .unwrap();
        let guest_b = GuestNode::connect(
            guest,
            GuestConfig::from_invite(ticket_b, None),
            tun_gb,
        )
        .await
        .unwrap();

        assert_eq!(guest_a.assigned_ip(), Ipv4Addr::new(100, 88, 0, 2));
        assert_eq!(guest_b.assigned_ip(), Ipv4Addr::new(100, 89, 0, 2));

        guest_a.disconnect().await;
        guest_b.disconnect().await;
        hub_a.shutdown().await;
        hub_b.shutdown().await;
    }

    #[test]
    fn public_lobby_item_deserializes_from_directory_json() {
        let json = serde_json::json!({
            "lobbyId": "ds-abc123",
            "appId": 480,
            "gameTitle": "Spacewar",
            "name": "Casual Co-op",
            "hostName": "Alice",
            "hostPeerId": "pb_00112233445566778899aabb",
            "visibility": "public",
            "hasPassword": false,
            "locked": false,
            "whitelistOnly": false,
            "maxPlayers": 8,
            "playerCount": 2,
            "modeTag": "Co-op",
            "inviteTicket": "pb1:dummy",
            "createdAt": 1000,
            "updatedAt": 1010
        });
        let item: PublicLobbyItem = serde_json::from_value(json).unwrap();
        assert_eq!(item.lobby_id, "ds-abc123");
        assert_eq!(item.app_id, 480);
        assert_eq!(item.mode_tag, "Co-op");
        assert!(!item.has_password);
    }

    #[tokio::test]
    async fn deadstream_p2p_host_and_guest_lobby_roundtrip() {
        let host_id = PeerIdentity::generate("DSHost");
        let guest_id = PeerIdentity::generate("DSGuest");
        let (htun, _hnic) = loopback_nic(32);
        let (gtun, _gnic) = loopback_nic(32);

        let host = HostHub::start(
            host_id,
            HostConfig {
                lobby_id: "ds-test".into(),
                name: "DS Room".into(),
                game: Some(GameDescriptor {
                    app_id: Some(730),
                    title: "Co-op Test".into(),
                    version_tag: String::new(),
                    mode_tag: "LAN".into(),
                }),
                tags: vec!["LAN".into()],
                visibility: LobbyVisibility::Private,
                password: None,
                max_players: 4,
                bind_addr: "127.0.0.1:0".parse().unwrap(),
                subnet_prefix: [100, 88],
                enable_stun: false,
                enable_upnp: false,
                relay_ws_url: None,
            },
            htun,
        )
        .await
        .unwrap();

        let ticket = InviteTicket::decode(&host.invite_ticket().await.unwrap()).unwrap();
        assert_eq!(ticket.game.as_ref().and_then(|g| g.app_id), Some(730));

        let guest = GuestNode::connect(guest_id, GuestConfig::from_invite(ticket, None), gtun)
            .await
            .unwrap();
        assert_eq!(guest.assigned_ip(), Ipv4Addr::new(100, 88, 0, 2));

        guest.disconnect().await;
        host.shutdown().await;
    }
}
