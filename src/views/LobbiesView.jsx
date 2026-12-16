import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  MoreHorizontal,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { OverlayScrollbar, useOverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { SteamArtworkImage, useSteamArtwork } from '../lib/gameMedia';
import { typeClass } from '../components/ui/Button';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../fluidHover.jsx';

const MAX_PLAYER_PRESETS = [2, 4, 8, 12, 16];
const MODE_TAG_PRESETS = ['Co-op', 'PvP', 'Campaign', 'Casual'];

const INPUT_CLASS =
  'h-8 w-full min-w-0 rounded-md border border-white/10 bg-[#1c1d1e] px-3 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 placeholder:text-gray-500';

const BTN_PRIMARY =
  'inline-flex h-8 items-center justify-center rounded-md bg-white px-3.5 text-xs font-medium text-black transition-colors hover:bg-gray-200 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 whitespace-nowrap';

const BTN_SECONDARY =
  'inline-flex h-8 items-center justify-center rounded-md bg-white/10 px-3 text-xs font-medium text-white transition-colors hover:bg-white/20 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 whitespace-nowrap';

const BTN_DANGER =
  'inline-flex h-8 items-center justify-center rounded-md border border-red-200/30 bg-red-500/35 px-3 text-xs font-medium text-white transition-colors hover:border-red-200/45 hover:bg-red-500/50 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 whitespace-nowrap';

const formatBytes = (bytes) => {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

const formatShortPeerTag = (peerId) => {
  if (!peerId) return '';
  const clean = String(peerId).replace(/^pb_/, '');
  return `#${clean.slice(0, 6)}`;
};

const FilledBookmarkMinusIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M7 3h10a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2zm1.5 6.2a1 1 0 1 0 0 2h7a1 1 0 1 0 0-2h-7z"
      fill="currentColor"
    />
  </svg>
);

const MenuItemRow = ({ item, index, registerItem, onSelect }) => {
  const rowRef = useRef(null);
  useRegisterFluidHoverItem(registerItem, index, rowRef);

  return (
    <button
      ref={rowRef}
      type="button"
      disabled={item.disabled}
      onClick={() => onSelect?.(item)}
      className={`relative z-10 flex min-h-9 w-full cursor-pointer items-center justify-between px-4 py-2 text-left text-[13px] leading-5 transition-colors disabled:opacity-45 ${
        item.danger ? 'text-[#ff777c] hover:text-[#ff9296]' : 'text-gray-200 hover:text-white'
      }`}
    >
      <span>{item.label}</span>
    </button>
  );
};

const FluidMenu = ({ open, items, onSelect, align = 'right' }) => {
  const listRef = useRef(null);
  const hover = useFluidHover(listRef, { axis: 'y' });

  return (
    <div
      data-open={open}
      aria-hidden={!open}
      className={`library-menu-panel frosted-menu-surface absolute top-full z-50 mt-1.5 min-w-[12.5rem] rounded-md border border-white/[0.08] bg-[#2c2d2f] py-1 shadow-2xl shadow-black/50 ${
        align === 'right' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'
      }`}
    >
      <div ref={listRef} {...hover.handlers} className="relative py-0.5">
        <FluidHoverHighlight hover={hover} insetX={8} insetY={2} className="rounded-lg bg-white/[0.09]" />
        {items.map((item, idx) => (
          <MenuItemRow
            key={item.id}
            item={item}
            index={idx}
            registerItem={hover.registerItem}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
};

const FrostedDialog = ({ open, onClose, title, subtitle, children }) => {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      role="presentation"
    >
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/75 backdrop-blur-md" />
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="frosted-menu-surface relative z-10 w-full max-w-lg overflow-hidden rounded-xl border border-white/10 bg-[#2F3030] p-7 shadow-2xl"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight text-white">{title}</h2>
            {subtitle && <p className="mt-1.5 text-sm leading-relaxed text-gray-300">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
};

const LibraryLobbyCard = ({
  appId,
  gameTitle,
  title,
  subtitle,
  actionLabel,
  actionTone = 'glass',
  isLive = false,
  disabled = false,
  busy = false,
  artworkById,
  backendApiUrl,
  menuOpen = false,
  onToggleMenu,
  menuItems = [],
  onSelectMenu,
  onCardClick,
  onAction,
}) => {
  const ctaStyles =
    actionTone === 'live'
      ? 'border-green-300/45 bg-green-600/65 hover:border-green-200/65 hover:bg-green-500/75 text-white'
      : actionTone === 'danger'
        ? 'border-red-200/30 bg-red-500/35 hover:border-red-200/45 hover:bg-red-500/50 text-white'
        : 'border-white/20 bg-white/[0.12] hover:border-white/30 hover:bg-white/[0.18] text-white';

  return (
    <article
      onClick={onCardClick}
      className={`group relative min-w-0 rounded-sm bg-[#1b1b1b] shadow-xl hover:z-20 focus-within:z-40 ${
        onCardClick ? 'cursor-pointer' : ''
      }`}
    >
      <div className="relative aspect-video bg-[#111]">
        <div className="absolute inset-0 z-0 overflow-hidden rounded-sm">
          <SteamArtworkImage
            game={{ appId, title: gameTitle }}
            mode="header"
            artworkById={artworkById}
            apiBaseUrl={backendApiUrl}
            alt={gameTitle}
            className="relative z-0 block h-full w-full object-cover object-center"
          />
          <div aria-hidden="true" className="frosted-fade recent-frosted-fade" />
          <div className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-4 p-4">
            <div className="min-w-0">
              <h3
                className={`${typeClass('body')} truncate font-semibold ${
                  isLive ? 'text-[#98E650]' : 'text-white'
                }`}
                title={title}
              >
                {title}
              </h3>
              <p className={`${typeClass('micro')} mt-1 truncate text-gray-200`}>{subtitle}</p>
            </div>
            <button
              type="button"
              disabled={disabled || busy}
              onClick={(e) => {
                e.stopPropagation();
                onAction?.();
              }}
              className={`inline-flex h-8 min-w-[6rem] flex-shrink-0 items-center justify-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold tracking-wide shadow-lg backdrop-blur-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-not-allowed disabled:opacity-55 ${ctaStyles}`}
            >
              {busy ? <LoaderCircle size={13} className="animate-spin" /> : null}
              <span>{actionLabel}</span>
            </button>
          </div>
        </div>

        {menuItems.length > 0 && (
          <div
            className="absolute left-2 top-2 z-40"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-expanded={menuOpen}
              aria-label={`Options for ${title}`}
              onClick={onToggleMenu}
              className={`flex h-8 w-8 cursor-pointer items-center justify-center text-gray-100 drop-shadow-md transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
                menuOpen
                  ? 'md:opacity-100'
                  : 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'
              }`}
            >
              <MoreHorizontal size={20} />
            </button>
            <FluidMenu
              open={menuOpen}
              align="left"
              items={menuItems}
              onSelect={onSelectMenu}
            />
          </div>
        )}
      </div>
    </article>
  );
};

export function LobbiesView({
  isActive = false,
  installedGameIds,
  libraryCatalogGames = [],
  directGamesMap = new Map(),
  customSteamFolder = null,
  steamSnapshot = null,
  runningGameIds,
  gameActionIds,
  onToggleRunning,
  backendApiUrl,
}) {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);

  const [lobbyState, setLobbyState] = useState(null);
  const [eligibleGames, setEligibleGames] = useState([]);
  const [publicLobbies, setPublicLobbies] = useState([]);
  const [loadingPublic, setLoadingPublic] = useState(false);
  const [publicError, setPublicError] = useState('');

  const [scanningGames, setScanningGames] = useState(false);
  const [selectedLobbyId, setSelectedLobbyId] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [busyKey, setBusyKey] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [toasts, setToasts] = useState([]);
  const toastTimersRef = useRef(new Map());

  const [joinModalOpen, setJoinModalOpen] = useState(false);
  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [hostModalAppId, setHostModalAppId] = useState(0);
  const [gbModalGame, setGbModalGame] = useState(null);
  const [passwordPromptLobby, setPasswordPromptLobby] = useState(null);
  const [promptPassword, setPromptPassword] = useState('');
  const [heroMenuOpen, setHeroMenuOpen] = useState(false);
  const [openCardMenuKey, setOpenCardMenuKey] = useState(null);
  const [openPeerMenuId, setOpenPeerMenuId] = useState(null);

  const [hostRoomName, setHostRoomName] = useState('');
  const [hostVisibility, setHostVisibility] = useState('public');
  const [hostModeTag, setHostModeTag] = useState('Co-op');
  const [hostPassword, setHostPassword] = useState('');
  const [hostMaxPlayers, setHostMaxPlayers] = useState(8);
  const [hostWhitelistOnly, setHostWhitelistOnly] = useState(false);

  const [joinInvite, setJoinInvite] = useState('');
  const [joinPassword, setJoinPassword] = useState('');

  const [gbNickDraft, setGbNickDraft] = useState('DeadStream Player');
  const [gbPortDraft, setGbPortDraft] = useState('4788');

  const [whitelistInput, setWhitelistInput] = useState('');
  const [newPasswordDraft, setNewPasswordDraft] = useState('');
  const [peerFilter, setPeerFilter] = useState('');

  const steamFolder = customSteamFolder || steamSnapshot?.steamRoot || null;

  const installedIdsList = useMemo(() => {
    const out = [];
    const seen = new Set();
    const pushId = (raw) => {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    };
    if (installedGameIds) {
      for (const id of installedGameIds) pushId(id);
    }
    if (directGamesMap && typeof directGamesMap.forEach === 'function') {
      directGamesMap.forEach((entry, key) => {
        if (entry?.status === 'installed') pushId(entry.appId ?? key);
      });
    }
    return out;
  }, [installedGameIds, directGamesMap]);

  const scanCandidates = useMemo(() => {
    const metaById = new Map();
    for (const g of steamSnapshot?.games || []) {
      const appId = Number(g?.appId);
      if (Number.isFinite(appId) && appId > 0) {
        metaById.set(appId, { name: g?.title || g?.name || null, customTargetFolder: null });
      }
    }
    for (const g of libraryCatalogGames || []) {
      const appId = Number(g?.appId);
      if (!Number.isFinite(appId) || appId <= 0) continue;
      const prev = metaById.get(appId) || {};
      metaById.set(appId, {
        name: g?.title || g?.name || prev.name || null,
        customTargetFolder: prev.customTargetFolder || null,
      });
    }
    if (directGamesMap && typeof directGamesMap.forEach === 'function') {
      directGamesMap.forEach((dg, key) => {
        const appId = Number(dg?.appId ?? key);
        if (!Number.isFinite(appId) || appId <= 0) return;
        const prev = metaById.get(appId) || {};
        metaById.set(appId, {
          name: dg?.title || prev.name || null,
          customTargetFolder:
            dg?.customTargetFolder || dg?.targetFolder || dg?.installPath || prev.customTargetFolder || null,
        });
      });
    }
    return installedIdsList.map((appId) => {
      const meta = metaById.get(appId) || {};
      return {
        appId,
        name: meta.name || null,
        customTargetFolder: meta.customTargetFolder || null,
      };
    });
  }, [installedIdsList, libraryCatalogGames, directGamesMap, steamSnapshot]);

  const lastSnapErrRef = useRef('');
  const hasModalErrorScopeRef = useRef(false);
  const scanCandidatesRef = useRef([]);
  const installedIdsListRef = useRef([]);

  const dismissToast = useCallback((id) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((curr) => curr.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (message, tone = 'success') => {
      const text = typeof message === 'string' ? message.trim() : String(message || '').trim();
      if (!text) return;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((curr) => [...curr.slice(-3), { id, message: text, tone }]);
      const duration = tone === 'error' ? 4200 : 2800;
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((curr) => curr.filter((t) => t.id !== id));
      }, duration);
      toastTimersRef.current.set(id, timer);
    },
    [],
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const installedIdsKey = installedIdsList.join(',');
  installedIdsListRef.current = installedIdsList;
  scanCandidatesRef.current = scanCandidates;

  const loadSnapshot = useCallback(async () => {
    try {
      const snap = await invoke('lobbies_get_state');
      lastSnapErrRef.current = '';
      setLobbyState(snap);
    } catch (e) {
      const msg = String(e);
      if (lastSnapErrRef.current !== msg) {
        lastSnapErrRef.current = msg;
        pushToast(msg, 'error');
      }
    }
  }, [pushToast]);

  const fetchPublicLobbies = useCallback(
    async (showSpinner = false) => {
      const ids = installedIdsListRef.current;
      if (ids.length === 0) {
        setPublicLobbies([]);
        return;
      }
      if (showSpinner) setLoadingPublic(true);
      try {
        const list = await invoke('lobbies_list_public_lobbies', {
          appIds: ids,
          appId: null,
          query: null,
          backendUrl: backendApiUrl || null,
        });
        setPublicLobbies(Array.isArray(list) ? list : []);
        setPublicError('');
      } catch (e) {
        setPublicError(typeof e === 'string' ? e : String(e));
      } finally {
        if (showSpinner) setLoadingPublic(false);
      }
    },
    [installedIdsKey, backendApiUrl],
  );

  const runScan = useCallback(
    async (forceRefresh = false) => {
      const cands = scanCandidatesRef.current;
      if (cands.length === 0) {
        setEligibleGames([]);
        return;
      }
      setScanningGames(true);
      try {
        const res = await invoke('lobbies_scan_eligible_games', {
          candidates: cands,
          steamFolder,
          forceRefresh,
        });
        setEligibleGames(Array.isArray(res) ? res : []);
      } catch (e) {
        pushToast(String(e), 'error');
      } finally {
        setScanningGames(false);
      }
    },
    [installedIdsKey, steamFolder, pushToast],
  );

  useEffect(() => {
    if (!isActive) return;
    void loadSnapshot();
    const timer = window.setInterval(() => {
      void loadSnapshot();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isActive, loadSnapshot]);

  useEffect(() => {
    if (!isActive) return;
    void runScan(false);
    void fetchPublicLobbies(true);
    const pubTimer = window.setInterval(() => {
      void fetchPublicLobbies(false);
    }, 6000);
    return () => window.clearInterval(pubTimer);
  }, [isActive, runScan, fetchPublicLobbies]);

  useEffect(() => {
    if (!heroMenuOpen && !openPeerMenuId && !openCardMenuKey) return undefined;
    const close = () => {
      setHeroMenuOpen(false);
      setOpenPeerMenuId(null);
      setOpenCardMenuKey(null);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [heroMenuOpen, openPeerMenuId, openCardMenuKey]);

  const artworkInput = useMemo(() => {
    const byId = new Map();
    for (const g of eligibleGames) {
      byId.set(g.appId, { id: String(g.appId), appId: g.appId, title: g.name });
    }
    for (const r of publicLobbies) {
      if (!byId.has(r.appId)) {
        byId.set(r.appId, { id: String(r.appId), appId: r.appId, title: r.gameTitle });
      }
    }
    for (const n of lobbyState?.networks || []) {
      if (!byId.has(n.appId)) {
        byId.set(n.appId, { id: String(n.appId), appId: n.appId, title: n.gameTitle });
      }
    }
    for (const r of lobbyState?.recentRooms || []) {
      if (!byId.has(r.appId)) {
        byId.set(r.appId, { id: String(r.appId), appId: r.appId, title: r.gameTitle });
      }
    }
    return Array.from(byId.values());
  }, [eligibleGames, publicLobbies, lobbyState?.networks, lobbyState?.recentRooms]);
  const artworkById = useSteamArtwork(artworkInput);

  const activeNetworks = lobbyState?.networks || [];
  const activeGuestSession = useMemo(
    () => activeNetworks.find((n) => n.mode === 'guest') || null,
    [activeNetworks],
  );
  const activeLobbyIds = useMemo(
    () => new Set(activeNetworks.map((n) => n.lobbyId)),
    [activeNetworks],
  );
  const activeByLobbyId = useMemo(() => {
    const map = new Map();
    for (const net of activeNetworks) map.set(net.lobbyId, net);
    return map;
  }, [activeNetworks]);
  const publicByLobbyId = useMemo(() => {
    const map = new Map();
    for (const r of publicLobbies) map.set(r.lobbyId, r);
    return map;
  }, [publicLobbies]);
  const liveSessionsByAppId = useMemo(() => {
    const map = new Map();
    for (const net of activeNetworks) {
      const id = Number(net.appId);
      const list = map.get(id) || [];
      list.push(net);
      map.set(id, list);
    }
    return map;
  }, [activeNetworks]);

  const gamesById = useMemo(() => {
    const map = new Map();
    for (const g of eligibleGames) map.set(Number(g.appId), g);
    return map;
  }, [eligibleGames]);

  const { savedOverviewRooms, recentOverviewItems } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const all = lobbyState?.recentRooms || [];
    const saved = [];
    const historyByLobbyId = new Map();
    for (const room of all) {
      historyByLobbyId.set(room.lobbyId, room);
      const hit =
        !q ||
        room.name.toLowerCase().includes(q) ||
        room.gameTitle.toLowerCase().includes(q) ||
        room.lobbyId.toLowerCase().includes(q);
      if (hit && room.saved) {
        saved.push(room);
      }
    }

    const items = [];
    const seenIds = new Set();

    // 1. Live active sessions pinned first at the front of Recent Lobbies
    for (const net of activeNetworks) {
      const hist = historyByLobbyId.get(net.lobbyId);
      const hit =
        !q ||
        net.roomName.toLowerCase().includes(q) ||
        net.gameTitle.toLowerCase().includes(q) ||
        net.lobbyId.toLowerCase().includes(q);
      seenIds.add(net.lobbyId);
      if (!hit) continue;
      items.push({
        lobbyId: net.lobbyId,
        appId: net.appId,
        gameTitle: net.gameTitle,
        name: net.roomName,
        role: net.mode,
        inviteTicket: net.inviteTicket || hist?.inviteTicket || null,
        saved: Boolean(hist?.saved),
        maxPlayers: net.lobbyInfo.maxPlayers,
        whitelistOnly: net.lobbyInfo.whitelistOnly,
        visibility: net.visibility,
        modeTag: net.modeTag,
        live: net,
      });
    }

    // 2. Non-active recent rooms follow (staying visible even when also bookmarked in Saved Lobbies)
    for (const room of all) {
      if (seenIds.has(room.lobbyId)) continue;
      if (room.saved && (!room.lastUsedAt || room.lastUsedAt === 0)) continue;
      const hit =
        !q ||
        room.name.toLowerCase().includes(q) ||
        room.gameTitle.toLowerCase().includes(q) ||
        room.lobbyId.toLowerCase().includes(q);
      if (!hit) continue;
      seenIds.add(room.lobbyId);
      items.push({
        ...room,
        live: null,
      });
    }

    return { savedOverviewRooms: saved, recentOverviewItems: items };
  }, [activeNetworks, lobbyState?.recentRooms, searchQuery]);

  const groupedPublicGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const groupsMap = new Map();
    for (const room of publicLobbies) {
      const appId = Number(room.appId);
      const hit =
        !q ||
        room.name.toLowerCase().includes(q) ||
        room.gameTitle.toLowerCase().includes(q) ||
        room.hostName.toLowerCase().includes(q) ||
        (room.modeTag || '').toLowerCase().includes(q) ||
        room.lobbyId.toLowerCase().includes(q);
      if (!hit) continue;
      if (!groupsMap.has(appId)) {
        const game = gamesById.get(appId);
        groupsMap.set(appId, {
          appId,
          gameTitle: game?.name || room.gameTitle,
          game,
          rooms: [],
          totalPlayers: 0,
        });
      }
      const g = groupsMap.get(appId);
      g.rooms.push(room);
      g.totalPlayers += Number(room.playerCount || 0);
    }
    return Array.from(groupsMap.values()).sort(
      (a, b) => b.totalPlayers - a.totalPlayers || b.rooms.length - a.rooms.length,
    );
  }, [publicLobbies, searchQuery, gamesById]);

  const idleGames = useMemo(() => {
    const activePublicAppIds = new Set(publicLobbies.map((r) => Number(r.appId)));
    const q = searchQuery.trim().toLowerCase();
    return eligibleGames.filter((g) => {
      if (activePublicAppIds.has(g.appId)) return false;
      if (!q) return true;
      return g.name.toLowerCase().includes(q) || String(g.appId).includes(q);
    });
  }, [eligibleGames, publicLobbies, searchQuery]);

  const activeGameNetwork = useMemo(
    () => (selectedLobbyId ? activeByLobbyId.get(selectedLobbyId) || null : null),
    [selectedLobbyId, activeByLobbyId],
  );

  const activeManageGame = useMemo(() => {
    if (!activeGameNetwork) return null;
    return (
      gamesById.get(Number(activeGameNetwork.appId)) || {
        appId: activeGameNetwork.appId,
        name: activeGameNetwork.gameTitle,
        customTargetFolder: null,
        goldbergApplied: false,
        goldbergNickname: lobbyState?.identity?.displayName || 'DeadStream Player',
        listenPort: 4788,
      }
    );
  }, [activeGameNetwork, gamesById, lobbyState?.identity?.displayName]);

  const sameGameSessions = useMemo(
    () =>
      activeGameNetwork
        ? liveSessionsByAppId.get(Number(activeGameNetwork.appId)) || [activeGameNetwork]
        : [],
    [activeGameNetwork, liveSessionsByAppId],
  );

  useEffect(() => {
    if (selectedLobbyId && lobbyState && !activeByLobbyId.has(selectedLobbyId)) {
      setSelectedLobbyId(null);
    }
  }, [selectedLobbyId, lobbyState, activeByLobbyId]);

  useEffect(() => {
    setHeroMenuOpen(false);
    setOpenPeerMenuId(null);
    setOpenCardMenuKey(null);
    setPeerFilter('');
  }, [selectedLobbyId]);

  const openGoldbergModalFor = (game) => {
    if (!game) return;
    setErrorMsg('');
    setGbNickDraft(game.goldbergNickname || lobbyState?.identity?.displayName || 'DeadStream Player');
    setGbPortDraft(String(game.listenPort || 4788));
    setGbModalGame(game);
  };

  const copyText = (key, value) => {
    if (!value) return;
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? '' : curr));
    }, 1400);
  };

  const runAction = async (key, fn, okMessage = '') => {
    setBusyKey(key);
    setErrorMsg('');
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'networks' in res) {
        setLobbyState(res);
      }
      if (okMessage) {
        pushToast(okMessage, 'success');
      }
      return res;
    } catch (e) {
      const msg = typeof e === 'string' ? e : String(e);
      if (hasModalErrorScopeRef.current) {
        setErrorMsg(msg);
      } else {
        pushToast(msg, 'error');
      }
      return null;
    } finally {
      setBusyKey('');
    }
  };

  const handleApplyGoldberg = async (targetGame = activeManageGame) => {
    if (!targetGame) return;
    const ok = await runAction(
      'apply-goldberg',
      () =>
        invoke('lobbies_apply_goldberg', {
          appId: targetGame.appId,
          steamFolder,
          customTargetFolder: targetGame.customTargetFolder || null,
          nickname: lobbyState?.identity?.displayName || null,
        }),
      'Goldberg emulator applied.',
    );
    if (ok) await runScan(false);
  };

  const handleSaveGoldbergPrefs = async (e) => {
    e.preventDefault();
    if (!gbModalGame) return;
    const port = Math.max(1024, Math.min(65535, Number(gbPortDraft) || 4788));
    const ok = await runAction(
      'save-gb-prefs',
      () =>
        invoke('lobbies_update_goldberg_prefs', {
          appId: gbModalGame.appId,
          steamFolder,
          customTargetFolder: gbModalGame.customTargetFolder || null,
          nickname: gbNickDraft.trim() || 'DeadStream Player',
          listenPort: port,
        }),
      'Goldberg LAN configuration saved.',
    );
    if (ok) {
      setGbModalGame(null);
      await runScan(false);
    }
  };

  const hostForGame = async (targetGame, onDone) => {
    if (!targetGame) return;
    const res = await runAction(
      'host',
      () =>
        invoke('lobbies_host_room', {
          appId: targetGame.appId,
          gameTitle: targetGame.name,
          name: hostRoomName.trim() || `${targetGame.name} Lobby`,
          password: hostPassword.trim() ? hostPassword : null,
          maxPlayers: Number(hostMaxPlayers) || 8,
          whitelistOnly: hostWhitelistOnly,
          visibility: hostVisibility,
          modeTag: hostModeTag,
          lobbyId: null,
          steamFolder,
          customTargetFolder: targetGame.customTargetFolder || null,
          backendUrl: backendApiUrl || null,
        }),
      hostVisibility === 'public' ? 'Public lobby is live.' : 'Private lobby is live.',
    );
    if (res) {
      setHostRoomName('');
      setHostPassword('');
      const created = [...(res.networks || [])]
        .reverse()
        .find((n) => n.mode === 'host' && Number(n.appId) === Number(targetGame.appId));
      if (created?.lobbyId) setSelectedLobbyId(created.lobbyId);
      onDone?.(res);
      void fetchPublicLobbies(false);
    }
  };

  const handleSaveRoomDraft = async (targetGame) => {
    if (!targetGame) return;
    const res = await runAction(
      'save-draft',
      () =>
        invoke('lobbies_save_room', {
          appId: targetGame.appId,
          gameTitle: targetGame.name,
          lobbyId: null,
          name: hostRoomName.trim() || `${targetGame.name} Lobby`,
          maxPlayers: Number(hostMaxPlayers) || 8,
          whitelistOnly: hostWhitelistOnly,
          visibility: hostVisibility,
          modeTag: hostModeTag,
        }),
      'Preset saved.',
    );
    if (res) {
      setHostRoomName('');
      setHostPassword('');
      setHostModalOpen(false);
    }
  };

  const resolveTargetGameMeta = (codeOrId, expectedAppId) => {
    let appId = Number(expectedAppId) || 0;
    const trimmed = String(codeOrId || '').trim();
    if (!appId && trimmed.startsWith('pb1:')) {
      try {
        const b64 = trimmed.slice(4).replace(/-/g, '+').replace(/_/g, '/');
        const decoded = JSON.parse(atob(b64));
        appId = Number(decoded?.game?.appId || 0);
      } catch {
        appId = 0;
      }
    }
    if (!appId && trimmed) {
      const pub = publicByLobbyId.get(trimmed);
      if (pub?.appId) appId = Number(pub.appId);
    }
    if (!appId) return null;
    return (
      eligibleGames.find((g) => g.appId === appId) ||
      scanCandidatesRef.current.find((c) => c.appId === appId) ||
      null
    );
  };

  const connectWithTicketOrId = async (codeOrId, password, expectedAppId, busyTag) => {
    if (activeGuestSession) {
      const msg = `You can only join one lobby at a time. Leave "${activeGuestSession.roomName}" first.`;
      if (hasModalErrorScopeRef.current) {
        setErrorMsg(msg);
      } else {
        pushToast(msg, 'error');
      }
      return null;
    }
    const target = resolveTargetGameMeta(codeOrId, expectedAppId);
    const res = await runAction(
      busyTag,
      () =>
        invoke('lobbies_join_room', {
          inviteCode: codeOrId.trim(),
          password: password && password.trim() ? password : null,
          expectedAppId: expectedAppId ? Number(expectedAppId) : null,
          steamFolder,
          customTargetFolder: target?.customTargetFolder || null,
          backendUrl: backendApiUrl || null,
        }),
      'Connected to lobby.',
    );
    if (res) {
      setJoinInvite('');
      setJoinPassword('');
      setJoinModalOpen(false);
      setPasswordPromptLobby(null);
      setPromptPassword('');
      const joined = [...(res.networks || [])].reverse().find((n) => n.mode === 'guest');
      if (joined?.lobbyId) {
        setSelectedLobbyId(joined.lobbyId);
      }
      void fetchPublicLobbies(false);
    }
    return res;
  };

  const handleJoinSubmit = async (e) => {
    e.preventDefault();
    if (!joinInvite.trim()) {
      setErrorMsg('Enter a Lobby ID (ds-...) or pb1: invite code.');
      return;
    }
    await connectWithTicketOrId(joinInvite, joinPassword, null, 'join');
  };

  const handleJoinPublicLobby = async (room) => {
    if (activeLobbyIds.has(room.lobbyId)) {
      setSelectedLobbyId(room.lobbyId);
      return;
    }
    if (activeGuestSession) {
      pushToast(
        `You can only join one lobby at a time. Leave "${activeGuestSession.roomName}" first.`,
        'error',
      );
      return;
    }
    if (room.hasPassword) {
      setErrorMsg('');
      setPromptPassword('');
      setPasswordPromptLobby(room);
      return;
    }
    await connectWithTicketOrId(
      room.lobbyId,
      null,
      Number(room.appId),
      `join-pub-${room.lobbyId}`,
    );
  };

  const handleSavedOrRecentTrigger = (room, keyPrefix) => {
    const live = activeByLobbyId.get(room.lobbyId);
    if (live) {
      setSelectedLobbyId(live.lobbyId);
      return;
    }
    const game = gamesById.get(Number(room.appId));
    if (room.role === 'host') {
      void runAction(
        `${keyPrefix}-${room.lobbyId}`,
        () =>
          invoke('lobbies_host_room', {
            appId: room.appId,
            gameTitle: room.gameTitle,
            name: room.name,
            password: null,
            maxPlayers: room.maxPlayers || 8,
            whitelistOnly: Boolean(room.whitelistOnly),
            visibility: room.visibility || 'public',
            modeTag: room.modeTag || 'Co-op',
            lobbyId: room.lobbyId,
            steamFolder,
            customTargetFolder: game?.customTargetFolder || null,
            backendUrl: backendApiUrl || null,
          }),
        'Lobby is live.',
      ).then(() => void fetchPublicLobbies(false));
      return;
    }
    const pub = publicByLobbyId.get(room.lobbyId);
    if (pub?.hasPassword) {
      setErrorMsg('');
      setPromptPassword('');
      setPasswordPromptLobby(pub);
      return;
    }
    const targetCode = pub ? pub.lobbyId : room.lobbyId || room.inviteTicket;
    void connectWithTicketOrId(
      targetCode,
      null,
      Number(room.appId),
      `join-${keyPrefix}-${room.lobbyId}`,
    );
  };

  const handleStopOrLeaveRoom = async (lobbyId, isHost, busyTag = 'leave') => {
    if (isHost) {
      setPublicLobbies((curr) => curr.filter((r) => r.lobbyId !== lobbyId));
    }
    if (selectedLobbyId === lobbyId) {
      setSelectedLobbyId(null);
    }
    await runAction(
      busyTag,
      () => invoke('lobbies_leave_room', { lobbyId }),
      isHost ? 'Lobby closed.' : 'Disconnected.',
    );
    void fetchPublicLobbies(false);
  };

  const openHostModalFor = (appId = null) => {
    setErrorMsg('');
    const chosen =
      (appId && gamesById.get(Number(appId))) ||
      activeManageGame ||
      eligibleGames[0] ||
      null;
    setHostModalAppId(chosen ? Number(chosen.appId) : 0);
    setHostRoomName('');
    setHostPassword('');
    setHostVisibility('public');
    setHostModeTag('Co-op');
    setHostModalOpen(true);
  };

  const catalogGameForSelected = useMemo(() => {
    if (!activeManageGame) return null;
    return (
      libraryCatalogGames.find((g) => Number(g?.appId) === activeManageGame.appId) || {
        appId: activeManageGame.appId,
        title: activeManageGame.name,
        name: activeManageGame.name,
      }
    );
  }, [libraryCatalogGames, activeManageGame]);

  const isSelectedRunning = Boolean(
    activeManageGame &&
      (runningGameIds?.has(activeManageGame.appId) ||
        runningGameIds?.has(String(activeManageGame.appId))),
  );
  const isSelectedStarting = Boolean(
    activeManageGame &&
      (gameActionIds?.has(activeManageGame.appId) ||
        gameActionIds?.has(String(activeManageGame.appId))),
  );

  const driver = lobbyState?.driver;
  const needsDriverBanner = Boolean(driver && (!driver.wintunFound || !driver.isAdmin));
  const hasModalErrorScope = Boolean(
    joinModalOpen || hostModalOpen || gbModalGame || passwordPromptLobby,
  );
  hasModalErrorScopeRef.current = hasModalErrorScope;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616] text-gray-300 select-none">
      <div
        ref={pageScrollRef}
        className="h-full overflow-y-auto overscroll-y-none px-4 pb-12 pt-14 sm:px-6 sm:pt-16 lg:px-12"
      >
        <div className="mx-auto max-w-[1400px] pb-20 space-y-8">
          {/* Header (Matches LibraryView) */}
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-6">
            <div className="min-w-0">
              {activeGameNetwork && (
                <button
                  type="button"
                  onClick={() => setSelectedLobbyId(null)}
                  className="mb-2 inline-flex items-center gap-1.5 text-xs text-gray-400 transition-colors hover:text-white"
                >
                  <ArrowLeft size={13} />
                  <span>All Lobbies</span>
                </button>
              )}
              <h1 className={`${typeClass('display')} text-white tracking-tight`}>
                {activeManageGame ? activeManageGame.name : 'Lobbies'}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-400">
                {activeManageGame ? (
                  <>
                    <span>{activeGameNetwork.roomName}</span>
                    <span>·</span>
                    <span>{activeManageGame.goldbergApplied ? 'Goldberg active' : 'Goldberg ready'}</span>
                  </>
                ) : (
                  <span>
                    {eligibleGames.length} LAN {eligibleGames.length === 1 ? 'game' : 'games'} ·{' '}
                    {publicLobbies.length} public {publicLobbies.length === 1 ? 'lobby' : 'lobbies'}
                  </span>
                )}
              </div>
            </div>

            {!activeGameNetwork ? (
              <div className="ml-auto flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={scanningGames || loadingPublic}
                  onClick={() => {
                    void runScan(true);
                    void fetchPublicLobbies(true);
                  }}
                  aria-label="Refresh lobbies and games"
                  title="Refresh lobbies & games"
                  className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.08] text-gray-300 backdrop-blur-md transition-colors hover:border-white/20 hover:bg-white/[0.14] hover:text-white active:scale-95 disabled:opacity-45"
                >
                  <RefreshCw
                    size={15}
                    className={scanningGames || loadingPublic ? 'animate-spin' : ''}
                  />
                </button>
                <div className="w-full max-w-[13.5rem]">
                  <div className="flex h-9 items-center gap-2 rounded-full bg-white/[0.11] px-3 text-gray-400 backdrop-blur-md focus-within:ring-1 focus-within:ring-white/20">
                    <Search size={15} className="flex-shrink-0" aria-hidden="true" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search..."
                      className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-gray-300/75"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-gray-400 hover:text-white"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg('');
                    setJoinModalOpen(true);
                  }}
                  className="inline-flex h-9 items-center justify-center rounded-md bg-white/10 px-4 text-[14px] font-normal text-white transition-[color,background-color,transform] duration-150 hover:bg-white/20 active:scale-95 whitespace-nowrap"
                >
                  Join Private
                </button>
                <button
                  type="button"
                  disabled={eligibleGames.length === 0}
                  onClick={() => openHostModalFor()}
                  className="inline-flex h-9 items-center justify-center rounded-md bg-white px-4 text-[14px] font-normal text-black transition-[color,background-color,transform] duration-150 hover:bg-gray-200 active:scale-95 disabled:opacity-45 whitespace-nowrap"
                >
                  Host Lobby
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2.5 shrink-0">
                {!activeManageGame.goldbergApplied && (
                  <button
                    type="button"
                    disabled={busyKey === 'apply-goldberg'}
                    onClick={() => void handleApplyGoldberg(activeManageGame)}
                    className={`${BTN_PRIMARY} gap-1.5`}
                  >
                    {busyKey === 'apply-goldberg' ? (
                      <LoaderCircle size={12} className="animate-spin" />
                    ) : null}
                    <span>{busyKey === 'apply-goldberg' ? 'Applying...' : 'Apply Goldberg'}</span>
                  </button>
                )}

                {(catalogGameForSelected || activeManageGame) && (
                  <button
                    type="button"
                    disabled={isSelectedStarting}
                    onClick={() => void onToggleRunning?.(activeManageGame.appId)}
                    className={`inline-flex h-8 min-w-[6.5rem] items-center justify-center gap-1.5 rounded-md border px-3 text-xs font-semibold tracking-wide text-white shadow-lg transition-colors disabled:opacity-60 ${
                      isSelectedRunning
                        ? 'border-red-200/30 bg-red-500/35 hover:border-red-200/45 hover:bg-red-500/50'
                        : 'border-green-300/45 bg-green-600/65 hover:border-green-200/65 hover:bg-green-500/75'
                    }`}
                  >
                    {isSelectedStarting ? (
                      <LoaderCircle size={14} className="animate-spin" />
                    ) : isSelectedRunning ? (
                      <X size={14} strokeWidth={2.2} />
                    ) : (
                      <Play size={14} fill="currentColor" strokeWidth={0} />
                    )}
                    <span>
                      {isSelectedRunning ? 'STOP' : isSelectedStarting ? 'STARTING' : 'LAUNCH'}
                    </span>
                  </button>
                )}

                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => setHeroMenuOpen((v) => !v)}
                    aria-label="Game LAN options"
                    className="flex h-8 w-8 items-center justify-center text-gray-300 transition-colors hover:text-white"
                  >
                    <MoreHorizontal size={18} />
                  </button>
                  <FluidMenu
                    open={heroMenuOpen}
                    onSelect={(item) => {
                      setHeroMenuOpen(false);
                      if (item.id === 'gb-settings') openGoldbergModalFor(activeManageGame);
                      if (item.id === 'apply-gb') void handleApplyGoldberg(activeManageGame);
                    }}
                    items={[
                      { id: 'gb-settings', label: 'Goldberg LAN Settings…' },
                      {
                        id: 'apply-gb',
                        label: activeManageGame.goldbergApplied
                          ? 'Re-apply Goldberg'
                          : 'Apply Goldberg',
                      },
                    ]}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Wintun / Admin Notice (Minimal Strip) */}
          {needsDriverBanner && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3 text-xs text-gray-400">
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400/75" />
                <span>
                  {!driver?.wintunFound
                    ? 'Wintun driver required for LAN routing.'
                    : 'Run as Administrator to attach virtual LAN adapters.'}
                </span>
              </div>
              {!driver?.wintunFound ? (
                <button
                  type="button"
                  disabled={busyKey === 'dl-wintun'}
                  onClick={() =>
                    void runAction(
                      'dl-wintun',
                      () => invoke('lobbies_download_wintun'),
                      'Wintun installed.',
                    )
                  }
                  className="inline-flex items-center gap-1.5 font-medium text-gray-200 transition-colors hover:text-white disabled:opacity-45"
                >
                  {busyKey === 'dl-wintun' && <LoaderCircle size={12} className="animate-spin" />}
                  <span>{busyKey === 'dl-wintun' ? 'Installing...' : 'Install Wintun'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void runAction('admin', () => invoke('lobbies_relaunch_as_admin'))}
                  className="font-medium text-gray-200 transition-colors hover:text-white"
                >
                  Restart as Admin
                </button>
              )}
            </div>
          )}

          {!activeGameNetwork ? (
            <div className="space-y-9">
              {/* Saved Lobbies First (Portrait Game Cover Poster Cards) */}
              {savedOverviewRooms.length > 0 && (
                <section className="space-y-4">
                  <h2 className={`${typeClass('subtitle')} text-white`}>Saved Lobbies</h2>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 sm:gap-5">
                    {savedOverviewRooms.map((room) => {
                      const live = activeByLobbyId.get(room.lobbyId);
                      const pub = publicByLobbyId.get(room.lobbyId);
                      const isHosted = live?.mode === 'host';
                      const isJoined = live?.mode === 'guest';
                      const game = gamesById.get(Number(room.appId));
                      const menuKey = `saved-${room.lobbyId}`;
                      const isBusy =
                        busyKey === `host-saved-${room.lobbyId}` ||
                        busyKey === `join-saved-${room.lobbyId}`;

                      const statusSubtext = live
                        ? `${room.gameTitle} · ${live.peers.length}/${live.lobbyInfo.maxPlayers}`
                        : pub
                          ? `${room.gameTitle} · ${pub.playerCount}/${pub.maxPlayers}`
                          : `${room.gameTitle} · Off`;

                      const handleCoverAction = (e) => {
                        e?.stopPropagation();
                        handleSavedOrRecentTrigger(room, 'saved');
                      };

                      return (
                        <article
                          key={room.lobbyId}
                          onClick={handleCoverAction}
                          className="group relative flex flex-col text-left cursor-pointer hover:z-20 focus-within:z-40"
                        >
                          <div className="relative aspect-[2/3] rounded-sm bg-[#111] shadow-xl">
                            <div className="absolute inset-0 overflow-hidden rounded-sm">
                              <SteamArtworkImage
                                game={{ appId: room.appId, title: room.gameTitle }}
                                mode="cover"
                                artworkById={artworkById}
                                apiBaseUrl={backendApiUrl}
                                alt={room.gameTitle}
                                className="h-full w-full object-cover object-center transition-transform duration-200 ease-out group-hover:scale-105"
                                fallbackClassName="absolute inset-0"
                              />
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={handleCoverAction}
                                title={
                                  isHosted
                                    ? 'Manage Lobby'
                                    : isJoined
                                      ? 'View Connected Lobby'
                                      : room.role === 'host'
                                        ? 'Host Saved Lobby'
                                        : 'Join Saved Lobby'
                                }
                                className={`absolute bottom-3 right-3 z-20 flex h-10 w-10 items-center justify-center rounded-full shadow-md backdrop-blur-md transition-[color,background-color,transform,opacity] duration-150 hover:scale-105 disabled:cursor-not-allowed disabled:opacity-40 ${
                                  live
                                    ? 'bg-green-600/80 hover:bg-green-600 text-white opacity-100'
                                    : isBusy
                                      ? 'bg-white/15 text-white opacity-100'
                                      : 'bg-white/10 hover:bg-white/15 text-white md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'
                                }`}
                              >
                                {isBusy ? (
                                  <LoaderCircle size={16} className="animate-spin" />
                                ) : live ? (
                                  <Check size={16} strokeWidth={2.5} />
                                ) : (
                                  <Play size={16} fill="currentColor" className="ml-0.5" />
                                )}
                              </button>
                            </div>

                            <div
                              className="absolute left-2 top-2 z-40"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                aria-expanded={openCardMenuKey === menuKey}
                                aria-label={`Saved lobby options for ${room.name}`}
                                onClick={() =>
                                  setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey)
                                }
                                className={`flex h-8 w-8 cursor-pointer items-center justify-center text-gray-100 drop-shadow-md transition-colors hover:text-white ${
                                  openCardMenuKey === menuKey
                                    ? 'md:opacity-100'
                                    : 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'
                                }`}
                              >
                                <MoreHorizontal size={20} />
                              </button>
                              <FluidMenu
                                open={openCardMenuKey === menuKey}
                                align="left"
                                onSelect={(item) => {
                                  setOpenCardMenuKey(null);
                                  if (item.id === 'gb-settings' && game) openGoldbergModalFor(game);
                                  if (item.id === 'unsave') {
                                    void runAction(
                                      `unsave-${room.lobbyId}`,
                                      () =>
                                        invoke('lobbies_set_room_saved', {
                                          lobbyId: room.lobbyId,
                                          saved: false,
                                        }),
                                      'Removed from saved.',
                                    );
                                  }
                                  if (item.id === 'copy-id') copyText(`sv-${room.lobbyId}`, room.lobbyId);
                                  if (item.id === 'remove') {
                                    void (async () => {
                                      if (live) {
                                        await handleStopOrLeaveRoom(
                                          room.lobbyId,
                                          isHosted,
                                          `stop-rm-${room.lobbyId}`,
                                        );
                                      }
                                      await runAction(
                                        `rm-${room.lobbyId}`,
                                        () => invoke('lobbies_remove_room', { lobbyId: room.lobbyId }),
                                        'Lobby removed.',
                                      );
                                      void fetchPublicLobbies(false);
                                    })();
                                  }
                                }}
                                items={[
                                  ...(game ? [{ id: 'gb-settings', label: 'Goldberg LAN Settings…' }] : []),
                                  { id: 'copy-id', label: `Copy ID (${room.lobbyId})` },
                                  { id: 'unsave', label: 'Remove from Saved' },
                                  { id: 'remove', label: 'Delete Entry', danger: true },
                                ]}
                              />
                            </div>

                            <button
                              type="button"
                              disabled={busyKey === `unsave-${room.lobbyId}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void runAction(
                                  `unsave-${room.lobbyId}`,
                                  () =>
                                    invoke('lobbies_set_room_saved', {
                                      lobbyId: room.lobbyId,
                                      saved: false,
                                    }),
                                  'Removed from saved.',
                                );
                              }}
                              aria-label="Remove from saved"
                              title="Remove from saved"
                              className={`absolute right-2 top-2 z-40 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-gray-200 transition-colors hover:bg-black/90 hover:text-white disabled:cursor-wait disabled:opacity-70 ${
                                openCardMenuKey === menuKey || busyKey === `unsave-${room.lobbyId}`
                                  ? 'md:opacity-100'
                                  : 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'
                              }`}
                            >
                              {busyKey === `unsave-${room.lobbyId}` ? (
                                <LoaderCircle size={13} className="animate-spin" />
                              ) : (
                                <FilledBookmarkMinusIcon size={14} />
                              )}
                            </button>
                          </div>
                          <div className="mt-2.5 min-w-0">
                            <h3
                              className={`${typeClass('caption')} truncate font-medium transition-colors ${
                                live ? 'text-[#98E650]' : 'text-gray-200 group-hover:text-white'
                              }`}
                              title={room.name}
                            >
                              {room.name}
                            </h3>
                            <p className="mt-0.5 truncate text-[12px] text-gray-400">
                              {statusSubtext}
                            </p>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Recent Lobbies (Active Sessions Pinned First + Full-Fledged Cards) */}
              {recentOverviewItems.length > 0 && (
                <section className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className={`${typeClass('subtitle')} text-white`}>Recent Lobbies</h2>
                    {savedOverviewRooms.length > 0 && <div className="h-px flex-1 bg-white/10" />}
                  </div>
                  <div className="grid grid-cols-1 gap-5 min-[760px]:grid-cols-2 min-[1100px]:grid-cols-3 sm:gap-6 xl:gap-8">
                    {recentOverviewItems.slice(0, Math.max(6, activeNetworks.length + 3)).map((room) => {
                      const live = room.live;
                      const isHosted = live?.mode === 'host';
                      const isJoined = live?.mode === 'guest';
                      const game = gamesById.get(Number(room.appId));
                      const menuKey = `recent-${room.lobbyId}`;
                      const liveSubtitle = live
                        ? `${
                            isHosted
                              ? 'Hosting'
                              : live.isConnected
                                ? 'Connected'
                                : live.disconnectReason || 'Disconnected'
                          } · ${room.gameTitle} · ${live.peers.length}/${live.lobbyInfo.maxPlayers}`
                        : `${room.gameTitle} · Recent ${room.role === 'host' ? 'Host' : 'Join'}`;

                      const menuItems = live
                        ? [
                            { id: 'open-live', label: isHosted ? 'Manage Lobby' : 'View Session' },
                            {
                              id: room.saved ? 'unsave' : 'save',
                              label: room.saved ? 'Remove from Saved' : 'Save Lobby',
                            },
                            { id: 'copy-id', label: `Copy ID (${room.lobbyId})` },
                            ...(live.inviteTicket
                              ? [{ id: 'copy-invite', label: 'Copy Invite Code' }]
                              : []),
                            {
                              id: 'stop-leave',
                              label: isHosted ? 'Stop Room' : 'Leave Lobby',
                              danger: true,
                            },
                          ]
                        : [
                            {
                              id: room.saved ? 'unsave' : 'save',
                              label: room.saved ? 'Remove from Saved' : 'Save Lobby',
                            },
                            ...(game ? [{ id: 'gb-settings', label: 'Goldberg LAN Settings…' }] : []),
                            { id: 'remove', label: 'Remove from Recent', danger: true },
                          ];

                      return (
                        <LibraryLobbyCard
                          key={room.lobbyId}
                          appId={room.appId}
                          gameTitle={room.gameTitle}
                          title={room.name}
                          subtitle={liveSubtitle}
                          isLive={Boolean(live)}
                          actionLabel={
                            isHosted
                              ? 'MANAGE'
                              : isJoined
                                ? 'CONNECTED'
                                : room.role === 'host'
                                  ? 'HOST'
                                  : 'JOIN'
                          }
                          actionTone={live ? 'live' : 'glass'}
                          busy={
                            busyKey === `host-rec-${room.lobbyId}` ||
                            busyKey === `join-rec-${room.lobbyId}` ||
                            busyKey === `leave-rec-${room.lobbyId}`
                          }
                          artworkById={artworkById}
                          backendApiUrl={backendApiUrl}
                          onCardClick={() => handleSavedOrRecentTrigger(room, 'rec')}
                          onAction={() => handleSavedOrRecentTrigger(room, 'rec')}
                          menuOpen={openCardMenuKey === menuKey}
                          onToggleMenu={() =>
                            setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey)
                          }
                          menuItems={menuItems}
                          onSelectMenu={(item) => {
                            setOpenCardMenuKey(null);
                            if (item.id === 'open-live' && live) {
                              setSelectedLobbyId(live.lobbyId);
                            }
                            if (item.id === 'gb-settings' && game) {
                              openGoldbergModalFor(game);
                            }
                            if (item.id === 'save' || item.id === 'unsave') {
                              const nextSaved = item.id === 'save';
                              void runAction(
                                `saverec-${room.lobbyId}`,
                                () =>
                                  invoke('lobbies_set_room_saved', {
                                    lobbyId: room.lobbyId,
                                    saved: nextSaved,
                                  }),
                                nextSaved ? 'Lobby saved.' : 'Removed from saved.',
                              );
                            }
                            if (item.id === 'copy-id') copyText(`cid-${room.lobbyId}`, room.lobbyId);
                            if (item.id === 'copy-invite' && live?.inviteTicket) {
                              copyText(`cinv-${room.lobbyId}`, live.inviteTicket);
                            }
                            if (item.id === 'stop-leave') {
                              void handleStopOrLeaveRoom(
                                room.lobbyId,
                                isHosted,
                                `leave-rec-${room.lobbyId}`,
                              );
                            }
                            if (item.id === 'remove') {
                              void runAction(
                                `rmrec-${room.lobbyId}`,
                                () => invoke('lobbies_remove_room', { lobbyId: room.lobbyId }),
                                'Lobby removed.',
                              );
                            }
                          }}
                        />
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Public Lobbies Grouped by Game (Full-Fledged Cards) */}
              {groupedPublicGames.map((group, groupIndex) => {
                const nameCounts = new Map();
                for (const r of group.rooms) {
                  const key = r.name.trim().toLowerCase();
                  nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
                }
                const groupLiveSessions = liveSessionsByAppId.get(group.appId) || [];
                const showDivider =
                  savedOverviewRooms.length > 0 || recentOverviewItems.length > 0 || groupIndex > 0;
                return (
                <section key={group.appId} className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-baseline gap-2.5 min-w-0 shrink-0">
                      <h2 className={`${typeClass('subtitle')} truncate text-white`}>
                        {group.gameTitle}
                      </h2>
                      <span className="text-xs text-gray-400 shrink-0">
                        {group.rooms.length} {group.rooms.length === 1 ? 'lobby' : 'lobbies'}
                      </span>
                    </div>
                    {showDivider && <div className="h-px flex-1 bg-white/10" />}
                    {group.game && (
                      <div className="flex items-center gap-3 text-xs text-gray-400 shrink-0">
                        <button
                          type="button"
                          onClick={() => openHostModalFor(group.appId)}
                          className="transition-colors hover:text-white"
                        >
                          + Host
                        </button>
                        {groupLiveSessions.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedLobbyId(groupLiveSessions[0].lobbyId)}
                            className="transition-colors hover:text-white"
                          >
                            Manage
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-5 min-[760px]:grid-cols-2 min-[1100px]:grid-cols-3 sm:gap-6 xl:gap-8">
                    {group.rooms.map((room) => {
                      const activeSession = activeByLobbyId.get(room.lobbyId);
                      const isHostedByMe =
                        activeSession?.mode === 'host' ||
                        Boolean(
                          lobbyState?.identity?.peerId &&
                            room.hostPeerId === lobbyState.identity.peerId &&
                            activeSession,
                        );
                      const isJoinedGuest = Boolean(activeSession && !isHostedByMe);
                      const alreadyJoined = isHostedByMe || isJoinedGuest;
                      const isFull = room.playerCount >= room.maxPlayers;
                      const hasDupName = (nameCounts.get(room.name.trim().toLowerCase()) || 0) > 1;
                      const hostDisplay = hasDupName
                        ? `${room.hostName} ${formatShortPeerTag(room.hostPeerId)}`
                        : room.hostName;
                      const meta = [hostDisplay, `${room.playerCount}/${room.maxPlayers}`];
                      if (room.modeTag) meta.push(room.modeTag);
                      if (room.hasPassword) meta.push('Password');
                      if (room.locked) meta.push('Locked');
                      const menuKey = `pub-${room.lobbyId}`;
                      return (
                        <LibraryLobbyCard
                          key={room.lobbyId}
                          appId={room.appId}
                          gameTitle={group.gameTitle}
                          title={room.name}
                          subtitle={meta.join(' · ')}
                          isLive={alreadyJoined}
                          actionLabel={
                            isHostedByMe
                              ? 'MANAGE'
                              : isJoinedGuest
                                ? 'CONNECTED'
                                : room.locked
                                  ? 'LOCKED'
                                  : isFull
                                    ? 'FULL'
                                    : 'JOIN'
                          }
                          actionTone={alreadyJoined ? 'live' : 'glass'}
                          disabled={!alreadyJoined && (room.locked || isFull)}
                          busy={busyKey === `join-pub-${room.lobbyId}`}
                          artworkById={artworkById}
                          backendApiUrl={backendApiUrl}
                          onAction={() => {
                            if (alreadyJoined) {
                              setSelectedLobbyId(room.lobbyId);
                            } else {
                              void handleJoinPublicLobby(room);
                            }
                          }}
                          onCardClick={() => {
                            if (alreadyJoined) {
                              setSelectedLobbyId(room.lobbyId);
                            } else if (!room.locked && !isFull) {
                              void handleJoinPublicLobby(room);
                            }
                          }}
                          menuOpen={openCardMenuKey === menuKey}
                          onToggleMenu={() =>
                            setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey)
                          }
                          menuItems={[
                            { id: 'copy-id', label: `Copy ID (${room.lobbyId})` },
                            ...(group.game ? [{ id: 'gb-settings', label: 'Goldberg LAN Settings…' }] : []),
                          ]}
                          onSelectMenu={(item) => {
                            setOpenCardMenuKey(null);
                            if (item.id === 'copy-id') copyText(`pid-${room.lobbyId}`, room.lobbyId);
                            if (item.id === 'gb-settings' && group.game) {
                              openGoldbergModalFor(group.game);
                            }
                          }}
                        />
                      );
                    })}
                  </div>
                </section>
                );
              })}

              {/* Installed Games Without Active Public Lobbies (Library Cards) */}
              {idleGames.length > 0 && (
                <section className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className={`${typeClass('subtitle')} text-white shrink-0`}>
                      {groupedPublicGames.length > 0 ? 'More Installed Games' : 'Your LAN Games'}
                    </h2>
                    {(savedOverviewRooms.length > 0 ||
                      recentOverviewItems.length > 0 ||
                      groupedPublicGames.length > 0) && <div className="h-px flex-1 bg-white/10" />}
                    {publicError && (
                      <button
                        type="button"
                        onClick={() => void fetchPublicLobbies(true)}
                        className="text-xs text-amber-300/90 hover:text-amber-200 shrink-0"
                      >
                        Directory offline · Retry
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-5 min-[760px]:grid-cols-2 min-[1100px]:grid-cols-3 sm:gap-6 xl:gap-8">
                    {idleGames.map((game) => {
                      const liveSessions = liveSessionsByAppId.get(game.appId) || [];
                      const live = liveSessions[0] || null;
                      const isHosted = live?.mode === 'host';
                      const isGuest = live?.mode === 'guest';
                      const menuKey = `idle-${game.appId}`;
                      return (
                        <LibraryLobbyCard
                          key={game.appId}
                          appId={game.appId}
                          gameTitle={game.name}
                          title={game.name}
                          isLive={Boolean(live)}
                          subtitle={
                            liveSessions.length > 1
                              ? `${liveSessions.length} active sessions`
                              : isHosted
                                ? `Hosting ${live.visibility} · ${live.peers.length}/${live.lobbyInfo.maxPlayers}`
                                : isGuest
                                  ? `Connected · ${live.peers.length}/${live.lobbyInfo.maxPlayers}`
                                  : `No public lobbies${game.lanTags[0] ? ` · ${game.lanTags[0]}` : ''}`
                          }
                          actionLabel={isHosted ? 'MANAGE' : isGuest ? 'CONNECTED' : 'HOST'}
                          actionTone={live ? 'live' : 'glass'}
                          artworkById={artworkById}
                          backendApiUrl={backendApiUrl}
                          onCardClick={() => {
                            if (live) {
                              setSelectedLobbyId(live.lobbyId);
                            } else {
                              openHostModalFor(game.appId);
                            }
                          }}
                          onAction={() => {
                            if (live) {
                              setSelectedLobbyId(live.lobbyId);
                            } else {
                              openHostModalFor(game.appId);
                            }
                          }}
                          menuOpen={openCardMenuKey === menuKey}
                          onToggleMenu={() =>
                            setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey)
                          }
                          menuItems={[
                            ...(live ? [{ id: 'manage', label: 'Manage Live Lobby' }] : []),
                            { id: 'host', label: 'Host Lobby…' },
                            { id: 'gb-settings', label: 'Goldberg LAN Settings…' },
                            {
                              id: 'apply-gb',
                              label: game.goldbergApplied ? 'Re-apply Goldberg' : 'Apply Goldberg',
                            },
                          ]}
                          onSelectMenu={(item) => {
                            setOpenCardMenuKey(null);
                            if (item.id === 'manage' && live) setSelectedLobbyId(live.lobbyId);
                            if (item.id === 'host') openHostModalFor(game.appId);
                            if (item.id === 'gb-settings') openGoldbergModalFor(game);
                            if (item.id === 'apply-gb') void handleApplyGoldberg(game);
                          }}
                        />
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Only if 0 eligible games */}
              {scanningGames && eligibleGames.length === 0 ? (
                <div className="flex min-h-[260px] items-center justify-center gap-2.5 text-sm text-gray-400">
                  <LoaderCircle size={18} className="animate-spin text-gray-300" />
                  <span>Scanning installed games…</span>
                </div>
              ) : (
                groupedPublicGames.length === 0 &&
                idleGames.length === 0 && (
                  <div className="flex min-h-[260px] flex-col items-center justify-center px-6 text-center">
                    <h2 className={`${typeClass('title')} text-white`}>
                      {searchQuery
                        ? `No games match “${searchQuery.trim()}”`
                        : 'No LAN-compatible games installed'}
                    </h2>
                    <p className="mt-2 max-w-sm text-sm text-gray-400">
                      Installed multiplayer and co-op games compatible with Goldberg LAN appear here automatically.
                    </p>
                  </div>
                )
              )}
            </div>
          ) : (
            /* LIVE LOBBY MANAGE / SESSION VIEW */
            <div className="space-y-6">
              {sameGameSessions.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  {sameGameSessions.map((net) => {
                    const active = activeGameNetwork?.lobbyId === net.lobbyId;
                    return (
                      <button
                        key={net.lobbyId}
                        type="button"
                        onClick={() => setSelectedLobbyId(net.lobbyId)}
                        className={`inline-flex h-8 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors ${
                          active
                            ? 'border-white/20 bg-white/[0.12] text-white'
                            : 'border-white/[0.07] bg-[#222324] text-gray-300 hover:border-white/15 hover:text-white'
                        }`}
                      >
                        <span className="truncate max-w-[12rem]">{net.roomName}</span>
                        <span
                          className={`text-[11px] font-medium ${
                            net.mode === 'host' ? 'text-emerald-400' : 'text-gray-400'
                          }`}
                        >
                          {net.mode === 'host' ? 'Host' : 'Joined'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="space-y-6">
                  {/* Live Room Header Card */}
                  <div className="overflow-hidden rounded-md border border-white/[0.07] bg-[#222324]">
                    <div className="relative h-56 w-full overflow-hidden bg-[#111] sm:h-72 lg:h-80">
                      <SteamArtworkImage
                        game={{
                          appId: activeGameNetwork.appId,
                          title: activeGameNetwork.gameTitle,
                        }}
                        mode="hero"
                        artworkById={artworkById}
                        apiBaseUrl={backendApiUrl}
                        alt={activeGameNetwork.gameTitle}
                        loading="eager"
                        className="h-full w-full object-cover object-center"
                        fallbackClassName="absolute inset-0"
                      />
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#222324] via-[#222324]/30 to-transparent"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span
                            className={`h-2 w-2 rounded-full shrink-0 ${
                              activeGameNetwork.mode === 'host' || activeGameNetwork.isConnected
                                ? 'bg-emerald-400'
                                : 'bg-red-400'
                            }`}
                          />
                          <h2 className="truncate text-base font-semibold text-white">
                            {activeGameNetwork.roomName}
                          </h2>
                          {activeGameNetwork.mode === 'host' ? (
                            <span className="text-xs font-medium text-emerald-400">Host</span>
                          ) : activeGameNetwork.isConnected ? (
                            <span className="text-xs text-gray-400">Connected</span>
                          ) : (
                            <span className="text-xs text-red-300">
                              {activeGameNetwork.disconnectReason || 'Disconnected'}
                            </span>
                          )}
                          {activeGameNetwork.mode === 'host' && (
                            <span className="text-xs capitalize text-gray-400">
                              · {activeGameNetwork.visibility || 'public'}
                            </span>
                          )}
                          {activeGameNetwork.mode === 'host' &&
                            activeGameNetwork.visibility === 'public' && (
                              <span
                                className={`text-xs ${
                                  activeGameNetwork.publicListed
                                    ? 'text-emerald-400'
                                    : 'text-amber-300/90'
                                }`}
                                title={activeGameNetwork.directoryError || ''}
                              >
                                {activeGameNetwork.publicListed ? '· Listed' : '· Syncing'}
                              </span>
                            )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
                          <button
                            type="button"
                            onClick={() => copyText('my-ip', activeGameNetwork.virtualIp)}
                            className="font-mono text-gray-300 transition-colors hover:text-white"
                            title="Copy virtual LAN IP"
                          >
                            {copiedKey === 'my-ip' ? 'Copied IP' : activeGameNetwork.virtualIp}
                          </button>
                          <span>·</span>
                          <span>
                            {activeGameNetwork.peers.length}/{activeGameNetwork.lobbyInfo.maxPlayers} players
                          </span>
                          {activeGameNetwork.mode === 'host' && (
                            <>
                              <span>·</span>
                              <button
                                type="button"
                                onClick={() => copyText('lobby-id', activeGameNetwork.lobbyId)}
                                className="font-mono text-gray-300 transition-colors hover:text-white"
                                title="Copy Lobby ID"
                              >
                                {copiedKey === 'lobby-id'
                                  ? 'Copied ID'
                                  : activeGameNetwork.lobbyId}
                              </button>
                            </>
                          )}
                          {activeGameNetwork.nicNote && (
                            <>
                              <span>·</span>
                              <span className="text-amber-300/90">{activeGameNetwork.nicMode}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {(() => {
                          const savedEntry = (lobbyState?.recentRooms || []).find(
                            (r) => r.lobbyId === activeGameNetwork.lobbyId,
                          );
                          const isSaved = Boolean(savedEntry?.saved);
                          const savingLive = busyKey === `save-live-${activeGameNetwork.lobbyId}`;
                          return (
                            <button
                              type="button"
                              disabled={savingLive}
                              onClick={() =>
                                void runAction(
                                  `save-live-${activeGameNetwork.lobbyId}`,
                                  () =>
                                    savedEntry || activeGameNetwork.mode !== 'host'
                                      ? invoke('lobbies_set_room_saved', {
                                          lobbyId: activeGameNetwork.lobbyId,
                                          saved: !isSaved,
                                        })
                                      : invoke('lobbies_save_room', {
                                          appId: activeManageGame.appId,
                                          gameTitle: activeManageGame.name,
                                          lobbyId: activeGameNetwork.lobbyId,
                                          name: activeGameNetwork.roomName,
                                          maxPlayers: activeGameNetwork.lobbyInfo.maxPlayers,
                                          whitelistOnly:
                                            activeGameNetwork.lobbyInfo.whitelistOnly,
                                          visibility: activeGameNetwork.visibility,
                                          modeTag: activeGameNetwork.modeTag,
                                        }),
                                  isSaved ? 'Removed from saved.' : 'Lobby saved.',
                                )
                              }
                              className={`${BTN_SECONDARY} gap-1.5`}
                            >
                              {savingLive ? (
                                <LoaderCircle size={12} className="animate-spin" />
                              ) : isSaved ? (
                                <Check size={12} className="text-emerald-400" />
                              ) : null}
                              <span>
                                {savingLive ? 'Saving...' : isSaved ? 'Saved' : 'Save'}
                              </span>
                            </button>
                          );
                        })()}
                        <button
                          type="button"
                          disabled={busyKey === `leave-${activeGameNetwork.lobbyId}`}
                          onClick={() =>
                            void handleStopOrLeaveRoom(
                              activeGameNetwork.lobbyId,
                              activeGameNetwork.mode === 'host',
                              `leave-${activeGameNetwork.lobbyId}`,
                            )
                          }
                          className={`${BTN_DANGER} gap-1.5`}
                        >
                          {busyKey === `leave-${activeGameNetwork.lobbyId}` ? (
                            <LoaderCircle size={12} className="animate-spin" />
                          ) : null}
                          <span>
                            {busyKey === `leave-${activeGameNetwork.lobbyId}`
                              ? activeGameNetwork.mode === 'host'
                                ? 'Stopping...'
                                : 'Leaving...'
                              : activeGameNetwork.mode === 'host'
                                ? 'Stop Room'
                                : 'Leave'}
                          </span>
                        </button>
                      </div>
                    </div>

                    {activeGameNetwork.mode === 'host' && activeGameNetwork.inviteTicket && (
                      <div className="flex items-center gap-2 border-t border-white/[0.06] px-5 py-3">
                        <span className="shrink-0 text-xs text-gray-400">Invite Code</span>
                        <div className="relative flex-1 min-w-0 h-8 rounded-md border border-white/10 bg-[#1c1d1e] px-3 flex items-center overflow-hidden">
                          <code className="block w-full truncate font-mono text-xs text-gray-300 select-all">
                            {activeGameNetwork.inviteTicket}
                          </code>
                          <div className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[#1c1d1e] to-transparent" />
                        </div>
                        <button
                          type="button"
                          onClick={() => copyText('invite-ticket', activeGameNetwork.inviteTicket)}
                          className={`${BTN_PRIMARY} gap-1.5`}
                        >
                          {copiedKey === 'invite-ticket' ? (
                            <>
                              <Check size={12} />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy size={12} />
                              <span>Copy Invite</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  {activeGameNetwork.mode === 'host' ? (
                    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
                      {/* Joined Players */}
                      <section className="lg:col-span-7 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                          <h3 className="text-xs font-semibold text-gray-400">
                            Joined Players ({activeGameNetwork.peers.length})
                          </h3>
                          {activeGameNetwork.peers.length > 6 && (
                            <input
                              type="text"
                              value={peerFilter}
                              onChange={(e) => setPeerFilter(e.target.value)}
                              placeholder="Filter players or IPs…"
                              className="h-7 w-44 rounded-md border border-white/10 bg-[#1c1d1e] px-2.5 text-[11px] text-gray-200 outline-none focus:border-white/25 placeholder:text-gray-500"
                            />
                          )}
                        </div>
                        <div className="rounded-md border border-white/[0.07] bg-[#222324] divide-y divide-white/[0.06] overflow-visible">
                          {activeGameNetwork.peers
                            .filter((peer) => {
                              const pq = peerFilter.trim().toLowerCase();
                              if (!pq) return true;
                              return (
                                peer.displayName.toLowerCase().includes(pq) ||
                                peer.peerId.toLowerCase().includes(pq) ||
                                peer.virtualIp.toLowerCase().includes(pq)
                              );
                            })
                            .map((peer) => {
                            const isSelf = peer.peerId === lobbyState?.identity?.peerId;
                            const isWhitelisted = activeGameNetwork.whitelist.includes(peer.peerId);
                            const menuOpen = openPeerMenuId === peer.peerId;
                            const actingOnPeer =
                              busyKey === `wl-${peer.peerId}` ||
                              busyKey === `kick-${peer.peerId}` ||
                              busyKey === `block-${peer.peerId}`;
                            return (
                              <div
                                key={peer.peerId}
                                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs transition-colors hover:bg-white/[0.02]"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="truncate font-medium text-white">
                                    {peer.displayName}
                                  </span>
                                  {peer.isHost && (
                                    <span className="text-[11px] font-medium text-emerald-400">
                                      Host
                                    </span>
                                  )}
                                  {isWhitelisted && (
                                    <span className="text-[11px] text-gray-300">· Whitelisted</span>
                                  )}
                                  {isSelf && <span className="text-[11px] text-gray-500">(You)</span>}
                                  <button
                                    type="button"
                                    onClick={() => copyText(`pid-${peer.peerId}`, peer.peerId)}
                                    className="font-mono text-[11px] text-gray-500 transition-colors hover:text-gray-200"
                                    title={`Peer ID: ${peer.peerId} (Click to copy)`}
                                  >
                                    {copiedKey === `pid-${peer.peerId}`
                                      ? 'Copied'
                                      : formatShortPeerTag(peer.peerId)}
                                  </button>
                                </div>

                                <div className="flex items-center gap-4 font-mono text-[11px] text-gray-400">
                                  <button
                                    type="button"
                                    onClick={() => copyText(`p-ip-${peer.peerId}`, peer.virtualIp)}
                                    className="transition-colors hover:text-white"
                                  >
                                    {copiedKey === `p-ip-${peer.peerId}` ? 'Copied' : peer.virtualIp}
                                  </button>
                                  <span className="w-10 text-right tabular-nums">
                                    {peer.pingMs != null ? `${peer.pingMs}ms` : '—'}
                                  </span>
                                  <span className="hidden sm:inline text-gray-500 tabular-nums">
                                    {formatBytes(peer.rxBytes)} / {formatBytes(peer.txBytes)}
                                  </span>

                                  {!peer.isHost && !isSelf && (
                                    <div
                                      className="relative font-sans"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <button
                                        type="button"
                                        disabled={actingOnPeer}
                                        onClick={() => setOpenPeerMenuId(menuOpen ? null : peer.peerId)}
                                        aria-label={`Manage ${peer.displayName}`}
                                        className="flex h-7 w-7 items-center justify-center text-gray-400 transition-colors hover:text-white disabled:opacity-45"
                                      >
                                        {actingOnPeer ? (
                                          <LoaderCircle size={14} className="animate-spin" />
                                        ) : (
                                          <MoreHorizontal size={16} />
                                        )}
                                      </button>
                                      <FluidMenu
                                        open={menuOpen}
                                        onSelect={(item) => {
                                          setOpenPeerMenuId(null);
                                          if (item.id === 'wl') {
                                            void runAction(
                                              `wl-${peer.peerId}`,
                                              () =>
                                                invoke(
                                                  isWhitelisted
                                                    ? 'lobbies_remove_whitelist'
                                                    : 'lobbies_add_whitelist',
                                                  {
                                                    lobbyId: activeGameNetwork.lobbyId,
                                                    peerId: peer.peerId,
                                                  },
                                                ),
                                              isWhitelisted
                                                ? 'Removed from whitelist.'
                                                : 'Added to whitelist.',
                                            );
                                          }
                                          if (item.id === 'kick') {
                                            void runAction(
                                              `kick-${peer.peerId}`,
                                              () =>
                                                invoke('lobbies_kick_peer', {
                                                  lobbyId: activeGameNetwork.lobbyId,
                                                  peerId: peer.peerId,
                                                  reason: 'Kicked by host',
                                                }),
                                              `Kicked ${peer.displayName}.`,
                                            );
                                          }
                                          if (item.id === 'block') {
                                            void runAction(
                                              `block-${peer.peerId}`,
                                              () =>
                                                invoke('lobbies_block_peer', {
                                                  lobbyId: activeGameNetwork.lobbyId,
                                                  peerId: peer.peerId,
                                                  reason: 'Blocked by host',
                                                }),
                                              `Blocked ${peer.displayName}.`,
                                            );
                                          }
                                        }}
                                        items={[
                                          {
                                            id: 'wl',
                                            label: isWhitelisted
                                              ? 'Remove from Whitelist'
                                              : 'Add to Whitelist',
                                          },
                                          { id: 'kick', label: 'Kick Player' },
                                          { id: 'block', label: 'Block Player', danger: true },
                                        ]}
                                      />
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>

                      {/* Host Controls */}
                      <section className="lg:col-span-5 space-y-2.5">
                        <h3 className="px-0.5 text-xs font-semibold text-gray-400">
                          Lobby Controls
                        </h3>
                        <div className="overflow-hidden rounded-md border border-white/[0.07] bg-[#222324] divide-y divide-white/[0.06]">
                          <div className="flex items-center justify-between px-4 py-3.5">
                            <div>
                              <div className="text-sm font-medium text-white">List in Public Lobbies</div>
                              <div className="mt-0.5 text-xs text-gray-400">
                                Turn off to delist from public lobbies without a password
                              </div>
                            </div>
                            <ToggleSwitch
                              label="List in Public Lobbies"
                              checked={activeGameNetwork.visibility === 'public'}
                              disabled={busyKey === 'vis-toggle'}
                              onChange={(checked) => {
                                if (!checked) {
                                  setPublicLobbies((curr) =>
                                    curr.filter((r) => r.lobbyId !== activeGameNetwork.lobbyId),
                                  );
                                }
                                void runAction(
                                  'vis-toggle',
                                  () =>
                                    invoke('lobbies_set_visibility', {
                                      lobbyId: activeGameNetwork.lobbyId,
                                      visibility: checked ? 'public' : 'private',
                                    }),
                                  checked
                                    ? 'Listed in public lobbies.'
                                    : 'Delisted from public lobbies.',
                                ).then(() => void fetchPublicLobbies(false));
                              }}
                            />
                          </div>

                          <div className="flex items-center justify-between px-4 py-3.5">
                            <div>
                              <div className="text-sm font-medium text-white">Lock room</div>
                              <div className="mt-0.5 text-xs text-gray-400">
                                Reject new incoming joins
                              </div>
                            </div>
                            <ToggleSwitch
                              label="Lock room"
                              checked={activeGameNetwork.lobbyInfo.locked}
                              disabled={busyKey === 'lock-toggle'}
                              onChange={(checked) =>
                                void runAction('lock-toggle', () =>
                                  invoke('lobbies_set_locked', {
                                    lobbyId: activeGameNetwork.lobbyId,
                                    locked: checked,
                                  }),
                                )
                              }
                            />
                          </div>

                          <div className="flex items-center justify-between px-4 py-3.5">
                            <div>
                              <div className="text-sm font-medium text-white">Whitelist only</div>
                              <div className="mt-0.5 text-xs text-gray-400">
                                Allow only approved Peer IDs
                              </div>
                            </div>
                            <ToggleSwitch
                              label="Whitelist only"
                              checked={activeGameNetwork.lobbyInfo.whitelistOnly}
                              disabled={busyKey === 'wl-only'}
                              onChange={(checked) =>
                                void runAction('wl-only', () =>
                                  invoke('lobbies_set_whitelist_only', {
                                    lobbyId: activeGameNetwork.lobbyId,
                                    enabled: checked,
                                  }),
                                )
                              }
                            />
                          </div>

                          <div className="space-y-2 px-4 py-3.5">
                            <div className="text-sm font-medium text-white">Password</div>
                            <div className="flex items-center gap-2">
                              <input
                                type="password"
                                value={newPasswordDraft}
                                onChange={(e) => setNewPasswordDraft(e.target.value)}
                                placeholder={
                                  activeGameNetwork.lobbyInfo.hasPassword
                                    ? 'New password'
                                    : 'Set password'
                                }
                                className={INPUT_CLASS}
                              />
                              <button
                                type="button"
                                disabled={
                                  busyKey === 'set-pw' ||
                                  (!newPasswordDraft.trim() && !activeGameNetwork.lobbyInfo.hasPassword)
                                }
                                onClick={() =>
                                  void runAction(
                                    'set-pw',
                                    () =>
                                      invoke('lobbies_set_password', {
                                        lobbyId: activeGameNetwork.lobbyId,
                                        password: newPasswordDraft.trim() ? newPasswordDraft : null,
                                      }),
                                    newPasswordDraft.trim() ? 'Password updated.' : 'Password cleared.',
                                  ).then((res) => {
                                    if (res) {
                                      setNewPasswordDraft('');
                                      void fetchPublicLobbies(false);
                                    }
                                  })
                                }
                                className={BTN_SECONDARY}
                              >
                                {busyKey === 'set-pw'
                                  ? 'Saving...'
                                  : newPasswordDraft.trim()
                                    ? 'Apply'
                                    : 'Clear'}
                              </button>
                            </div>
                          </div>

                          <div className="space-y-2.5 px-4 py-3.5">
                            <div className="text-sm font-medium text-white">Whitelist</div>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={whitelistInput}
                                onChange={(e) => setWhitelistInput(e.target.value)}
                                placeholder="pb_..."
                                className={`${INPUT_CLASS} font-mono`}
                              />
                              <button
                                type="button"
                                disabled={busyKey === 'wl-add' || !whitelistInput.trim()}
                                onClick={() => {
                                  if (!whitelistInput.trim()) return;
                                  void runAction(
                                    'wl-add',
                                    () =>
                                      invoke('lobbies_add_whitelist', {
                                        lobbyId: activeGameNetwork.lobbyId,
                                        peerId: whitelistInput.trim(),
                                      }),
                                    'Added to whitelist.',
                                  ).then((res) => {
                                    if (res) setWhitelistInput('');
                                  });
                                }}
                                className={BTN_SECONDARY}
                              >
                                {busyKey === 'wl-add' ? 'Adding...' : 'Add'}
                              </button>
                            </div>
                            {activeGameNetwork.whitelist.length > 0 && (
                              <div className="space-y-1.5 pt-1">
                                {activeGameNetwork.whitelist.map((pid) => (
                                  <div
                                    key={pid}
                                    className="flex items-center justify-between gap-2 text-xs"
                                  >
                                    <span className="truncate font-mono text-[11px] text-gray-300">
                                      {pid}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={busyKey === `wl-rm-${pid}`}
                                      onClick={() =>
                                        void runAction(`wl-rm-${pid}`, () =>
                                          invoke('lobbies_remove_whitelist', {
                                            lobbyId: activeGameNetwork.lobbyId,
                                            peerId: pid,
                                          }),
                                        )
                                      }
                                      className="text-xs text-gray-400 transition-colors hover:text-white disabled:opacity-45"
                                    >
                                      {busyKey === `wl-rm-${pid}` ? 'Removing...' : 'Remove'}
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {activeGameNetwork.blocklist.length > 0 && (
                            <div className="space-y-2 px-4 py-3.5">
                              <div className="text-sm font-medium text-white">Blocked Players</div>
                              <div className="space-y-2">
                                {activeGameNetwork.blocklist.map((entry) => (
                                  <div
                                    key={entry.peerId}
                                    className="flex items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="min-w-0">
                                      <div className="truncate text-gray-200">{entry.displayName}</div>
                                      <div className="truncate font-mono text-[11px] text-gray-500">
                                        {entry.peerId}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={busyKey === `unblock-${entry.peerId}`}
                                      onClick={() =>
                                        void runAction(
                                          `unblock-${entry.peerId}`,
                                          () =>
                                            invoke('lobbies_unblock_peer', {
                                              lobbyId: activeGameNetwork.lobbyId,
                                              peerId: entry.peerId,
                                            }),
                                          `Unblocked ${entry.displayName}.`,
                                        )
                                      }
                                      className={BTN_SECONDARY}
                                    >
                                      {busyKey === `unblock-${entry.peerId}` ? 'Unblocking...' : 'Unblock'}
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </section>
                    </div>
                  ) : (
                    /* Normal Guest Connected View: Pure Player List */
                    <section className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                        <h3 className="text-xs font-semibold text-gray-400">
                          Players in Lobby ({activeGameNetwork.peers.length})
                        </h3>
                        {activeGameNetwork.peers.length > 6 && (
                          <input
                            type="text"
                            value={peerFilter}
                            onChange={(e) => setPeerFilter(e.target.value)}
                            placeholder="Filter players or IPs…"
                            className="h-7 w-44 rounded-md border border-white/10 bg-[#1c1d1e] px-2.5 text-[11px] text-gray-200 outline-none focus:border-white/25 placeholder:text-gray-500"
                          />
                        )}
                      </div>
                      <div className="rounded-md border border-white/[0.07] bg-[#222324] divide-y divide-white/[0.06]">
                        {activeGameNetwork.peers
                          .filter((peer) => {
                            const pq = peerFilter.trim().toLowerCase();
                            if (!pq) return true;
                            return (
                              peer.displayName.toLowerCase().includes(pq) ||
                              peer.peerId.toLowerCase().includes(pq) ||
                              peer.virtualIp.toLowerCase().includes(pq)
                            );
                          })
                          .map((peer) => {
                          const isSelf = peer.peerId === lobbyState?.identity?.peerId;
                          return (
                            <div
                              key={peer.peerId}
                              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs transition-colors hover:bg-white/[0.02]"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="truncate font-medium text-white">
                                  {peer.displayName}
                                </span>
                                {peer.isHost && (
                                  <span className="text-[11px] font-medium text-emerald-400">
                                    Host
                                  </span>
                                )}
                                {isSelf && <span className="text-[11px] text-gray-500">(You)</span>}
                                <button
                                  type="button"
                                  onClick={() => copyText(`pid-${peer.peerId}`, peer.peerId)}
                                  className="font-mono text-[11px] text-gray-500 transition-colors hover:text-gray-200"
                                  title={`Peer ID: ${peer.peerId} (Click to copy)`}
                                >
                                  {copiedKey === `pid-${peer.peerId}`
                                    ? 'Copied'
                                    : formatShortPeerTag(peer.peerId)}
                                </button>
                              </div>

                              <div className="flex items-center gap-4 font-mono text-[11px] text-gray-400">
                                <button
                                  type="button"
                                  onClick={() => copyText(`p-ip-${peer.peerId}`, peer.virtualIp)}
                                  className="transition-colors hover:text-white"
                                >
                                  {copiedKey === `p-ip-${peer.peerId}` ? 'Copied' : peer.virtualIp}
                                </button>
                                <span className="w-10 text-right tabular-nums">
                                  {peer.pingMs != null ? `${peer.pingMs}ms` : '—'}
                                </span>
                                <span className="hidden sm:inline text-gray-500 tabular-nums">
                                  {formatBytes(peer.rxBytes)} / {formatBytes(peer.txBytes)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </div>
            </div>
          )}
        </div>
      </div>

      {/* Host Lobby Modal */}
      <FrostedDialog
        open={hostModalOpen}
        onClose={() => {
          setHostModalOpen(false);
          setErrorMsg('');
        }}
        title="Host Lobby"
        subtitle="Launch a public room listed for other players or a private room shared by ID."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const target = gamesById.get(Number(hostModalAppId)) || eligibleGames[0];
            void hostForGame(target, () => {
              setHostModalOpen(false);
            });
          }}
          className="space-y-4"
        >
          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-gray-300">Game</label>
            <div className="relative">
              <select
                value={hostModalAppId}
                onChange={(e) => setHostModalAppId(Number(e.target.value))}
                className="h-8 w-full appearance-none rounded-lg border border-white/10 bg-[#2b2c2d] pl-3 pr-8 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30"
              >
                {eligibleGames.map((g) => (
                  <option key={g.appId} value={g.appId}>
                    {g.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={13}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400"
              />
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-300">Visibility</span>
            <div className="inline-flex rounded-lg border border-white/10 bg-[#1c1d1e] p-0.5">
              {[
                { id: 'public', label: 'Public' },
                { id: 'private', label: 'Private' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setHostVisibility(opt.id)}
                  className={`rounded-md px-3 py-1 text-xs transition-colors ${
                    hostVisibility === opt.id
                      ? 'bg-[#2b2c2d] font-medium text-white'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-gray-300">Room Name</label>
              <input
                type="text"
                value={hostRoomName}
                onChange={(e) => setHostRoomName(e.target.value)}
                placeholder="Co-op Room"
                className={INPUT_CLASS}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-gray-300">Password (Optional)</label>
              <input
                type="password"
                value={hostPassword}
                onChange={(e) => setHostPassword(e.target.value)}
                placeholder="Open if empty"
                className={INPUT_CLASS}
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-gray-300">Mode</span>
            <div className="inline-flex rounded-md border border-white/10 bg-[#1c1d1e] p-0.5">
              {MODE_TAG_PRESETS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setHostModeTag(tag)}
                  className={`rounded px-2.5 py-1 text-[11px] transition-colors ${
                    hostModeTag === tag
                      ? 'bg-[#2b2c2d] font-medium text-white'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-gray-300">Max Players</span>
            <div className="inline-flex rounded-md border border-white/10 bg-[#1c1d1e] p-0.5">
              {MAX_PLAYER_PRESETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setHostMaxPlayers(n)}
                  className={`min-w-[1.9rem] rounded px-2 py-1 text-[11px] transition-colors ${
                    hostMaxPlayers === n
                      ? 'bg-[#2b2c2d] font-medium text-white'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-white/[0.06] pt-3">
            <span className="text-xs font-medium text-gray-300">Whitelist only</span>
            <ToggleSwitch
              label="Whitelist only"
              checked={hostWhitelistOnly}
              onChange={setHostWhitelistOnly}
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setHostModalOpen(false)}
              className="px-3 py-1.5 text-sm font-medium text-gray-400 transition-colors hover:text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyKey === 'save-draft'}
              onClick={() => {
                const target = gamesById.get(Number(hostModalAppId)) || eligibleGames[0];
                void handleSaveRoomDraft(target);
              }}
              className={`${BTN_SECONDARY} gap-1.5`}
            >
              {busyKey === 'save-draft' ? <LoaderCircle size={12} className="animate-spin" /> : null}
              <span>{busyKey === 'save-draft' ? 'Saving...' : 'Save Preset'}</span>
            </button>
            <button type="submit" disabled={busyKey === 'host'} className={`${BTN_PRIMARY} gap-1.5`}>
              {busyKey === 'host' ? <LoaderCircle size={12} className="animate-spin" /> : null}
              <span>
                {busyKey === 'host'
                  ? 'Starting...'
                  : hostVisibility === 'public'
                    ? 'Start Public Lobby'
                    : 'Start Private Lobby'}
              </span>
            </button>
          </div>
        </form>
      </FrostedDialog>

      {/* Join Private Lobby Modal */}
      <FrostedDialog
        open={joinModalOpen}
        onClose={() => {
          setJoinModalOpen(false);
          setErrorMsg('');
        }}
        title="Join Private Lobby"
        subtitle="Enter a Lobby ID (ds-...) or pb1: invite code along with the password if set."
      >
        <form onSubmit={handleJoinSubmit} className="space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-gray-300">
              Lobby ID or Invite Code
            </label>
            <input
              type="text"
              value={joinInvite}
              onChange={(e) => setJoinInvite(e.target.value)}
              placeholder="ds-... or pb1:..."
              autoFocus
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-gray-300">Password (Optional)</label>
            <input
              type="password"
              value={joinPassword}
              onChange={(e) => setJoinPassword(e.target.value)}
              placeholder="Required only if password-protected"
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setJoinModalOpen(false)}
              className="px-3 py-1.5 text-sm font-medium text-gray-400 transition-colors hover:text-white"
            >
              Cancel
            </button>
            <button type="submit" disabled={busyKey === 'join'} className={`${BTN_PRIMARY} gap-1.5`}>
              {busyKey === 'join' ? <LoaderCircle size={12} className="animate-spin" /> : null}
              <span>{busyKey === 'join' ? 'Connecting...' : 'Join Lobby'}</span>
            </button>
          </div>
        </form>
      </FrostedDialog>

      {/* Password Prompt for Public Password-Protected Lobby */}
      <FrostedDialog
        open={Boolean(passwordPromptLobby)}
        onClose={() => {
          setPasswordPromptLobby(null);
          setPromptPassword('');
          setErrorMsg('');
        }}
        title={passwordPromptLobby?.name || 'Enter Password'}
        subtitle={
          passwordPromptLobby
            ? `${passwordPromptLobby.gameTitle} · Hosted by ${passwordPromptLobby.hostName}`
            : ''
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!passwordPromptLobby) return;
            void connectWithTicketOrId(
              passwordPromptLobby.inviteTicket || passwordPromptLobby.lobbyId,
              promptPassword,
              Number(passwordPromptLobby.appId),
              `join-pub-${passwordPromptLobby.lobbyId}`,
            );
          }}
          className="space-y-4"
        >
          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-gray-300">Lobby Password</label>
            <input
              type="password"
              value={promptPassword}
              onChange={(e) => setPromptPassword(e.target.value)}
              placeholder="Enter password to connect"
              autoFocus
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setPasswordPromptLobby(null);
                setPromptPassword('');
              }}
              className="px-3 py-1.5 text-sm font-medium text-gray-400 transition-colors hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey === `join-pub-${passwordPromptLobby?.lobbyId}`}
              className={`${BTN_PRIMARY} gap-1.5`}
            >
              {busyKey === `join-pub-${passwordPromptLobby?.lobbyId}` ? (
                <LoaderCircle size={12} className="animate-spin" />
              ) : null}
              <span>
                {busyKey === `join-pub-${passwordPromptLobby?.lobbyId}` ? 'Connecting...' : 'Connect'}
              </span>
            </button>
          </div>
        </form>
      </FrostedDialog>

      {/* Goldberg LAN Configuration Modal */}
      <FrostedDialog
        open={Boolean(gbModalGame)}
        onClose={() => {
          setGbModalGame(null);
          setErrorMsg('');
        }}
        title="Goldberg LAN Settings"
        subtitle={
          gbModalGame
            ? `Broadcast routing in custom_broadcasts.txt syncs automatically for ${gbModalGame.name}.`
            : ''
        }
      >
        <form onSubmit={handleSaveGoldbergPrefs} className="space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-gray-300">In-Game Nickname</label>
            <input
              type="text"
              value={gbNickDraft}
              onChange={(e) => setGbNickDraft(e.target.value)}
              placeholder="DeadStream Player"
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-gray-300">LAN Listen Port</label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={gbPortDraft}
              onChange={(e) => setGbPortDraft(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setGbModalGame(null)}
              className="px-3 py-1.5 text-sm font-medium text-gray-400 transition-colors hover:text-white"
            >
              Cancel
            </button>
            <button type="submit" disabled={busyKey === 'save-gb-prefs'} className={`${BTN_PRIMARY} gap-1.5`}>
              {busyKey === 'save-gb-prefs' ? <LoaderCircle size={12} className="animate-spin" /> : null}
              <span>{busyKey === 'save-gb-prefs' ? 'Saving...' : 'Save Settings'}</span>
            </button>
          </div>
        </form>
      </FrostedDialog>

      {toasts.length > 0 &&
        createPortal(
          <div className="pointer-events-none fixed bottom-5 right-5 z-[95] flex max-w-sm flex-col items-end gap-2">
            {toasts.map((toast) => (
              <div
                key={toast.id}
                role={toast.tone === 'error' ? 'alert' : 'status'}
                className={`pointer-events-auto flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-xl transition-all duration-200 ${
                  toast.tone === 'error'
                    ? 'border-red-400/25 bg-[#251819]/95 text-red-100'
                    : 'border-white/10 bg-[#1e1f21]/95 text-gray-100'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    toast.tone === 'error' ? 'bg-red-400' : 'bg-emerald-400'
                  }`}
                />
                <span className="break-words leading-snug">{toast.message}</span>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="Dismiss notification"
                  className="ml-1 shrink-0 text-gray-400 transition-colors hover:text-white"
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}

      <OverlayScrollbar {...overlayScrollbar} />
    </div>
  );
}
