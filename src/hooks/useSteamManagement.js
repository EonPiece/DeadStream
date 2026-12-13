import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isValidGameId } from '../lib/gameIds';
import { toGame } from '../data/gameCatalog';
import {
  formatSteamPlaytime,
  initialSteamScanStatus,
  loadCachedSteamAppDetails,
  loadCachedSteamLibrary,
  loadCustomSteamFolder,
  loadBooleanPreference,
  normalizeLocalSteamGame,
  STEAM_LIBRARY_CACHE_KEY,
  STEAM_APP_DETAILS_CACHE_KEY,
} from '../lib/preferences';
import {
  getDirectGame,
  getDirectGameExecutablePath,
  getDirectGameFolderPath,
  removeDirectGame,
} from '../lib/directGames';
import { removeCachedArtworkForGame } from '../lib/gameMedia';
import { removeStorageItem, setStorageItem } from '../lib/storage';

export const isFallbackTitle = (title) => {
  if (typeof title !== 'string' || !title.trim()) return true;
  const clean = title.trim();
  return clean.startsWith('Steam game ') || clean.startsWith('Game ') || clean.startsWith('Juego ');
};

const toTimestampMs = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return numeric < 1e12 ? numeric * 1000 : numeric;
};

export const normalizeSteamSnapshot = (payload) => {
  const rawLuaAppIds = Array.isArray(payload?.luaAppIds) ? payload.luaAppIds : payload?.appIds;
  const luaAppIds = Array.isArray(rawLuaAppIds)
    ? [...new Set(rawLuaAppIds.map(Number).filter(isValidGameId))]
    : [];
  const installedAppIds = Array.isArray(payload?.installedAppIds)
    ? [...new Set(payload.installedAppIds.map(Number).filter(isValidGameId))]
    : [];
  const libraryAppIds = Array.isArray(payload?.libraryAppIds)
    ? [...new Set(payload.libraryAppIds.map(Number).filter(isValidGameId))]
    : installedAppIds;
  const gameStats = Array.isArray(payload?.gameStats)
    ? payload.gameStats.filter((game) => isValidGameId(game?.appId))
    : [];
  const recentGames = Array.isArray(payload?.recentGames)
    ? payload.recentGames.filter((game) => isValidGameId(game?.appId) && Number(game?.lastPlayedAt) > 0)
    : [];
  const manifestGameNames = payload?.manifestGameNames && typeof payload.manifestGameNames === 'object'
    ? payload.manifestGameNames
    : {};

  return {
    steamFound: payload?.steamFound === true,
    steamRoot: typeof payload?.steamRoot === 'string' ? payload.steamRoot : null,
    luaFolderFound: payload?.luaFolderFound === true,
    accountName: typeof payload?.accountName === 'string' ? payload.accountName : null,
    luaAppIds,
    libraryAppIds,
    installedAppIds,
    manifestGameNames,
    gameStats,
    recentGames,
    scannedAt: Number(payload?.scannedAt) || Date.now() / 1000,
  };
};

