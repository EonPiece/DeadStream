import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  DISCORD_RPC_SETTINGS_KEY,
  DEFAULT_DISCORD_RPC_SETTINGS,
  loadDiscordRpcSettings,
} from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

const RPC_GAME_ICON_CACHE_KEY = 'deadstream:discord-rpc-game-icons:v3';
const RPC_GAME_ICON_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RPC_GAME_ICON_MISS_TTL_MS = 10 * 60 * 1000;
const RPC_GAME_ICON_CACHE_LIMIT = 200;

const readCachedGameIcons = () => {
  try {
    window.localStorage.removeItem('deadstream:discord-rpc-game-icons:v1');
    window.localStorage.removeItem('deadstream:discord-rpc-game-icons:v2');
    const raw = JSON.parse(window.localStorage.getItem(RPC_GAME_ICON_CACHE_KEY) || '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const now = Date.now();
    return Object.fromEntries(
      Object.entries(raw)
        .filter(([, entry]) => entry && typeof entry === 'object' && Number(entry.expiresAt) > now)
        .slice(0, RPC_GAME_ICON_CACHE_LIMIT),
    );
  } catch {
    return {};
  }
};

const getCachedGameIconEntry = (appId) => {
  if (!appId) return null;
  const cache = readCachedGameIcons();
  return cache[appId] || cache[String(appId)] || null;
};

const writeCachedGameIconEntry = (appId, iconUrl) => {
  if (!appId) return;
  try {
    const next = readCachedGameIcons();
    const now = Date.now();
    next[String(appId)] = {
      iconUrl: typeof iconUrl === 'string' && /^https?:\/\//i.test(iconUrl) ? iconUrl : null,
      cachedAt: now,
      expiresAt: now + (iconUrl ? RPC_GAME_ICON_TTL_MS : RPC_GAME_ICON_MISS_TTL_MS),
    };
    const trimmed = Object.fromEntries(
      Object.entries(next)
        .sort(([, a], [, b]) => Number(b?.cachedAt) - Number(a?.cachedAt))
        .slice(0, RPC_GAME_ICON_CACHE_LIMIT),
    );
    window.localStorage.setItem(RPC_GAME_ICON_CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota/availability errors.
  }
};

const resolveGameLogoFromSteam = async (appId) => {
  try {
    const url = await invoke('resolve_discord_game_logo', { appId: Number(appId) });
    return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
};

const resolveBrowsingDetails = (activeTab, settings) => {
  if (!settings.showPageStatus) {
    return settings.idleText?.trim() || 'In DeadStream';
  }
  switch (activeTab) {
    case 'home':
      return settings.homeText?.trim() || 'Browsing Homepage';
    case 'search':
      return settings.searchText?.trim() || 'Searching Games';
    case 'library':
      return settings.libraryText?.trim() || 'Browsing Library';
    case 'lobbies':
      return 'Browsing Lobbies';
    case 'downloads':
      return settings.downloadsText?.trim() || 'Managing Downloads';
    case 'gta6':
      return 'Managing GTA VI';
    case 'settings':
      return settings.settingsText?.trim() || 'Configuring Settings';
    default:
      return settings.idleText?.trim() || 'In DeadStream';
  }
};

export function useDiscordRpc({ activeTab, runningGameIds, libraryCatalogGames }) {
  const [settings, setSettings] = useState(loadDiscordRpcSettings);
  const [status, setStatus] = useState({
    connected: false,
    clientIdConfigured: false,
    message: 'Discord Rich Presence idle.',
  });
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [resolvedGameLogo, setResolvedGameLogo] = useState({ appId: null, url: null });

  const sessionStartRef = useRef(Math.floor(Date.now() / 1000));
  const activeGameStartRef = useRef({ appId: null, startedAt: null });

  const updateSettings = useCallback((patch) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      setStorageItem(DISCORD_RPC_SETTINGS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    const next = { ...DEFAULT_DISCORD_RPC_SETTINGS };
    setSettings(next);
    setStorageItem(DISCORD_RPC_SETTINGS_KEY, JSON.stringify(next));
  }, []);

  const activeRunningGame = useMemo(() => {
    if (!(runningGameIds instanceof Set) || runningGameIds.size === 0) return null;
    const runningNumericIds = new Set([...runningGameIds].map(Number).filter((id) => Number.isFinite(id) && id > 0));
    if (runningNumericIds.size === 0) return null;

    const match = (libraryCatalogGames || []).find((g) => runningNumericIds.has(Number(g?.appId)));
    if (match) {
      return {
        appId: Number(match.appId),
        title: match.title || match.name || `Steam Game ${match.appId}`,
      };
    }
    const firstId = [...runningNumericIds][0];
    return { appId: firstId, title: `Steam Game ${firstId}` };
  }, [runningGameIds, libraryCatalogGames]);

  useEffect(() => {
    const currentId = activeRunningGame?.appId ?? null;
    if (currentId !== activeGameStartRef.current.appId) {
      activeGameStartRef.current = {
        appId: currentId,
        startedAt: currentId ? Math.floor(Date.now() / 1000) : null,
      };
    }
  }, [activeRunningGame?.appId]);

  useEffect(() => {
    const appId = activeRunningGame?.appId ?? null;
    if (!appId || !settings.enabled || !settings.showGameStatus || !settings.showGameArtwork) {
      setResolvedGameLogo((current) => (current.appId === null && current.url === null ? current : { appId: null, url: null }));
      return undefined;
    }

    const cached = getCachedGameIconEntry(appId);
    if (cached) {
      setResolvedGameLogo({ appId, url: cached.iconUrl || null });
      return undefined;
    }

    let cancelled = false;
    setResolvedGameLogo({ appId, url: null });

    resolveGameLogoFromSteam(appId).then((iconUrl) => {
      if (cancelled) return;
      writeCachedGameIconEntry(appId, iconUrl);
      setResolvedGameLogo({ appId, url: iconUrl });
    });

    return () => {
      cancelled = true;
    };
  }, [activeRunningGame?.appId, settings.enabled, settings.showGameStatus, settings.showGameArtwork]);

  const buildPayload = useCallback(() => {
    const deadstreamLogo = settings.largeLogoUrl?.trim() || 'https://deadstream.gg/logo.png';
    const buttons = [];
    if (settings.showButton) {
      buttons.push({
        label: DEFAULT_DISCORD_RPC_SETTINGS.buttonLabel,
        url: DEFAULT_DISCORD_RPC_SETTINGS.buttonUrl,
      });
    }

    if (activeRunningGame && settings.showGameStatus) {
      const prefix = settings.playingPrefix?.trim() || 'Playing';
      const useGameTitleAsStatus = settings.showGameNameAsActivity !== false;
      const cachedIcon = getCachedGameIconEntry(activeRunningGame.appId)?.iconUrl || null;
      const activeIcon = resolvedGameLogo.appId === activeRunningGame.appId ? resolvedGameLogo.url : null;
      const gameLogo = settings.showGameArtwork
        ? (activeIcon || cachedIcon || deadstreamLogo)
        : deadstreamLogo;
      const startTimestamp = settings.showElapsedTime
        ? activeGameStartRef.current.startedAt || sessionStartRef.current
        : null;

      return {
        clientId: settings.clientId?.trim() || '',
        activityType: 0,
        statusDisplayType: useGameTitleAsStatus ? 2 : 0,
        details: useGameTitleAsStatus
          ? activeRunningGame.title
          : `${prefix} ${activeRunningGame.title}`,
        state: settings.playingStateText?.trim() || null,
        startTimestamp,
        largeImage: gameLogo,
        largeText: activeRunningGame.title,
        smallImage: settings.showSmallLogo ? deadstreamLogo : null,
        smallText: settings.showSmallLogo ? 'DeadStream' : null,
        buttons,
      };
    }

    return {
      clientId: settings.clientId?.trim() || '',
      activityType: 0,
      statusDisplayType: 0,
      details: resolveBrowsingDetails(activeTab, settings),
      state: settings.browsingStateText?.trim() || null,
      startTimestamp: settings.showElapsedTime ? sessionStartRef.current : null,
      largeImage: deadstreamLogo,
      largeText: 'DeadStream',
      smallImage: null,
      smallText: null,
      buttons,
    };
  }, [activeTab, activeRunningGame, resolvedGameLogo, settings]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let cancelled = false;

    const syncPresence = async () => {
      try {
        const result = settings.enabled
          ? await invoke('update_discord_rpc', { payload: buildPayload() })
          : await invoke('clear_discord_rpc');
        if (!cancelled && result) {
          setStatus(result);
        }
      } catch (err) {
        if (!cancelled) {
          setStatus({
            connected: false,
            clientIdConfigured: Boolean(settings.clientId?.trim()),
            message: String(err?.message || err || 'Discord RPC unavailable.'),
          });
        }
      }
    };

    const timer = window.setTimeout(syncPresence, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [settings, activeTab, activeRunningGame?.appId, activeRunningGame?.title, buildPayload, reconnectNonce]);

  // Periodically retry connection if enabled and Discord opens after DeadStream
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || !settings.enabled || status.connected) return undefined;
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        setReconnectNonce((n) => n + 1);
      }
    }, 30000);
    return () => window.clearInterval(interval);
  }, [settings.enabled, status.connected]);

  const reconnectDiscordRpc = useCallback(() => {
    setReconnectNonce((n) => n + 1);
  }, []);

  return {
    discordRpcSettings: settings,
    discordRpcStatus: status,
    updateDiscordRpcSettings: updateSettings,
    resetDiscordRpcSettings: resetSettings,
    reconnectDiscordRpc,
  };
}
