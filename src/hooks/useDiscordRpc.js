import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  DISCORD_RPC_SETTINGS_KEY,
  DEFAULT_DISCORD_RPC_SETTINGS,
  loadDiscordRpcSettings,
} from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

const getCachedSteamArtworkUrl = (appId) => {
  if (!appId) return null;
  try {
    const cache = JSON.parse(window.localStorage.getItem('deadstream:steam-artwork-links:v2') || '{}');
    const entry = cache?.[appId] || cache?.[String(appId)];
    if (entry && typeof entry === 'object') {
      if (typeof entry.headerUrl === 'string' && /^https?:\/\//i.test(entry.headerUrl)) {
        return entry.headerUrl;
      }
      if (typeof entry.coverUrl === 'string' && /^https?:\/\//i.test(entry.coverUrl)) {
        return entry.coverUrl;
      }
    }
  } catch {
    // Ignore storage read errors and fall back to Steam CDN URL.
  }
  return `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;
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
    case 'downloads':
      return settings.downloadsText?.trim() || 'Managing Downloads';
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

  const buildPayload = useCallback(() => {
    const deadstreamLogo = settings.largeLogoUrl?.trim() || 'https://deadstream.gg/logo.png';
    const buttons = [];
    if (settings.showButton) {
      const label = settings.buttonLabel?.trim() || 'Get DeadStream';
      const url = settings.buttonUrl?.trim() || 'https://deadstream.gg';
      if (/^https?:\/\//i.test(url)) {
        buttons.push({ label, url });
      }
    }

    if (activeRunningGame && settings.showGameStatus) {
      const prefix = settings.playingPrefix?.trim() || 'Playing';
      const gameArt = settings.showGameArtwork
        ? getCachedSteamArtworkUrl(activeRunningGame.appId)
        : deadstreamLogo;
      const startTimestamp = settings.showElapsedTime
        ? activeGameStartRef.current.startedAt || sessionStartRef.current
        : null;

      return {
        clientId: settings.clientId?.trim() || '',
        details: `${prefix} ${activeRunningGame.title}`,
        state: settings.playingStateText?.trim() || null,
        startTimestamp,
        largeImage: gameArt || deadstreamLogo,
        largeText: activeRunningGame.title,
        smallImage: settings.showSmallLogo ? deadstreamLogo : null,
        smallText: settings.showSmallLogo ? 'DeadStream' : null,
        buttons,
      };
    }

    return {
      clientId: settings.clientId?.trim() || '',
      details: resolveBrowsingDetails(activeTab, settings),
      state: settings.browsingStateText?.trim() || null,
      startTimestamp: settings.showElapsedTime ? sessionStartRef.current : null,
      largeImage: deadstreamLogo,
      largeText: 'DeadStream',
      smallImage: null,
      smallText: null,
      buttons,
    };
  }, [activeTab, activeRunningGame, settings]);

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
