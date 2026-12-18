import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowLeft,
  Ban,
  Bookmark,
  Check,
  Copy,
  LoaderCircle,
  MoreHorizontal,
  MoreVertical,
  Play,
  RefreshCw,
  Search,
  UserX,
  X,
} from 'lucide-react';
import { OverlayScrollbar, useOverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { SteamArtworkImage, useSteamArtwork } from '../lib/gameMedia';
import { bindInert } from '../lib/dom';
import { typeClass } from '../components/ui/Button';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { CleanSelect } from '../components/ui/CleanSelect';
import { DialogShell } from '../components/modals/DialogShell';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../fluidHover.jsx';

const MAX_PLAYER_PRESETS = [2, 4, 8, 12, 16];

const INPUT_CLASS =
  'w-full h-8 bg-[#202123] text-zinc-100 placeholder:text-zinc-500 text-[13.5px] font-normal px-3.5 rounded-md border border-white/[0.08] focus:outline-none focus:border-zinc-500 transition-colors';

const BTN_PRIMARY =
  'inline-flex h-8 items-center justify-center px-3.5 text-[13px] font-normal bg-white text-zinc-950 hover:bg-zinc-200 active:scale-[0.98] rounded-md transition-all cursor-pointer shadow-sm disabled:pointer-events-none disabled:opacity-45 whitespace-nowrap';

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

const MenuItemRow = ({ item, index, open, registerItem, onSelect }) => {
  const rowRef = useRef(null);
  useRegisterFluidHoverItem(registerItem, index, rowRef);

  return (
    <button
      ref={rowRef}
      type="button"
      tabIndex={open ? 0 : -1}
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

  useEffect(() => {
    if (!open) hover.hide();
  }, [open, hover.hide]);

  return (
    <div
      data-open={open}
      aria-hidden={!open}
      ref={bindInert(!open)}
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
            open={open}
            registerItem={hover.registerItem}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
};

const FrostedDialog = ({ open, onClose, title, subtitle, children }) => (
  <DialogShell
    open={open}
    onDismiss={onClose}
    className="w-full max-w-[440px] overflow-visible rounded-md border border-white/[0.1] bg-[#2B2C2E] p-0 shadow-[0_24px_80px_-12px_rgba(0,0,0,0.85)]"
  >
    <div className="flex items-start justify-between px-6 pt-6 pb-5">
      <div className="min-w-0">
        <h2 className="text-[18px] font-normal tracking-tight text-white leading-snug">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-0.5 text-[13px] font-normal text-zinc-400">{subtitle}</p>
        )}
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close modal"
        className="p-1.5 -mr-1.5 -mt-1 text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
      >
        <X size={16} />
      </button>
    </div>
    <div className="px-6 pb-6">{children}</div>
  </DialogShell>
);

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
      onClick={() => {
        if (disabled || busy) return;
        onCardClick?.();
      }}
      className={`group relative min-w-0 rounded-sm bg-[#1b1b1b] shadow-xl hover:z-20 focus-within:z-40 ${
        onCardClick && !disabled && !busy ? 'cursor-pointer' : ''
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
  steamScanStatus = 'ready',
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

  const [busyKeys, setBusyKeys] = useState(() => new Set());
  const busyKeysRef = useRef(busyKeys);
  busyKeysRef.current = busyKeys;
  const isBusy = useCallback((key) => busyKeys.has(key), [busyKeys]);
  const [copiedKey, setCopiedKey] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [toasts, setToasts] = useState([]);
  const toastTimersRef = useRef(new Map());
  const copyTimerRef = useRef(null);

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

  const installedIdSet = useMemo(() => new Set(installedIdsList), [installedIdsList]);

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
  const snapshotSeqRef = useRef(0);
  const publicSeqRef = useRef(0);
  const scanSeqRef = useRef(0);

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
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const installedIdsKey = installedIdsList.join(',');
  const scanCandidatesSignature = useMemo(
    () =>
      scanCandidates
        .map((c) => `${c.appId}:${c.name || ''}:${c.customTargetFolder || ''}`)
        .join('|'),
    [scanCandidates],
  );
  installedIdsListRef.current = installedIdsList;
  scanCandidatesRef.current = scanCandidates;

  const loadSnapshot = useCallback(async () => {
    const seq = ++snapshotSeqRef.current;
    try {
      const snap = await invoke('lobbies_get_state');
      if (seq !== snapshotSeqRef.current) return;
      lastSnapErrRef.current = '';
      setLobbyState(snap);
    } catch (e) {
      if (seq !== snapshotSeqRef.current) return;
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
      const seq = ++publicSeqRef.current;
      if (ids.length === 0) {
        setPublicLobbies([]);
        setPublicError('');
        if (showSpinner) setLoadingPublic(false);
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
        if (seq !== publicSeqRef.current) return;
        setPublicLobbies(Array.isArray(list) ? list : []);
        setPublicError('');
      } catch (e) {
        if (seq !== publicSeqRef.current) return;
        setPublicError(typeof e === 'string' ? e : String(e));
      } finally {
        if (seq === publicSeqRef.current && showSpinner) setLoadingPublic(false);
      }
    },
    [installedIdsKey, backendApiUrl],
  );

  const runScan = useCallback(
    async (forceRefresh = false) => {
      const cands = scanCandidatesRef.current;
      const seq = ++scanSeqRef.current;
      if (cands.length === 0) {
        setEligibleGames([]);
        setScanningGames(false);
        return;
      }
      setScanningGames(true);
      try {
        const res = await invoke('lobbies_scan_eligible_games', {
          candidates: cands,
          steamFolder,
          forceRefresh,
        });
        if (seq !== scanSeqRef.current) return;
        setEligibleGames(Array.isArray(res) ? res : []);
      } catch (e) {
        if (seq !== scanSeqRef.current) return;
        pushToast(String(e), 'error');
      } finally {
        if (seq === scanSeqRef.current) setScanningGames(false);
      }
    },
    [scanCandidatesSignature, steamFolder, pushToast],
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

    for (const room of all) {
      if (seenIds.has(room.lobbyId)) continue;
      if (!installedIdSet.has(Number(room.appId))) continue;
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
  }, [activeNetworks, lobbyState?.recentRooms, searchQuery, installedIdSet]);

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

  useEffect(() => {
    if (!openPeerMenuId) return;
    const stillPresent = activeGameNetwork?.peers?.some((p) => p.peerId === openPeerMenuId);
    if (!stillPresent) setOpenPeerMenuId(null);
  }, [openPeerMenuId, activeGameNetwork?.peers]);

  const openGoldbergModalFor = (game) => {
    if (!game) return;
    setErrorMsg('');
    setGbNickDraft(game.goldbergNickname || lobbyState?.identity?.displayName || 'DeadStream Player');
    setGbPortDraft(String(game.listenPort || 4788));
    setGbModalGame(game);
  };

  const copyText = async (key, value) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedKey((curr) => (curr === key ? '' : curr));
      }, 1400);
    } catch {
      pushToast('Clipboard unavailable.', 'error');
    }
  };

  const runAction = async (key, fn, okMessage = '', onError = null) => {
    if (busyKeysRef.current.has(key)) return null;
    busyKeysRef.current.add(key);
    setBusyKeys((curr) => {
      const next = new Set(curr);
      next.add(key);
      return next;
    });
    setErrorMsg('');
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'networks' in res) {
        snapshotSeqRef.current += 1;
        setLobbyState(res);
      }
      if (okMessage) {
        pushToast(okMessage, 'success');
      }
      return res === undefined || res === null ? true : res;
    } catch (e) {
      const msg = typeof e === 'string' ? e : String(e);
      if (onError?.(msg) === true) {
        return null;
      }
      if (hasModalErrorScopeRef.current) {
        setErrorMsg(msg);
      } else {
        pushToast(msg, 'error');
      }
      return null;
    } finally {
      busyKeysRef.current.delete(key);
      setBusyKeys((curr) => {
        if (!curr.has(key)) return curr;
        const next = new Set(curr);
        next.delete(key);
        return next;
      });
    }
  };

  const handleApplyGoldberg = async (targetGame = activeManageGame) => {
    if (!targetGame) return;
    const ok = await runAction(
      `apply-goldberg-${targetGame.appId}`,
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
          modeTag: 'LAN',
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

  const connectWithTicketOrId = async (
    codeOrId,
    password,
    expectedAppId,
    busyTag,
    promptFallbackMeta = null,
  ) => {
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
    const hasPw = Boolean(password && password.trim());
    const res = await runAction(
      busyTag,
      () =>
        invoke('lobbies_join_room', {
          inviteCode: codeOrId.trim(),
          password: hasPw ? password : null,
          expectedAppId: expectedAppId ? Number(expectedAppId) : null,
          steamFolder,
          customTargetFolder: target?.customTargetFolder || null,
          backendUrl: backendApiUrl || null,
        }),
      'Connected to lobby.',
      !hasPw && promptFallbackMeta
        ? (msg) => {
            if (/password\s+required|invalid\s+password|incorrect\s+lobby\s+password/i.test(msg)) {
              setErrorMsg('');
              setPromptPassword('');
              setPasswordPromptLobby({
                ...promptFallbackMeta,
                hasPassword: true,
              });
              return true;
            }
            return false;
          }
        : null,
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
      setErrorMsg('Enter a Room ID or pb1: invite code.');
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

  const rehostSavedOrRecent = (room, passwordOverride = null) => {
    const game = gamesById.get(Number(room.appId));
    return runAction(
      `lobby-op-${room.lobbyId}`,
      () =>
        invoke('lobbies_host_room', {
          appId: room.appId,
          gameTitle: room.gameTitle,
          name: room.name,
          password: passwordOverride && passwordOverride.trim() ? passwordOverride : null,
          maxPlayers: room.maxPlayers || 8,
          whitelistOnly: Boolean(room.whitelistOnly),
          visibility: room.visibility || 'public',
          modeTag: room.modeTag || 'LAN',
          lobbyId: room.lobbyId,
          steamFolder,
          customTargetFolder: game?.customTargetFolder || null,
          backendUrl: backendApiUrl || null,
        }),
      'Lobby is live.',
    ).then((res) => {
      if (res) {
        setPasswordPromptLobby(null);
        setPromptPassword('');
        void fetchPublicLobbies(false);
      }
      return res;
    });
  };

  const handleSavedOrRecentTrigger = (room) => {
    const live = activeByLobbyId.get(room.lobbyId);
    if (live) {
      setSelectedLobbyId(live.lobbyId);
      return;
    }
    if (room.role === 'host') {
      if (room.hasPassword) {
        setErrorMsg('');
        setPromptPassword('');
        setPasswordPromptLobby({
          lobbyId: room.lobbyId,
          appId: room.appId,
          gameTitle: room.gameTitle,
          name: room.name,
          maxPlayers: room.maxPlayers || 8,
          whitelistOnly: Boolean(room.whitelistOnly),
          visibility: room.visibility || 'public',
          modeTag: room.modeTag || 'LAN',
          role: 'host',
          hasPassword: true,
        });
        return;
      }
      void rehostSavedOrRecent(room, null);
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
      `lobby-op-${room.lobbyId}`,
      {
        lobbyId: targetCode,
        name: room.name || room.gameTitle || 'Private Lobby',
        gameTitle: room.gameTitle || '',
        appId: Number(room.appId) || 0,
      },
    );
  };

  const handleStopOrLeaveRoom = async (lobbyId, isHost, busyTag = 'leave') => {
    const res = await runAction(
      busyTag,
      () => invoke('lobbies_leave_room', { lobbyId }),
      isHost ? 'Lobby closed.' : 'Disconnected.',
    );
    if (!res) return false;
    if (isHost) {
      setPublicLobbies((curr) => curr.filter((r) => r.lobbyId !== lobbyId));
    }
    if (selectedLobbyId === lobbyId) {
      setSelectedLobbyId(null);
    }
    void fetchPublicLobbies(false);
    return true;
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

  const renderDriverBanner = () =>
    needsDriverBanner && (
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
            disabled={isBusy('dl-wintun')}
            onClick={() =>
              void runAction(
                'dl-wintun',
                () => invoke('lobbies_download_wintun'),
                'Wintun installed.',
              )
            }
            className="inline-flex items-center gap-1.5 font-normal text-gray-200 transition-colors hover:text-white disabled:opacity-45"
          >
            {isBusy('dl-wintun') && <LoaderCircle size={12} className="animate-spin" />}
            <span>{isBusy('dl-wintun') ? 'Installing...' : 'Install Wintun'}</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={isBusy('admin')}
            onClick={() => void runAction('admin', () => invoke('lobbies_relaunch_as_admin'))}
            className="inline-flex items-center gap-1.5 font-normal text-gray-200 transition-colors hover:text-white disabled:opacity-45"
          >
            {isBusy('admin') && <LoaderCircle size={12} className="animate-spin" />}
            <span>{isBusy('admin') ? 'Restarting...' : 'Restart as Admin'}</span>
          </button>
        )}
      </div>
    );

  const renderPlayersSection = (isHostView) => {
    const pq = peerFilter.trim().toLowerCase();
    const filteredPeers = activeGameNetwork.peers.filter((peer) => {
      if (!pq) return true;
      return (
        peer.displayName.toLowerCase().includes(pq) ||
        peer.peerId.toLowerCase().includes(pq) ||
        peer.virtualIp.toLowerCase().includes(pq)
      );
    });

    const runPeerModeration = (actionId, peer, isWhitelisted) => {
      if (actionId === 'wl') {
        void runAction(
          `wl-${peer.peerId}`,
          () =>
            invoke(
              isWhitelisted ? 'lobbies_remove_whitelist' : 'lobbies_add_whitelist',
              { lobbyId: activeGameNetwork.lobbyId, peerId: peer.peerId },
            ),
          isWhitelisted ? 'Removed from whitelist.' : 'Added to whitelist.',
        );
        return;
      }
      const isBlock = actionId === 'block';
      void runAction(
        `${actionId}-${peer.peerId}`,
        () =>
          invoke(isBlock ? 'lobbies_block_peer' : 'lobbies_kick_peer', {
            lobbyId: activeGameNetwork.lobbyId,
            peerId: peer.peerId,
            reason: isBlock ? 'Blocked by host' : 'Kicked by host',
          }),
        isBlock
          ? `Blocked ${peer.displayName} (added to blacklist).`
          : `Kicked ${peer.displayName} (can rejoin).`,
      );
    };

    return (
      <section className={isHostView ? 'lg:col-span-7' : 'max-w-4xl'}>
        <div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
          <h2 className="text-xs font-medium text-gray-400">
            Players ({activeGameNetwork.peers.length})
          </h2>
          {activeGameNetwork.peers.length > 6 && (
            <input
              type="text"
              value={peerFilter}
              onChange={(e) => setPeerFilter(e.target.value)}
              placeholder="Filter players…"
              className="h-7 w-40 rounded-md border border-white/10 bg-[#1c1d1e] px-2.5 text-xs text-white outline-none transition-colors focus:border-white/25 placeholder:text-gray-500"
            />
          )}
        </div>

        <div className="rounded-lg border border-white/[0.07] bg-[#222324]">
          <div className="flex items-center justify-between gap-4 rounded-t-lg border-b border-white/[0.06] bg-white/[0.025] px-4 py-2.5 text-xs font-medium text-gray-400">
            <span>Player</span>
            {isHostView && <span>Actions</span>}
          </div>

          <div className="divide-y divide-white/[0.06]">
            {filteredPeers.length === 0 ? (
              <div className="rounded-b-lg px-4 py-6 text-center text-xs text-gray-500">
                No players match &ldquo;{peerFilter}&rdquo;.
              </div>
            ) : (
              filteredPeers.map((peer) => {
                const isSelf = peer.peerId === lobbyState?.identity?.peerId;
                const isWhitelisted =
                  isHostView && activeGameNetwork.whitelist.includes(peer.peerId);
                const menuOpen = openPeerMenuId === peer.peerId;
                const actingOnPeer =
                  isHostView &&
                  (isBusy(`wl-${peer.peerId}`) ||
                    isBusy(`kick-${peer.peerId}`) ||
                    isBusy(`block-${peer.peerId}`));
                return (
                  <div
                    key={peer.peerId}
                    className="group relative flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/[0.025] last:rounded-b-lg"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate text-sm font-normal text-white">
                          {peer.displayName}
                        </span>
                        {peer.isHost && <span className="text-xs text-emerald-400">Host</span>}
                        {isWhitelisted && <span className="text-xs text-gray-400">Whitelisted</span>}
                        {isSelf && <span className="text-xs text-gray-500">You</span>}
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[11px] text-gray-400">
                        <button
                          type="button"
                          onClick={() => copyText(`p-ip-${peer.peerId}`, peer.virtualIp)}
                          className="transition-colors hover:text-white"
                          title="Copy virtual IP"
                        >
                          {copiedKey === `p-ip-${peer.peerId}` ? 'Copied' : peer.virtualIp}
                        </button>
                        <span className="text-gray-600">&middot;</span>
                        <button
                          type="button"
                          onClick={() => copyText(`pid-${peer.peerId}`, peer.peerId)}
                          className="text-gray-500 transition-colors hover:text-gray-200"
                          title={`Peer ID: ${peer.peerId} (Click to copy)`}
                        >
                          {copiedKey === `pid-${peer.peerId}`
                            ? 'Copied'
                            : formatShortPeerTag(peer.peerId)}
                        </button>
                        {!peer.isHost && peer.pingMs != null && (
                          <>
                            <span className="text-gray-600">&middot;</span>
                            <span className="tabular-nums text-gray-400">{peer.pingMs}ms</span>
                          </>
                        )}
                      </div>
                    </div>

                    {isHostView && !peer.isHost && !isSelf && (
                      <div
                        className="relative flex shrink-0 items-center gap-1 font-sans"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={actingOnPeer}
                          onClick={() => runPeerModeration('kick', peer, isWhitelisted)}
                          title="Kick player (can rejoin)"
                          aria-label={`Kick ${peer.displayName}`}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-45"
                        >
                          {isBusy(`kick-${peer.peerId}`) ? (
                            <LoaderCircle size={14} className="animate-spin" />
                          ) : (
                            <UserX size={14} />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={actingOnPeer}
                          onClick={() => runPeerModeration('block', peer, isWhitelisted)}
                          title="Block player (add to blacklist)"
                          aria-label={`Block ${peer.displayName}`}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-red-500/15 hover:text-red-400 disabled:opacity-45"
                        >
                          {isBusy(`block-${peer.peerId}`) ? (
                            <LoaderCircle size={14} className="animate-spin" />
                          ) : (
                            <Ban size={14} />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={actingOnPeer}
                          onClick={() => {
                            setHeroMenuOpen(false);
                            setOpenCardMenuKey(null);
                            setOpenPeerMenuId(menuOpen ? null : peer.peerId);
                          }}
                          aria-label={`Manage ${peer.displayName}`}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-45"
                        >
                          {isBusy(`wl-${peer.peerId}`) ? (
                            <LoaderCircle size={14} className="animate-spin" />
                          ) : (
                            <MoreVertical size={15} />
                          )}
                        </button>
                        <FluidMenu
                          open={menuOpen}
                          onSelect={(item) => {
                            setOpenPeerMenuId(null);
                            runPeerModeration(item.id, peer, isWhitelisted);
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
                );
              })
            )}
          </div>
        </div>
      </section>
    );
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616] text-gray-300 select-none">
      <div
        ref={pageScrollRef}
        className="h-full overflow-y-auto overscroll-y-none px-4 pb-12 pt-14 sm:px-6 sm:pt-16 lg:px-12"
      >
        <div className={`mx-auto max-w-[1400px] pb-20 ${activeGameNetwork ? 'space-y-6' : 'space-y-8'}`}>
          {!activeGameNetwork && (
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-6">
              <div className="min-w-0">
                <h1 className={`${typeClass('display')} text-white tracking-tight`}>Lobbies</h1>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-400">
                  <span>
                    {eligibleGames.length} LAN {eligibleGames.length === 1 ? 'game' : 'games'} ·{' '}
                    {publicLobbies.length} public {publicLobbies.length === 1 ? 'lobby' : 'lobbies'}
                  </span>
                </div>
              </div>

              <div className="ml-auto flex flex-wrap sm:flex-nowrap items-center gap-2 max-w-full">
                <button
                  type="button"
                  disabled={scanningGames || loadingPublic}
                  onClick={() => {
                    void runScan(true);
                    void fetchPublicLobbies(true);
                  }}
                  aria-label="Refresh lobbies and games"
                  title="Refresh lobbies & games"
                  className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.08] text-gray-300 backdrop-blur-md transition-colors hover:border-white/20 hover:bg-white/[0.14] hover:text-white active:scale-95 disabled:opacity-45"
                >
                  <RefreshCw
                    size={14}
                    className={scanningGames || loadingPublic ? 'animate-spin' : ''}
                  />
                </button>
                <div className="w-44 sm:w-[13.5rem] min-w-0">
                  <div className="flex h-8 items-center gap-2 rounded-full bg-white/[0.11] px-3 text-gray-400 backdrop-blur-md focus-within:ring-1 focus-within:ring-white/20">
                    <Search size={14} className="flex-shrink-0" aria-hidden="true" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search..."
                      className="min-w-0 flex-1 bg-transparent text-[13px] text-white outline-none placeholder:text-gray-300/75"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="flex h-4 w-4 flex-shrink-0 items-center justify-center text-gray-400 hover:text-white"
                      >
                        <X size={13} />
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
                  className="inline-flex h-8 items-center justify-center rounded-md bg-white/10 px-3.5 text-[13px] font-normal text-white transition-[color,background-color,transform] duration-150 hover:bg-white/20 active:scale-95 whitespace-nowrap"
                >
                  Join Private
                </button>
                <button
                  type="button"
                  disabled={eligibleGames.length === 0}
                  onClick={() => openHostModalFor()}
                  className="inline-flex h-8 items-center justify-center rounded-md bg-white px-3.5 text-[13px] font-normal text-black transition-[color,background-color,transform] duration-150 hover:bg-gray-200 active:scale-95 disabled:opacity-45 whitespace-nowrap"
                >
                  Host Lobby
                </button>
              </div>
            </div>
          )}

          {!activeGameNetwork && renderDriverBanner()}

          {!activeGameNetwork ? (
            <div className="space-y-9">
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
                      const savingBusy = isBusy(`lobby-op-${room.lobbyId}`);

                      const statusSubtext = live
                        ? `${room.gameTitle} · ${live.peers.length}/${live.lobbyInfo.maxPlayers}`
                        : pub
                          ? `${room.gameTitle} · ${pub.playerCount}/${pub.maxPlayers}`
                          : `${room.gameTitle} · Off`;

                      const handleCoverAction = (e) => {
                        e?.stopPropagation();
                        if (savingBusy) return;
                        handleSavedOrRecentTrigger(room);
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
                                disabled={savingBusy}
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
                                    : savingBusy
                                      ? 'bg-white/15 text-white opacity-100'
                                      : 'bg-white/10 hover:bg-white/15 text-white md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'
                                }`}
                              >
                                {savingBusy ? (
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
                                onClick={() => {
                                  setHeroMenuOpen(false);
                                  setOpenPeerMenuId(null);
                                  setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey);
                                }}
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
                                      `lobby-op-${room.lobbyId}`,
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
                                        const stopped = await handleStopOrLeaveRoom(
                                          room.lobbyId,
                                          isHosted,
                                          `lobby-op-${room.lobbyId}`,
                                        );
                                        if (!stopped) return;
                                      }
                                      await runAction(
                                        `lobby-op-${room.lobbyId}`,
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
                              disabled={savingBusy}
                              onClick={(e) => {
                                e.stopPropagation();
                                void runAction(
                                  `lobby-op-${room.lobbyId}`,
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
                                openCardMenuKey === menuKey || savingBusy
                                  ? 'md:opacity-100'
                                  : 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'
                              }`}
                            >
                              {savingBusy ? (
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
                            isBusy(`lobby-op-${room.lobbyId}`)
                              ? isHosted
                                ? 'CLOSING'
                                : room.role === 'host'
                                  ? 'HOSTING'
                                  : 'JOINING'
                              : isHosted
                                ? 'MANAGE'
                                : isJoined
                                  ? 'CONNECTED'
                                  : room.role === 'host'
                                    ? 'HOST'
                                    : 'JOIN'
                          }
                          actionTone={live ? 'live' : 'glass'}
                          busy={isBusy(`lobby-op-${room.lobbyId}`)}
                          artworkById={artworkById}
                          backendApiUrl={backendApiUrl}
                          onCardClick={() => handleSavedOrRecentTrigger(room)}
                          onAction={() => handleSavedOrRecentTrigger(room)}
                          menuOpen={openCardMenuKey === menuKey}
                          onToggleMenu={() => {
                            setHeroMenuOpen(false);
                            setOpenPeerMenuId(null);
                            setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey);
                          }}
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
                                `lobby-op-${room.lobbyId}`,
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
                                `lobby-op-${room.lobbyId}`,
                              );
                            }
                            if (item.id === 'remove') {
                              void runAction(
                                `lobby-op-${room.lobbyId}`,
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
                          busy={isBusy(`join-pub-${room.lobbyId}`)}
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
                          onToggleMenu={() => {
                            setHeroMenuOpen(false);
                            setOpenPeerMenuId(null);
                            setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey);
                          }}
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
                          onToggleMenu={() => {
                            setHeroMenuOpen(false);
                            setOpenPeerMenuId(null);
                            setOpenCardMenuKey(openCardMenuKey === menuKey ? null : menuKey);
                          }}
                          menuItems={[
                            ...(live ? [{ id: 'manage', label: 'Manage Live Lobby' }] : []),
                            { id: 'host', label: 'Host Lobby…' },
                            { id: 'gb-settings', label: 'Goldberg LAN Settings…' },
                            {
                              id: 'apply-gb',
                              label: game.goldbergApplied ? 'Re-apply Goldberg' : 'Apply Goldberg',
                              disabled: isBusy(`apply-goldberg-${game.appId}`),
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

              {(scanningGames || steamScanStatus === 'loading' || steamScanStatus === 'refreshing') && eligibleGames.length === 0 ? (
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
            <div className="space-y-8">
              <div className="relative -mx-4 -mt-14 sm:-mx-6 sm:-mt-16 lg:-mx-12 overflow-hidden">
                <div className="pointer-events-none absolute inset-0 bg-[#111]">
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
                    className="h-full w-full object-cover object-center opacity-50"
                    fallbackClassName="absolute inset-0"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#161616] via-[#161616]/65 to-[#161616]/30" />
                  <div className="absolute inset-0 bg-gradient-to-r from-[#161616]/90 via-[#161616]/45 to-transparent" />
                </div>

                <div className="relative z-10 mx-auto max-w-[1400px] px-4 pt-14 pb-6 sm:px-6 sm:pt-16 lg:px-12">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedLobbyId(null)}
                        className="inline-flex items-center gap-1.5 text-xs text-white/75 transition-colors hover:text-white"
                      >
                        <ArrowLeft size={13} />
                        <span>All Lobbies</span>
                      </button>

                      {sameGameSessions.length > 1 && (
                        <>
                          <span className="h-3 w-px bg-white/15" />
                          <div className="flex flex-wrap items-center gap-1.5">
                            {sameGameSessions.map((net) => {
                              const active = activeGameNetwork?.lobbyId === net.lobbyId;
                              return (
                                <button
                                  key={net.lobbyId}
                                  type="button"
                                  onClick={() => setSelectedLobbyId(net.lobbyId)}
                                  className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
                                    active
                                      ? 'bg-white/15 text-white'
                                      : 'text-gray-300 hover:bg-white/[0.08] hover:text-white'
                                  }`}
                                >
                                  <span className="truncate max-w-[10rem]">{net.roomName}</span>
                                  {net.mode === 'host' && (
                                    <span className="text-[11px] text-emerald-400">Host</span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>

                    <div className="relative" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenCardMenuKey(null);
                          setOpenPeerMenuId(null);
                          setHeroMenuOpen((v) => !v);
                        }}
                        aria-label="Game LAN options"
                        className="flex h-8 w-8 items-center justify-center rounded-md text-white/75 transition-colors hover:bg-white/10 hover:text-white"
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
                            disabled: isBusy(`apply-goldberg-${activeManageGame.appId}`),
                          },
                        ]}
                      />
                    </div>
                  </div>

                  <div className="mt-16 sm:mt-24 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5 text-xs text-white/65">
                        <span className="truncate">{activeManageGame.name}</span>
                        <span aria-hidden="true" className="h-3 w-px bg-white/15" />
                        <span>
                          {activeManageGame.goldbergApplied ? 'Goldberg active' : 'Goldberg ready'}
                        </span>
                      </div>
                      <h1 className={`${typeClass('display')} mt-1 truncate text-white tracking-tight`}>
                        {activeGameNetwork.roomName}
                      </h1>
                      <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-gray-400">
                        {activeGameNetwork.mode === 'host' ? (
                          <span className="text-emerald-400">Host</span>
                        ) : activeGameNetwork.isConnected ? (
                          <span className="text-gray-200">Connected</span>
                        ) : (
                          <span className="text-red-300">
                            {activeGameNetwork.disconnectReason || 'Disconnected'}
                          </span>
                        )}
                        {activeGameNetwork.mode === 'host' && (
                          <>
                            <span aria-hidden="true" className="h-3 w-px bg-white/15" />
                            <span>
                              {activeGameNetwork.visibility === 'public' ? 'Public' : 'Private'}
                            </span>
                            {activeGameNetwork.visibility === 'public' && (
                              <>
                                <span aria-hidden="true" className="h-3 w-px bg-white/15" />
                                <span
                                  className={
                                    activeGameNetwork.publicListed
                                      ? 'text-emerald-400/90'
                                      : 'text-amber-300/90'
                                  }
                                  title={activeGameNetwork.directoryError || ''}
                                >
                                  {activeGameNetwork.publicListed ? 'Listed' : 'Syncing'}
                                </span>
                              </>
                            )}
                          </>
                        )}
                        <span aria-hidden="true" className="h-3 w-px bg-white/15" />
                        <span>
                          {activeGameNetwork.peers.length}/{activeGameNetwork.lobbyInfo.maxPlayers} players
                        </span>
                        <span aria-hidden="true" className="h-3 w-px bg-white/15" />
                        <button
                          type="button"
                          onClick={() => copyText('my-ip', activeGameNetwork.virtualIp)}
                          className="font-mono text-gray-300 transition-colors hover:text-white"
                          title="Copy virtual LAN IP"
                        >
                          {copiedKey === 'my-ip' ? 'Copied IP' : activeGameNetwork.virtualIp}
                        </button>
                        {activeGameNetwork.nicNote && (
                          <>
                            <span aria-hidden="true" className="h-3 w-px bg-white/15" />
                            <span className="text-amber-300/90">{activeGameNetwork.nicMode}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      {!activeManageGame.goldbergApplied && (
                        <button
                          type="button"
                          disabled={isBusy(`apply-goldberg-${activeManageGame.appId}`)}
                          onClick={() => void handleApplyGoldberg(activeManageGame)}
                          className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-white/10 px-3.5 text-[14px] font-normal text-white transition-[color,background-color,transform] duration-150 hover:bg-white/20 active:scale-95 disabled:opacity-45 whitespace-nowrap"
                        >
                          {isBusy(`apply-goldberg-${activeManageGame.appId}`) && (
                            <LoaderCircle size={14} className="animate-spin" />
                          )}
                          <span>
                            {isBusy(`apply-goldberg-${activeManageGame.appId}`) ? 'Applying...' : 'Apply Goldberg'}
                          </span>
                        </button>
                      )}

                      {(catalogGameForSelected || activeManageGame) && (
                        <button
                          type="button"
                          disabled={isSelectedStarting}
                          onClick={() => void onToggleRunning?.(activeManageGame.appId)}
                          className={`inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-[14px] font-normal text-white transition-[color,background-color,transform] duration-150 active:scale-95 disabled:opacity-55 whitespace-nowrap ${
                            isSelectedRunning
                              ? 'bg-red-500/80 hover:bg-red-500'
                              : 'bg-[#1f8a4c] hover:bg-[#239c56]'
                          }`}
                        >
                          {isSelectedStarting ? (
                            <LoaderCircle size={14} className="animate-spin" />
                          ) : isSelectedRunning ? (
                            <X size={14} strokeWidth={2.2} />
                          ) : (
                            <Play size={13} fill="currentColor" strokeWidth={0} />
                          )}
                          <span>
                            {isSelectedRunning
                              ? 'Stop Game'
                              : isSelectedStarting
                                ? 'Starting...'
                                : 'Play'}
                          </span>
                        </button>
                      )}

                      {(() => {
                        const savedEntry = (lobbyState?.recentRooms || []).find(
                          (r) => r.lobbyId === activeGameNetwork.lobbyId,
                        );
                        const isSaved = Boolean(savedEntry?.saved);
                        const savingLive = isBusy(`save-live-${activeGameNetwork.lobbyId}`);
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
                                        whitelistOnly: activeGameNetwork.lobbyInfo.whitelistOnly,
                                        visibility: activeGameNetwork.visibility,
                                        modeTag: activeGameNetwork.modeTag,
                                      }),
                                isSaved ? 'Removed from saved.' : 'Lobby saved.',
                              )
                            }
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-white/10 px-3.5 text-[14px] font-normal text-white transition-[color,background-color,transform] duration-150 hover:bg-white/20 active:scale-95 disabled:opacity-45 whitespace-nowrap"
                          >
                            {savingLive ? (
                              <LoaderCircle size={14} className="animate-spin" />
                            ) : (
                              <Bookmark
                                size={14}
                                className={isSaved ? 'fill-white text-white' : 'text-gray-300'}
                              />
                            )}
                            <span>{savingLive ? 'Saving...' : isSaved ? 'Saved' : 'Save'}</span>
                          </button>
                        );
                      })()}

                      <button
                        type="button"
                        disabled={isBusy(`leave-${activeGameNetwork.lobbyId}`)}
                        onClick={() =>
                          void handleStopOrLeaveRoom(
                            activeGameNetwork.lobbyId,
                            activeGameNetwork.mode === 'host',
                            `leave-${activeGameNetwork.lobbyId}`,
                          )
                        }
                        className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-red-500/15 px-3.5 text-[14px] font-normal text-red-300 transition-[color,background-color,transform] duration-150 hover:bg-red-500/25 hover:text-red-200 active:scale-95 disabled:opacity-45 whitespace-nowrap"
                      >
                        {isBusy(`leave-${activeGameNetwork.lobbyId}`) && (
                          <LoaderCircle size={14} className="animate-spin" />
                        )}
                        <span>
                          {isBusy(`leave-${activeGameNetwork.lobbyId}`)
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
                </div>
              </div>

              {renderDriverBanner()}

              {activeGameNetwork.mode === 'host' && (
                <div className="flex flex-wrap items-center justify-between gap-4 border-y border-white/[0.06] py-2.5 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="shrink-0 text-gray-500">Room ID</span>
                    <code className="font-mono text-xs text-gray-300 select-all">
                      {activeGameNetwork.lobbyId}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText('lobby-id', activeGameNetwork.lobbyId)}
                      className="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md bg-white px-2.5 text-[11.5px] font-normal text-black transition-[color,background-color,transform] duration-150 hover:bg-gray-200 active:scale-95 whitespace-nowrap"
                    >
                      {copiedKey === 'lobby-id' ? (
                        <>
                          <Check size={11} />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy size={11} />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>

                  {activeGameNetwork.inviteTicket && (
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0 text-gray-500">Invite</span>
                      <div className="relative w-36 sm:w-52 min-w-0 overflow-hidden">
                        <code className="block w-full truncate font-mono text-xs text-gray-300 select-all">
                          {activeGameNetwork.inviteTicket}
                        </code>
                        <div className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[#161616] to-transparent" />
                      </div>
                      <button
                        type="button"
                        onClick={() => copyText('invite-ticket', activeGameNetwork.inviteTicket)}
                        className="inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md bg-white px-2.5 text-[11.5px] font-normal text-black transition-[color,background-color,transform] duration-150 hover:bg-gray-200 active:scale-95 whitespace-nowrap"
                      >
                        {copiedKey === 'invite-ticket' ? (
                          <>
                            <Check size={11} />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy size={11} />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {activeGameNetwork.mode === 'host' ? (
                <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 items-start">
                  {renderPlayersSection(true)}

                  <section className="lg:col-span-5">
                    <h2 className="mb-2.5 px-0.5 text-xs font-medium text-gray-400">Room Settings</h2>

                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324] divide-y divide-white/[0.06]">
                      <div className="flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.02]">
                        <div>
                          <div className="text-sm font-normal text-white">List in Public Lobbies</div>
                          <div className="mt-0.5 text-xs text-gray-400">
                            Turn off to delist without setting a password
                          </div>
                        </div>
                        <ToggleSwitch
                          label="List in Public Lobbies"
                          checked={activeGameNetwork.visibility === 'public'}
                          disabled={isBusy('vis-toggle')}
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

                      <div className="flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.02]">
                        <div>
                          <div className="text-sm font-normal text-white">Lock Room</div>
                          <div className="mt-0.5 text-xs text-gray-400">
                            Reject new incoming joins
                          </div>
                        </div>
                        <ToggleSwitch
                          label="Lock Room"
                          checked={activeGameNetwork.lobbyInfo.locked}
                          disabled={isBusy('lock-toggle')}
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

                      <div className="flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.02]">
                        <div>
                          <div className="text-sm font-normal text-white">Whitelist Only</div>
                          <div className="mt-0.5 text-xs text-gray-400">
                            Allow only approved Peer IDs
                          </div>
                        </div>
                        <ToggleSwitch
                          label="Whitelist Only"
                          checked={activeGameNetwork.lobbyInfo.whitelistOnly}
                          disabled={isBusy('wl-only')}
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
                        <div className="text-sm font-normal text-white">Password</div>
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
                            className="h-7 flex-1 min-w-0 rounded-md border border-white/10 bg-[#1c1d1e] px-2.5 text-xs text-white outline-none transition-colors focus:border-white/25 placeholder:text-gray-500"
                          />
                          <button
                            type="button"
                            disabled={
                              isBusy('set-pw') ||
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
                            className="inline-flex h-7 shrink-0 items-center justify-center rounded-md bg-white/10 px-2.5 text-xs font-normal text-white transition-colors hover:bg-white/20 disabled:opacity-45 whitespace-nowrap"
                          >
                            {isBusy('set-pw')
                              ? 'Saving...'
                              : newPasswordDraft.trim()
                                ? 'Apply'
                                : 'Clear'}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-2.5 px-4 py-3.5">
                        <div className="text-sm font-normal text-white">Whitelist</div>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={whitelistInput}
                            onChange={(e) => setWhitelistInput(e.target.value)}
                            placeholder="pb_..."
                            className="h-7 flex-1 min-w-0 rounded-md border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-white outline-none transition-colors focus:border-white/25 placeholder:text-gray-500"
                          />
                          <button
                            type="button"
                            disabled={isBusy('wl-add') || !whitelistInput.trim()}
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
                            className="inline-flex h-7 shrink-0 items-center justify-center rounded-md bg-white/10 px-2.5 text-xs font-normal text-white transition-colors hover:bg-white/20 disabled:opacity-45 whitespace-nowrap"
                          >
                            {isBusy('wl-add') ? 'Adding...' : 'Add'}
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
                                  disabled={isBusy(`wl-${pid}`)}
                                  onClick={() =>
                                    void runAction(`wl-${pid}`, () =>
                                      invoke('lobbies_remove_whitelist', {
                                        lobbyId: activeGameNetwork.lobbyId,
                                        peerId: pid,
                                      }),
                                    )
                                  }
                                  className="text-xs text-gray-400 transition-colors hover:text-white disabled:opacity-45"
                                >
                                  {isBusy(`wl-${pid}`) ? 'Removing...' : 'Remove'}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {activeGameNetwork.blocklist.length > 0 && (
                        <div className="space-y-2 px-4 py-3.5">
                          <div className="text-sm font-normal text-white">Blocked Players</div>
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
                                  disabled={isBusy(`unblock-${entry.peerId}`)}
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
                                  className="inline-flex h-7 shrink-0 items-center justify-center rounded-md bg-white/10 px-2.5 text-xs font-normal text-white transition-colors hover:bg-white/20 disabled:opacity-45"
                                >
                                  {isBusy(`unblock-${entry.peerId}`) ? 'Unblocking...' : 'Unblock'}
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
                renderPlayersSection(false)
              )}
            </div>
          )}
        </div>
      </div>

      <FrostedDialog
        open={hostModalOpen}
        onClose={() => {
          setHostModalOpen(false);
          setErrorMsg('');
        }}
        title="Host Lobby"
        subtitle="Configure your room settings."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const target = gamesById.get(Number(hostModalAppId)) || eligibleGames[0];
            void hostForGame(target, () => {
              setHostModalOpen(false);
            });
          }}
          className="space-y-5"
        >
          {errorMsg && (
            <div
              role="alert"
              className="rounded-md border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-[12px] font-normal text-zinc-400">Game</label>
            <CleanSelect
              ariaLabel="Game"
              value={(gamesById.get(Number(hostModalAppId)) || eligibleGames[0])?.appId ?? ''}
              onChange={(val) => setHostModalAppId(Number(val))}
              placeholder="Select a game"
              options={eligibleGames.map((g) => ({ value: g.appId, label: g.name }))}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="host-room-name" className="block text-[12px] font-normal text-zinc-400">
                Room Name
              </label>
              <input
                id="host-room-name"
                type="text"
                value={hostRoomName}
                onChange={(e) => setHostRoomName(e.target.value)}
                placeholder="LAN Room"
                className={INPUT_CLASS}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="host-room-password" className="block text-[12px] font-normal text-zinc-400">
                Password <span className="text-zinc-500 font-normal">(optional)</span>
              </label>
              <input
                id="host-room-password"
                type="password"
                value={hostPassword}
                onChange={(e) => setHostPassword(e.target.value)}
                placeholder="Open if empty"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between gap-4">
              <span className="text-[13px] font-normal text-zinc-300">Visibility</span>
              <div className="inline-flex items-center gap-1">
                {[
                  { id: 'public', label: 'Public' },
                  { id: 'private', label: 'Private' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setHostVisibility(opt.id)}
                    className={`px-3 py-1.5 text-[12px] font-normal rounded-md transition-all cursor-pointer ${
                      hostVisibility === opt.id
                        ? 'bg-white/[0.1] text-white'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4">
              <span className="text-[13px] font-normal text-zinc-300">Max Players</span>
              <div className="inline-flex items-center gap-1">
                {MAX_PLAYER_PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setHostMaxPlayers(n)}
                    className={`w-8 py-1.5 text-[12px] font-normal rounded-md transition-all cursor-pointer text-center ${
                      hostMaxPlayers === n
                        ? 'bg-white/[0.1] text-white'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[13px] font-normal text-zinc-300">
                Whitelist only
              </span>
              <ToggleSwitch
                label="Whitelist only"
                checked={hostWhitelistOnly}
                onChange={setHostWhitelistOnly}
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3">
            <button
              type="button"
              onClick={() => {
                setHostModalOpen(false);
                setErrorMsg('');
              }}
              className="inline-flex h-8 items-center justify-center px-3 text-[13px] font-normal text-zinc-400 hover:text-zinc-200 rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button type="submit" disabled={isBusy('host')} className={`${BTN_PRIMARY} gap-1.5`}>
              {isBusy('host') && <LoaderCircle size={12} className="animate-spin" />}
              <span>
                {isBusy('host')
                  ? 'Starting...'
                  : hostVisibility === 'public'
                    ? 'Start Public Lobby'
                    : 'Start Private Lobby'}
              </span>
            </button>
          </div>
        </form>
      </FrostedDialog>

      <FrostedDialog
        open={joinModalOpen}
        onClose={() => {
          setJoinModalOpen(false);
          setErrorMsg('');
        }}
        title="Join Private Lobby"
        subtitle="Enter a Room ID or pb1: invite code."
      >
        <form onSubmit={handleJoinSubmit} className="space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-md border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}
          <div className="space-y-1.5">
            <label className="block text-[12px] font-normal text-zinc-400">
              Room ID or Invite Code
            </label>
            <input
              type="text"
              value={joinInvite}
              onChange={(e) => setJoinInvite(e.target.value)}
              placeholder="A1Z48B or pb1:..."
              autoFocus
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-[12px] font-normal text-zinc-400">
              Password <span className="text-zinc-500 font-normal">(optional)</span>
            </label>
            <input
              type="password"
              value={joinPassword}
              onChange={(e) => setJoinPassword(e.target.value)}
              placeholder="Required only if password-protected"
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-3">
            <button
              type="button"
              onClick={() => {
                setJoinModalOpen(false);
                setErrorMsg('');
              }}
              className="inline-flex h-8 items-center justify-center px-3 text-[13px] font-normal text-zinc-400 hover:text-zinc-200 rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button type="submit" disabled={isBusy('join')} className={`${BTN_PRIMARY} gap-1.5`}>
              {isBusy('join') ? <LoaderCircle size={12} className="animate-spin" /> : null}
              <span>{isBusy('join') ? 'Connecting...' : 'Join Lobby'}</span>
            </button>
          </div>
        </form>
      </FrostedDialog>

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
            ? passwordPromptLobby.hostName
              ? `${passwordPromptLobby.gameTitle} · Hosted by ${passwordPromptLobby.hostName}`
              : passwordPromptLobby.gameTitle || 'Enter the lobby password to connect.'
            : ''
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!passwordPromptLobby) return;
            if (passwordPromptLobby.role === 'host') {
              void rehostSavedOrRecent(passwordPromptLobby, promptPassword);
              return;
            }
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
              className="rounded-md border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}
          <div className="space-y-1.5">
            <label className="block text-[12px] font-normal text-zinc-400">
              {passwordPromptLobby?.role === 'host'
                ? 'Lobby Password (leave blank for open)'
                : 'Lobby Password'}
            </label>
            <input
              type="password"
              value={promptPassword}
              onChange={(e) => setPromptPassword(e.target.value)}
              placeholder={
                passwordPromptLobby?.role === 'host'
                  ? 'Leave empty to host without password'
                  : 'Enter password to connect'
              }
              autoFocus
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-3">
            <button
              type="button"
              onClick={() => {
                setPasswordPromptLobby(null);
                setPromptPassword('');
                setErrorMsg('');
              }}
              className="inline-flex h-8 items-center justify-center px-3 text-[13px] font-normal text-zinc-400 hover:text-zinc-200 rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                isBusy(`join-pub-${passwordPromptLobby?.lobbyId}`) ||
                isBusy(`lobby-op-${passwordPromptLobby?.lobbyId}`)
              }
              className={`${BTN_PRIMARY} gap-1.5`}
            >
              {isBusy(`join-pub-${passwordPromptLobby?.lobbyId}`) ||
              isBusy(`lobby-op-${passwordPromptLobby?.lobbyId}`) ? (
                <LoaderCircle size={12} className="animate-spin" />
              ) : null}
              <span>
                {isBusy(`lobby-op-${passwordPromptLobby?.lobbyId}`)
                  ? 'Starting...'
                  : isBusy(`join-pub-${passwordPromptLobby?.lobbyId}`)
                    ? 'Connecting...'
                    : passwordPromptLobby?.role === 'host'
                      ? 'Start Lobby'
                      : 'Connect'}
              </span>
            </button>
          </div>
        </form>
      </FrostedDialog>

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
              className="rounded-md border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300 break-words"
            >
              {errorMsg}
            </div>
          )}
          <div className="space-y-1.5">
            <label className="block text-[12px] font-normal text-zinc-400">In-Game Nickname</label>
            <input
              type="text"
              value={gbNickDraft}
              onChange={(e) => setGbNickDraft(e.target.value)}
              placeholder="DeadStream Player"
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-[12px] font-normal text-zinc-400">LAN Listen Port</label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={gbPortDraft}
              onChange={(e) => setGbPortDraft(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-3">
            <button
              type="button"
              onClick={() => {
                setGbModalGame(null);
                setErrorMsg('');
              }}
              className="inline-flex h-8 items-center justify-center px-3 text-[13px] font-normal text-zinc-400 hover:text-zinc-200 rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button type="submit" disabled={isBusy('save-gb-prefs')} className={`${BTN_PRIMARY} gap-1.5`}>
              {isBusy('save-gb-prefs') ? <LoaderCircle size={12} className="animate-spin" /> : null}
              <span>{isBusy('save-gb-prefs') ? 'Saving...' : 'Save Settings'}</span>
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