export function useSteamManagement({
  backendApiUrl,
  activeTab,
  libraryGameIds,
  hiddenGameIds,
  showInstalledGames,
  setShowInstalledGames,
  directInstalledIds,
  directGamesMap,
  setLibraryGameIds,
  setHiddenGameIds,
  setInstalledGameIds,
  lastPlayedAt = {},
  setLastPlayedAt,
}) {
  const [steamSnapshot, setSteamSnapshot] = useState(loadCachedSteamLibrary);
  const [steamAppDetails, setSteamAppDetails] = useState(loadCachedSteamAppDetails);
  const [steamScanStatus, setSteamScanStatus] = useState(initialSteamScanStatus);
  const [customSteamFolder, setCustomSteamFolder] = useState(loadCustomSteamFolder);
  const [steamDirectoryStatus, setSteamDirectoryStatus] = useState(null);
  const [pendingSteamFolderInstall, setPendingSteamFolderInstall] = useState(null);
  const [steamScanError, setSteamScanError] = useState('');
  const [steamScanRequest, setSteamScanRequest] = useState(0);
  const [includeManifests, setIncludeManifests] = useState(() =>
    loadBooleanPreference('deadstream:include-manifests', true)
  );
  const [installingGameIds, setInstallingGameIds] = useState(() => new Set());
  const [installError, setInstallError] = useState('');
  const [placeholderPrompt, setPlaceholderPrompt] = useState(null);
  const previousActiveTabRef = useRef(activeTab);
  const inFlightTitleResolutionRef = useRef(new Set());
  const attemptedTitleResolutionRef = useRef(new Set());
  const steamDirTimerRef = useRef(null);
  const steamDirRequestRef = useRef(0);
  const libraryToggleInFlightRef = useRef(new Set());
  const prevDetailsJsonRef = useRef('');

  // Sync preferences with storage
  useEffect(() => {
    const serialized = JSON.stringify(steamAppDetails);
    if (serialized === prevDetailsJsonRef.current) return;
    prevDetailsJsonRef.current = serialized;
    setStorageItem(STEAM_APP_DETAILS_CACHE_KEY, serialized);
  }, [steamAppDetails]);

  useEffect(() => {
    setStorageItem('deadstream:include-manifests', JSON.stringify(includeManifests));
  }, [includeManifests]);

  useEffect(() => {
    if (customSteamFolder) {
      setStorageItem('deadstream:custom-steam-folder', customSteamFolder);
    } else {
      removeStorageItem('deadstream:custom-steam-folder');
    }
  }, [customSteamFolder]);

  // Initial steam folder detection if not set
  useEffect(() => {
    if (!customSteamFolder && window.__TAURI_INTERNALS__) {
      invoke('detect_steam_folder')
        .then((detected) => {
          if (detected) setCustomSteamFolder(detected);
        })
        .catch(() => {});
    }
  }, []);

  // Sync showInstalledGames with backend preference
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    invoke('take_pending_show_installed_games')
      .then((enabled) => {
        if (typeof enabled === 'boolean') setShowInstalledGames(enabled);
      })
      .catch((error) => console.warn('Could not apply the installed-games installer option:', error));
  }, [setShowInstalledGames]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    invoke('set_show_installed_games_preference', { enabled: showInstalledGames })
      .catch((error) => console.warn('Could not sync the installed-games preference:', error));
  }, [showInstalledGames]);

  // Full Steam scan on request or folder change
  useEffect(() => {
    let active = true;
    const hasCachedSteamData = Boolean(steamSnapshot?.steamFound);
    if (!window.__TAURI_INTERNALS__) {
      setSteamScanStatus('unavailable');
      return undefined;
    }

    setSteamScanStatus(hasCachedSteamData ? 'refreshing' : 'loading');
    setSteamScanError('');
    invoke('scan_steam_library', { steamFolder: customSteamFolder || null })
      .then((payload) => {
        if (!active) return;
        const snapshot = normalizeSteamSnapshot(payload);
        setSteamSnapshot(snapshot);
        if (snapshot.manifestGameNames && Object.keys(snapshot.manifestGameNames).length > 0) {
          setSteamAppDetails((current) => {
            const next = { ...current };
            let changed = false;
            for (const [appIdStr, name] of Object.entries(snapshot.manifestGameNames)) {
              const appId = Number(appIdStr);
              if (!isValidGameId(appId) || typeof name !== 'string' || !name.trim()) continue;
              const existing = next[appId]?.name || '';
              if (!existing || isFallbackTitle(existing)) {
                next[appId] = { ...(next[appId] || {}), appId, name: name.trim(), lookupSucceeded: true };
                changed = true;
              }
            }
            return changed ? next : current;
          });
        }
        setInstalledGameIds(new Set(snapshot.installedAppIds));
        setLastPlayedAt?.((current) => {
          const next = { ...(current || {}) };
          let changed = false;
          for (const game of snapshot.recentGames) {
            const appId = Number(game.appId);
            const scannedMs = toTimestampMs(game.lastPlayedAt);
            if (!isValidGameId(appId) || scannedMs <= 0) continue;
            const existingMs = toTimestampMs(next[appId] ?? next[String(appId)]);
            if (scannedMs > existingMs) {
              next[appId] = scannedMs;
              changed = true;
            }
          }
          return changed ? next : current;
        });
        setSteamScanStatus(snapshot.steamFound ? 'ready' : 'not-found');
        setStorageItem(STEAM_LIBRARY_CACHE_KEY, JSON.stringify(snapshot));
      })
      .catch((error) => {
        if (!active) return;
        setSteamScanStatus(hasCachedSteamData ? 'cached' : 'error');
        setSteamScanError(String(error?.message || error || 'Steam scan failed'));
      });

    return () => {
      active = false;
    };
  }, [steamScanRequest, customSteamFolder, setInstalledGameIds, setLastPlayedAt]);

  // Trigger scan when visiting the library tab
  useEffect(() => {
    const previousTab = previousActiveTabRef.current;
    previousActiveTabRef.current = activeTab;
    if (activeTab === 'library' && previousTab !== 'library') {
      if (window.__TAURI_INTERNALS__) {
        setSteamScanRequest((request) => request + 1);
      }
    }
  }, [activeTab]);

  // Native direct Steam title resolution via Tauri
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;

    const allAppIds = [
      ...(steamSnapshot?.luaAppIds || []),
      ...(steamSnapshot?.libraryAppIds || []),
      ...(steamSnapshot?.installedAppIds || []),
      ...(steamSnapshot?.gameStats || []).map((game) => game.appId),
      ...(steamSnapshot?.recentGames || []).map((game) => game.appId),
      ...libraryGameIds,
    ].map(Number).filter(isValidGameId);

    const pendingIds = [...new Set(allAppIds)].filter((appId) => {
      if (inFlightTitleResolutionRef.current.has(appId)) return false;
      if (attemptedTitleResolutionRef.current.has(appId)) return false;
      return isFallbackTitle(steamAppDetails[appId]?.name);
    });

    if (!pendingIds.length) return undefined;

    pendingIds.forEach((id) => {
      inFlightTitleResolutionRef.current.add(id);
      attemptedTitleResolutionRef.current.add(id);
    });

    invoke('resolve_steam_app_titles', { appIds: pendingIds })
      .then((resolvedMap) => {
        if (!active || !resolvedMap || typeof resolvedMap !== 'object') return;
        const entries = Object.entries(resolvedMap);
        if (!entries.length) return;

        setSteamAppDetails((current) => {
          const next = { ...current };
          let changed = false;
          for (const [appIdStr, name] of entries) {
            const appId = Number(appIdStr);
            if (!isValidGameId(appId) || isFallbackTitle(name)) continue;
            const clean = name.trim();
            if (next[appId]?.name !== clean) {
              next[appId] = {
                ...(next[appId] || {}),
                appId,
                name: clean,
                lookupSucceeded: true,
              };
              changed = true;
            }
          }
          return changed ? next : current;
        });
      })
      .catch((error) => {
        if (active) console.warn('Native Steam title resolution error:', error);
      })
      .finally(() => {
        pendingIds.forEach((id) => inFlightTitleResolutionRef.current.delete(id));
      });

    return () => {
      active = false;
    };
  }, [libraryGameIds, steamAppDetails, steamSnapshot]);

  // Batch query Steam app details for unknown app names (web / fallback)
  useEffect(() => {
    if (window.__TAURI_INTERNALS__) return undefined;
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
    const appIds = [...new Set([
      ...(steamSnapshot?.luaAppIds || []),
      ...(steamSnapshot?.libraryAppIds || []),
      ...(steamSnapshot?.installedAppIds || []),
      ...(steamSnapshot?.gameStats || []).map((game) => game.appId),
      ...(steamSnapshot?.recentGames || []).map((game) => game.appId),
      ...libraryGameIds,
    ].map(Number).filter(isValidGameId))].filter((appId) => isFallbackTitle(steamAppDetails[appId]?.name));
    if (!baseUrl || !appIds.length) return undefined;

    let active = true;
    const controller = new AbortController();
    const batches = [];
    for (let index = 0; index < appIds.length; index += 25) batches.push(appIds.slice(index, index + 25));

    let nextBatchIndex = 0;
    const fetchBatch = async (batch) => {
      const params = new URLSearchParams({ appIds: batch.join(',') });
      const response = await fetch(`${baseUrl}/api/steam/apps?${params}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`Steam details service returned ${response.status}`);
      const payload = await response.json();
      if (payload?.success !== true || !Array.isArray(payload.results)) throw new Error('Steam details service returned invalid data');
      return payload.results;
    };
    const workers = Array.from({ length: Math.min(2, batches.length) }, async () => {
      const results = [];
      while (active && nextBatchIndex < batches.length) {
        const batch = batches[nextBatchIndex++];
        try {
          results.push(...await fetchBatch(batch));
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          console.warn('Unable to resolve a Steam details batch:', error);
        }
      }
      return results;
    });

    Promise.allSettled(workers)
      .then((outcomes) => {
        if (!active) return;
        const results = outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? outcome.value : []));
        if (!results.length) throw new Error('No Steam game details could be loaded');
        setSteamAppDetails((current) => {
          const next = { ...current };
          let changed = false;
          results.flat().forEach((game) => {
            const name = typeof game?.name === 'string' ? game.name.trim() : '';
            if (!isValidGameId(game?.appId) || !name || isFallbackTitle(name)) return;
            if (game.lookupSucceeded === false) return;
            if (next[game.appId]?.name !== name) {
              next[game.appId] = { appId: game.appId, name, lookupSucceeded: true };
              changed = true;
            }
          });
          return changed ? next : current;
        });
      })
      .catch((error) => {
        if (active && error?.name !== 'AbortError') console.warn('Unable to resolve some Steam game names:', error);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [backendApiUrl, libraryGameIds, steamAppDetails, steamSnapshot]);

  // Real-time title resolution from background artwork queries
  useEffect(() => {
    const onTitleResolved = (event) => {
      const { appId, name } = event?.detail || {};
      const numId = Number(appId);
      if (!isValidGameId(numId) || isFallbackTitle(name)) return;
      const cleanName = name.trim();
      setSteamAppDetails((current) => {
        if (current[numId]?.name === cleanName) return current;
        return {
          ...current,
          [numId]: { ...(current[numId] || {}), appId: numId, name: cleanName, lookupSucceeded: true },
        };
      });
    };
    window.addEventListener('deadstream:app-title-resolved', onTitleResolved);
    return () => window.removeEventListener('deadstream:app-title-resolved', onTitleResolved);
  }, []);

  // Derived sets and catalog views
  const steamLibraryIds = useMemo(() => new Set([
    ...(steamSnapshot?.luaAppIds || []),
    ...(steamSnapshot?.libraryAppIds || []),
    ...(steamSnapshot?.installedAppIds || []),
    ...(steamSnapshot?.gameStats || []).map((game) => game.appId),
  ].map(Number).filter(isValidGameId)), [steamSnapshot]);

  const steamInstalledIds = useMemo(() => new Set(
    (steamSnapshot?.installedAppIds || []).map(Number).filter(isValidGameId)
  ), [steamSnapshot?.installedAppIds]);

  const steamLuaIds = useMemo(() => new Set(
    (steamSnapshot?.luaAppIds || []).map(Number).filter(isValidGameId)
  ), [steamSnapshot?.luaAppIds]);

  const steamLibraryAppIds = useMemo(() => new Set(
    (steamSnapshot?.libraryAppIds || []).map(Number).filter(isValidGameId)
  ), [steamSnapshot?.libraryAppIds]);

  const steamStatsById = useMemo(() => new Map([
    ...(steamSnapshot?.gameStats || []),
    ...(steamSnapshot?.recentGames || []),
  ].map((game) => [Number(game.appId), game])), [steamSnapshot]);

  const steamLibraryGames = useMemo(() => {
    return [...steamLibraryIds].map((appId) => {
      const details = steamAppDetails[appId];
      const activity = steamStatsById.get(appId);
      const playtimeMinutes = Number(activity?.playtimeMinutes) || 0;
      const manifestName = steamSnapshot?.manifestGameNames?.[appId] || steamSnapshot?.manifestGameNames?.[String(appId)];
      const candidateName = (!isFallbackTitle(details?.name) ? details.name : null)
        || (!isFallbackTitle(manifestName) ? manifestName : null)
        || (!isFallbackTitle(directGamesMap.get(Number(appId))?.title) ? directGamesMap.get(Number(appId))?.title : null);
      return toGame({
        ...details,
        appId,
        name: candidateName || `Steam game ${appId}`,
        playtimeMinutes,
        playtimeTwoWeeksMinutes: Number(activity?.playtimeTwoWeeksMinutes) || 0,
        lastPlayedAt: Number(activity?.lastPlayedAt) || 0,
        playtime: formatSteamPlaytime(playtimeMinutes),
      });
    });
  }, [steamAppDetails, steamLibraryIds, steamStatsById, directGamesMap, steamSnapshot?.manifestGameNames]);

  const steamRecentGames = useMemo(() => {
    const knownGames = new Map(steamLibraryGames.map((game) => [Number(game.appId), game]));
    const mergedByAppId = new Map();

    const upsertActivity = (rawAppId, activity = {}) => {
      const appId = Number(rawAppId);
      if (!isValidGameId(appId)) return;
      const existing = mergedByAppId.get(appId);
      const localPlayedMs = toTimestampMs(lastPlayedAt?.[appId] ?? lastPlayedAt?.[String(appId)]);
      const activityPlayedMs = toTimestampMs(activity?.lastPlayedAt);
      const effectivePlayedMs = Math.max(
        existing?.effectiveLastPlayedMs || 0,
        activityPlayedMs,
        localPlayedMs,
      );
      if (effectivePlayedMs <= 0) return;

      mergedByAppId.set(appId, {
        ...(existing || {}),
        ...activity,
        appId,
        playtimeMinutes: Math.max(
          Number(existing?.playtimeMinutes) || 0,
          Number(activity?.playtimeMinutes) || 0,
        ),
        playtimeTwoWeeksMinutes: Math.max(
          Number(existing?.playtimeTwoWeeksMinutes) || 0,
          Number(activity?.playtimeTwoWeeksMinutes) || 0,
        ),
        lastPlayedAt: effectivePlayedMs,
        effectiveLastPlayedMs: effectivePlayedMs,
      });
    };

    for (const activity of steamSnapshot?.recentGames || []) {
      upsertActivity(activity?.appId, activity);
    }

    for (const [rawAppId, rawTimestamp] of Object.entries(lastPlayedAt || {})) {
      const appId = Number(rawAppId);
      if (!isValidGameId(appId) || toTimestampMs(rawTimestamp) <= 0) continue;
      if (
        !mergedByAppId.has(appId) &&
        !knownGames.has(appId) &&
        !directGamesMap.has(appId) &&
        !steamStatsById.has(appId) &&
        !steamAppDetails[appId]
      ) {
        continue;
      }
      upsertActivity(appId, steamStatsById.get(appId) || { appId, lastPlayedAt: rawTimestamp });
    }

    return [...mergedByAppId.values()]
      .sort((left, right) => (
        (right.effectiveLastPlayedMs - left.effectiveLastPlayedMs)
        || ((Number(right.playtimeMinutes) || 0) - (Number(left.playtimeMinutes) || 0))
        || (left.appId - right.appId)
      ))
      .flatMap((activity) => {
        const appId = Number(activity.appId);
        const knownGame = knownGames.get(appId);
        const details = steamAppDetails[appId];
        const directGame = directGamesMap.get(appId);
        const manifestName = steamSnapshot?.manifestGameNames?.[appId] || steamSnapshot?.manifestGameNames?.[String(appId)];
        const candidateName = (!isFallbackTitle(details?.name) ? details.name : null)
          || (!isFallbackTitle(knownGame?.name) ? knownGame.name : null)
          || (!isFallbackTitle(manifestName) ? manifestName : null)
          || (!isFallbackTitle(directGame?.title) ? directGame.title : null);
        const name = candidateName || `Steam game ${appId}`;
        return [normalizeLocalSteamGame({ ...(knownGame || {}), ...details, ...activity, appId, name })].filter(Boolean);
      })
      .slice(0, 20);
  }, [steamAppDetails, steamLibraryGames, steamSnapshot, directGamesMap, steamStatsById, lastPlayedAt]);

  const libraryGameIdsForUi = useMemo(() => {
    const detectedIds = showInstalledGames
      ? [...steamInstalledIds, ...steamLuaIds, ...steamLibraryAppIds, ...directInstalledIds]
      : [...directInstalledIds];
    const ids = new Set([...libraryGameIds, ...detectedIds, ...directInstalledIds]);
    hiddenGameIds.forEach((appId) => {
      if (!steamInstalledIds.has(appId) && !directInstalledIds.has(appId)) ids.delete(appId);
    });
    return ids;
  }, [hiddenGameIds, libraryGameIds, showInstalledGames, steamInstalledIds, steamLuaIds, steamLibraryAppIds, directInstalledIds]);

  const libraryCatalogGames = useMemo(() => {
    const detectedGamesById = new Map(steamLibraryGames.map((game) => [Number(game.appId), game]));
    return [...libraryGameIdsForUi].map((appId) => {
      const game = detectedGamesById.get(Number(appId));
      const details = steamAppDetails[appId];
      const stats = steamStatsById.get(appId);
      const playtimeMinutes = Number(stats?.playtimeMinutes) || 0;
      const manifestName = steamSnapshot?.manifestGameNames?.[appId] || steamSnapshot?.manifestGameNames?.[String(appId)];
      const candidateName = (!isFallbackTitle(details?.name) ? details.name : null)
        || (!isFallbackTitle(manifestName) ? manifestName : null)
        || (!isFallbackTitle(game?.name) ? game.name : null)
        || (!isFallbackTitle(directGamesMap.get(Number(appId))?.title) ? directGamesMap.get(Number(appId))?.title : null);
      return toGame({
        ...(game || {}),
        ...details,
        appId,
        name: candidateName || `Steam game ${appId}`,
        playtimeMinutes,
        playtimeTwoWeeksMinutes: Number(stats?.playtimeTwoWeeksMinutes) || 0,
        lastPlayedAt: Number(stats?.lastPlayedAt) || 0,
        playtime: formatSteamPlaytime(playtimeMinutes),
      });
    });
  }, [libraryGameIdsForUi, steamAppDetails, steamLibraryGames, steamStatsById, directGamesMap, steamSnapshot?.manifestGameNames]);

  useEffect(() => {
    return () => {
      if (steamDirTimerRef.current) window.clearTimeout(steamDirTimerRef.current);
    };
  }, []);

  const handleSteamDirectoryChange = useCallback(async (value, { immediate = false } = {}) => {
    const trimmed = String(value || '').trim();
    const requestId = ++steamDirRequestRef.current;
    if (steamDirTimerRef.current) {
      window.clearTimeout(steamDirTimerRef.current);
      steamDirTimerRef.current = null;
    }
    setCustomSteamFolder(trimmed);
    if (!trimmed) {
      setSteamDirectoryStatus(null);
      setSteamScanRequest((r) => r + 1);
      return;
    }
    if (window.__TAURI_INTERNALS__) {
      const validateFolder = async () => {
        try {
          const canonical = await invoke('validate_steam_folder', { path: trimmed });
          if (requestId !== steamDirRequestRef.current) return;
          attemptedTitleResolutionRef.current.clear();
          setCustomSteamFolder(canonical);
          invoke('set_steam_folder_registry', { path: canonical }).catch(() => {});
          setSteamDirectoryStatus({ isError: false, message: `Valid Steam folder: ${canonical}` });
          setSteamScanRequest((r) => r + 1);
        } catch (err) {
          if (requestId !== steamDirRequestRef.current) return;
          setSteamDirectoryStatus({
            isError: true,
            message: String(err?.message || err || 'Invalid Steam installation.'),
          });
        }
      };

      if (immediate) {
        await validateFolder();
      } else {
        steamDirTimerRef.current = window.setTimeout(() => {
          steamDirTimerRef.current = null;
          validateFolder();
        }, 400);
      }
    }
  }, []);

  const handleBrowseSteamDirectory = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const selected = await invoke('pick_steam_folder');
      if (selected) {
        await handleSteamDirectoryChange(selected, { immediate: true });
      }
    } catch (err) {
      console.error('Failed to browse folder:', err);
    }
  }, [handleSteamDirectoryChange]);

  const handleAutoDetectSteamDirectory = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const detected = await invoke('detect_steam_folder');
      if (detected) {
        setCustomSteamFolder(detected);
        invoke('set_steam_folder_registry', { path: detected }).catch(() => {});
        setSteamDirectoryStatus({ isError: false, message: `Auto-detected: ${detected}` });
        setSteamScanRequest((r) => r + 1);
      }
    } catch {
      setSteamDirectoryStatus({
        isError: true,
        message: 'Could not auto-detect Steam folder on this PC. Please set it manually.',
      });
    }
  }, []);

  const handleReinstallBetterSteamTools = useCallback(async (optionsOrZipUrl = null) => {
    if (!window.__TAURI_INTERNALS__) {
      throw new Error('BetterSteamTools installation is only available in the desktop app.');
    }
    const opts =
      typeof optionsOrZipUrl === 'string'
        ? { zipUrl: optionsOrZipUrl }
        : (optionsOrZipUrl && typeof optionsOrZipUrl === 'object' ? optionsOrZipUrl : {});
    const effectiveFolder = customSteamFolder || steamSnapshot?.steamRoot || null;
    return await invoke('install_better_steam_tools', {
      steamFolder: effectiveFolder,
      zipUrl: opts.zipUrl || null,
      expectedSha256: opts.expectedSha256 || null,
      version: opts.version || null,
      remoteZipSha: opts.remoteZipSha || null,
    });
  }, [customSteamFolder, steamSnapshot]);

  const handleClearSteamDownloadCache = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) {
      throw new Error('Steam download cache clearing is only available in the desktop app.');
    }
    const effectiveFolder = customSteamFolder || steamSnapshot?.steamRoot || null;
    try {
      return await invoke('clear_steam_download_cache', {
        steamFolder: effectiveFolder,
      });
    } finally {
      setSteamScanRequest((request) => request + 1);
    }
  }, [customSteamFolder, steamSnapshot]);

  const removeSteamGame = useCallback(async (appId, { preserveArtwork = false, keepLua = true } = {}) => {
    if (!window.__TAURI_INTERNALS__) throw new Error('File removal is only available in the DeadStream desktop app.');
    const numId = Number(appId);
    const directGame = getDirectGame(numId);
    const customDir = getDirectGameFolderPath(numId);
    const customExe = getDirectGameExecutablePath(numId);
    try {
      if (!preserveArtwork) await removeCachedArtworkForGame(numId);
      const receipt = await invoke('remove_steam_game', {
        appId: numId,
        steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
        customPath: customExe || customDir || null,
        customDir: customDir || null,
        gid: directGame?.gid ? String(directGame.gid) : null,
        downloadUrl: directGame?.downloadUrl || null,
        keepLua: Boolean(keepLua),
      });
      if (directGame || customDir || customExe || !keepLua) {
        removeDirectGame(numId);
      }
      setInstalledGameIds((current) => {
        const next = new Set(current);
        next.delete(numId);
        next.delete(String(numId));
        return next;
      });
      return receipt;
    } finally {
      setSteamScanRequest((request) => request + 1);
    }
  }, [customSteamFolder, steamSnapshot, setInstalledGameIds]);

  const executeInstall = useCallback(async (gameOrAppId, targetSteamFolder, options = {}) => {
    const game = typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId : null;
    const appId = Number(game ? game.appId : gameOrAppId);
    if (!isValidGameId(appId)) return;

    const candidateName = (game?.title || game?.name || '').trim();
    if (!isFallbackTitle(candidateName)) {
      setSteamAppDetails((current) => {
        if (current[appId]?.name === candidateName) return current;
        return {
          ...current,
          [appId]: { ...(current[appId] || {}), appId, name: candidateName, lookupSucceeded: true },
        };
      });
    }
    const allowPlaceholder = Boolean(options?.allowPlaceholder);

    setHiddenGameIds((current) => {
      const next = new Set(current);
      next.delete(appId);
      return next;
    });

    if (allowPlaceholder) {
      setLibraryGameIds((current) => new Set(current).add(appId));
    }

    const effectiveFolder = targetSteamFolder || customSteamFolder || steamSnapshot?.steamRoot || null;

    if (window.__TAURI_INTERNALS__) {
      try {
        const receipt = await invoke('install_steam_game', {
          appId,
          steamFolder: effectiveFolder,
          includeManifests: Boolean(includeManifests),
          backendUrl: backendApiUrl || null,
          allowPlaceholder,
        });

        if (receipt && receipt.isPlaceholder && !receipt.success) {
          // Safeguard: Unverified placeholder game detected! Prompt user before adding to library.
          setPlaceholderPrompt({
            game: game || { appId, title: `App ${appId}` },
            targetFolder: effectiveFolder,
            appId,
            reason: receipt.placeholderReason,
          });
          return receipt;
        }

        if (receipt && receipt.success) {
          setLibraryGameIds((current) => new Set(current).add(appId));
          const resolvedTitle =
            game?.title ||
            game?.name ||
            receipt?.gameTitle ||
            `App ${appId}`;
          invoke('auto_restore_game_save_on_install', {
            appId: Number(appId),
            title: String(resolvedTitle),
          }).catch(() => {});
        }
        return receipt;
      } catch (err) {
        console.error('Failed to download and install game files:', err);
        setLibraryGameIds((current) => {
          const next = new Set(current);
          next.delete(appId);
          return next;
        });
        setHiddenGameIds((current) => new Set(current).add(appId));
        throw err;
      } finally {
        setSteamScanRequest((request) => request + 1);
      }
    } else {
      setLibraryGameIds((current) => new Set(current).add(appId));
      setInstalledGameIds((current) => new Set(current).add(appId));
    }
  }, [customSteamFolder, steamSnapshot, includeManifests, backendApiUrl, setHiddenGameIds, setLibraryGameIds, setInstalledGameIds]);

  const confirmPlaceholderInstall = useCallback(async () => {
    if (!placeholderPrompt) return;
    const { game, targetFolder } = placeholderPrompt;
    setPlaceholderPrompt(null);
    await executeInstall(game, targetFolder, { allowPlaceholder: true });
  }, [placeholderPrompt, executeInstall]);

  const cancelPlaceholderInstall = useCallback(() => {
    if (!placeholderPrompt) return;
    const { appId } = placeholderPrompt;
    setPlaceholderPrompt(null);
    setLibraryGameIds((current) => {
      const next = new Set(current);
      next.delete(appId);
      return next;
    });
  }, [placeholderPrompt, setLibraryGameIds]);

  const toggleLibrary = useCallback(async (gameOrAppId) => {
    const game = typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId : null;
    const appId = Number(game ? game.appId : gameOrAppId);
    if (!isValidGameId(appId) || libraryToggleInFlightRef.current.has(appId)) return;
    libraryToggleInFlightRef.current.add(appId);

    try {
      const candidateName = (game?.title || game?.name || '').trim();
      if (!isFallbackTitle(candidateName)) {
        setSteamAppDetails((current) => {
          if (current[appId]?.name === candidateName) return current;
          return {
            ...current,
            [appId]: { ...(current[appId] || {}), appId, name: candidateName, lookupSucceeded: true },
          };
        });
      }

      const isInLibrary =
        libraryGameIdsForUi.has(appId) ||
        libraryGameIdsForUi.has(String(appId)) ||
        libraryGameIds.has(appId) ||
        libraryGameIds.has(String(appId));

      if (isInLibrary) {
        if (window.__TAURI_INTERNALS__) {
          await removeSteamGame(appId, { preserveArtwork: false, keepLua: false });
        }
        setHiddenGameIds((current) => new Set(current).add(appId));
        setLibraryGameIds((current) => {
          const next = new Set(current);
          next.delete(appId);
          next.delete(String(appId));
          return next;
        });
        setInstalledGameIds((current) => {
          const next = new Set(current);
          next.delete(appId);
          next.delete(String(appId));
          return next;
        });
        setSteamScanRequest((request) => request + 1);
        return;
      }

      let targetFolder = customSteamFolder || steamSnapshot?.steamRoot;
      if (window.__TAURI_INTERNALS__) {
        let folderValid = false;
        if (targetFolder) {
          try {
            const valid = await invoke('validate_steam_folder', { path: targetFolder });
            targetFolder = valid;
            folderValid = true;
          } catch {
            folderValid = false;
          }
        }

        if (!folderValid) {
          try {
            const detected = await invoke('detect_steam_folder');
            if (detected) {
              targetFolder = detected;
              setCustomSteamFolder(detected);
              folderValid = true;
            }
          } catch {
            folderValid = false;
          }
        }

        if (!folderValid) {
          setPendingSteamFolderInstall(game || appId);
          return;
        }
      }

      await executeInstall(game || appId, targetFolder);
    } finally {
      libraryToggleInFlightRef.current.delete(appId);
    }
  }, [libraryGameIdsForUi, libraryGameIds, removeSteamGame, customSteamFolder, steamSnapshot, executeInstall, setHiddenGameIds, setLibraryGameIds, setInstalledGameIds]);

  return {
    steamSnapshot,
    steamAppDetails,
    setSteamAppDetails,
    steamScanStatus,
    setSteamScanStatus,
    customSteamFolder,
    setCustomSteamFolder,
    steamDirectoryStatus,
    pendingSteamFolderInstall,
    setPendingSteamFolderInstall,
    steamScanError,
    steamScanRequest,
    setSteamScanRequest,
    includeManifests,
    setIncludeManifests,
    installingGameIds,
    setInstallingGameIds,
    installError,
    setInstallError,
    handleSteamDirectoryChange,
    handleBrowseSteamDirectory,
    handleAutoDetectSteamDirectory,
    handleReinstallBetterSteamTools,
    handleClearSteamDownloadCache,
    removeSteamGame,
    executeInstall,
    toggleLibrary,
    placeholderPrompt,
    setPlaceholderPrompt,
    confirmPlaceholderInstall,
    cancelPlaceholderInstall,
    steamLibraryIds,
    steamInstalledIds,
    steamLuaIds,
    steamLibraryAppIds,
    steamStatsById,
    steamLibraryGames,
    steamRecentGames,
    libraryGameIdsForUi,
    libraryCatalogGames,
    featuredGames: libraryCatalogGames,
  };
}
