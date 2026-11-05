import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isValidGameId } from '../lib/gameIds';
import { useProfiles } from '../hooks/useProfiles';
import { clearArtworkCache as clearArtworkCacheEntries, removeCachedArtworkForGame } from '../lib/gameMedia';
import { toGame } from '../data/gameCatalog';
import {
  getDirectGames,
  getDirectGame,
  getDirectGamePath,
  isDirectGameInstalled,
  saveDirectGame,
  removeDirectGame,
  syncWithAria2List,
} from '../lib/directGames';
import { aria2Engine } from '../lib/aria2';
import {
  formatSteamPlaytime,
  initialSteamScanStatus,
  loadBackendApiUrl,
  loadBooleanPreference,
  loadCachedSteamAppDetails,
  loadCachedSteamLibrary,
  loadCustomSteamFolder,
  loadLastPlayedAt,
  loadStartupPage,
  normalizeLocalSteamGame,
  STEAM_APP_DETAILS_CACHE_KEY,
  STEAM_LIBRARY_CACHE_KEY,
} from '../lib/preferences';
import AppShell from './AppShell';

const normalizeSteamSnapshot = (payload) => {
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

  return {
    steamFound: payload?.steamFound === true,
    steamRoot: typeof payload?.steamRoot === 'string' ? payload.steamRoot : null,
    luaFolderFound: payload?.luaFolderFound === true,
    accountName: typeof payload?.accountName === 'string' ? payload.accountName : null,
    luaAppIds,
    libraryAppIds,
    installedAppIds,
    gameStats,
    recentGames,
    scannedAt: Number(payload?.scannedAt) || Date.now() / 1000,
  };
};

export default function MainApp() {
  const [startupPage, setStartupPage] = useState(loadStartupPage);
  const [activeTab, setActiveTab] = useState(loadStartupPage);
  const [mountedTabs, setMountedTabs] = useState(() => new Set([loadStartupPage()]));
  const profileManager = useProfiles();
  const {
    activeProfile,
    activeProfileId,
    createProfile,
    deleteActiveProfile,
    favoriteGameIds,
    hiddenGameIds,
    libraryGameIds,
    profiles,
    selectProfile,
    setFavoriteGameIds,
    setHiddenGameIds,
    setLibraryGameIds,
    setShowInstalledGames,
    showInstalledGames,
    updateActiveProfile,
  } = profileManager;
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => loadBooleanPreference('deadsteam:compact-sidebar'));
  const [isCompactWindow, setIsCompactWindow] = useState(() => window.innerWidth < 920);
  const sidebarCollapsed = isSidebarCollapsed || isCompactWindow;
  const [isMaximized, setIsMaximized] = useState(false);
  const [frostedSidebar, setFrostedSidebar] = useState(() => loadBooleanPreference('deadsteam:frosted-sidebar'));
  const [autoRotate, setAutoRotate] = useState(() => loadBooleanPreference('deadsteam:auto-rotate', true));
  const [reduceMotion, setReduceMotion] = useState(() => loadBooleanPreference('deadsteam:reduce-motion', window.matchMedia('(prefers-reduced-motion: reduce)').matches));
  const [runningGameIds, setRunningGameIds] = useState(() => new Set());
  const [gameActionIds, setGameActionIds] = useState(() => new Set());
  const [launchError, setLaunchError] = useState('');
  const [installedGameIds, setInstalledGameIds] = useState(() => new Set());
  const [directGames, setDirectGames] = useState(() => getDirectGames());
  const directInstalledIds = useMemo(() => {
    return new Set(
      directGames
        .filter((g) => g.status === 'installed')
        .map((g) => Number(g.appId))
    );
  }, [directGames]);
  const directGamesMap = useMemo(() => {
    return new Map(directGames.map((g) => [Number(g.appId), g]));
  }, [directGames]);
  const allInstalledGameIds = useMemo(() => {
    return new Set([...installedGameIds, ...directInstalledIds]);
  }, [installedGameIds, directInstalledIds]);
  const [executableStatus, setExecutableStatus] = useState(() => ({}));

  const [lastPlayedAt, setLastPlayedAt] = useState(loadLastPlayedAt);
  const [backendApiUrl, setBackendApiUrl] = useState(loadBackendApiUrl);
  const [isApiOffline, setIsApiOffline] = useState(false);
  const [newsItems, setNewsItems] = useState([]);
  const [newsStatus, setNewsStatus] = useState('loading');
  const [steamSnapshot, setSteamSnapshot] = useState(loadCachedSteamLibrary);
  const [steamAppDetails, setSteamAppDetails] = useState(loadCachedSteamAppDetails);
  const [steamScanStatus, setSteamScanStatus] = useState(initialSteamScanStatus);
  const [customSteamFolder, setCustomSteamFolder] = useState(loadCustomSteamFolder);
  const [steamDirectoryStatus, setSteamDirectoryStatus] = useState(null);
  const [pendingSteamFolderInstall, setPendingSteamFolderInstall] = useState(null);
  const [steamScanError, setSteamScanError] = useState('');
  const [steamScanRequest, setSteamScanRequest] = useState(0);
  const [includeManifests, setIncludeManifests] = useState(() => loadBooleanPreference('deadsteam:include-manifests', true));
  const [installingGameIds, setInstallingGameIds] = useState(() => new Set());
  const [installError, setInstallError] = useState('');
  const [preferAutoBypass, setPreferAutoBypass] = useState(() => loadBooleanPreference('deadsteam:prefer-auto-bypass', false));
  const [pendingBypassGame, setPendingBypassGame] = useState(null);
  const [applyingBypass, setApplyingBypass] = useState(false);
  const [bypassError, setBypassError] = useState('');
  const previousActiveTabRef = useRef(activeTab);
  const steamLibraryIds = useMemo(() => new Set([
    ...(steamSnapshot?.luaAppIds || []),
    ...(steamSnapshot?.libraryAppIds || []),
    ...(steamSnapshot?.installedAppIds || []),
    ...(steamSnapshot?.gameStats || []).map((game) => game.appId),
  ].map(Number).filter(isValidGameId)), [steamSnapshot]);
  const steamInstalledIds = useMemo(() => new Set(
    (steamSnapshot?.installedAppIds || []).map(Number).filter(isValidGameId),
  ), [steamSnapshot?.installedAppIds]);
  const steamLuaIds = useMemo(() => new Set(
    (steamSnapshot?.luaAppIds || []).map(Number).filter(isValidGameId),
  ), [steamSnapshot?.luaAppIds]);
  const steamLibraryAppIds = useMemo(() => new Set(
    (steamSnapshot?.libraryAppIds || []).map(Number).filter(isValidGameId),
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
      return toGame({
        ...details,
        appId,
        name: details?.name || directGamesMap.get(Number(appId))?.title || `Game ${appId}`,
        playtimeMinutes,
        playtimeTwoWeeksMinutes: Number(activity?.playtimeTwoWeeksMinutes) || 0,
        lastPlayedAt: Number(activity?.lastPlayedAt) || 0,
        playtime: formatSteamPlaytime(playtimeMinutes),
      });
    });
  }, [steamAppDetails, steamLibraryIds, steamStatsById, directGamesMap]);
  const steamRecentGames = useMemo(() => {
    const knownGames = new Map(steamLibraryGames.map((game) => [game.appId, game]));
    return (steamSnapshot?.recentGames || []).flatMap((activity) => {
      const appId = Number(activity.appId);
      const knownGame = knownGames.get(appId);
      const details = steamAppDetails[appId];
      const name = details?.name || knownGame?.name || directGamesMap.get(Number(appId))?.title || `Steam game ${appId}`;
      if (!isValidGameId(appId)) return [];
      return [normalizeLocalSteamGame({ ...(knownGame || {}), ...details, ...activity, appId, name })].filter(Boolean);
    }).slice(0, 20);
  }, [steamAppDetails, steamLibraryGames, steamSnapshot, directGamesMap]);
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
      return toGame({
        ...(game || {}),
        ...details,
        appId,
        name: details?.name || game?.name || directGamesMap.get(Number(appId))?.title || `Steam game ${appId}`,
        playtimeMinutes,
        playtimeTwoWeeksMinutes: Number(stats?.playtimeTwoWeeksMinutes) || 0,
        lastPlayedAt: Number(stats?.lastPlayedAt) || 0,
        playtime: formatSteamPlaytime(playtimeMinutes),
      });
    });
  }, [libraryGameIdsForUi, steamAppDetails, steamLibraryGames, steamStatsById, directGamesMap]);
  const featuredGames = libraryCatalogGames;

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;

    const runChecks = async () => {
      const directIds = directGames.map((g) => Number(g.appId)).filter(Boolean);
      const list = [...new Set([...allInstalledGameIds, ...directIds])];
      if (list.length === 0) return;

      const updates = {};
      for (const appId of list) {
        const customPath = getDirectGamePath(appId);
        const game = libraryCatalogGames.find((g) => Number(g.appId) === Number(appId));
        try {
          const res = await invoke('check_game_executable', {
            appId: Number(appId),
            steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
            customPath: customPath || null,
            gameName: game?.title || game?.name || null,
          });
          updates[appId] = Boolean(res?.found);

          if (customPath && res?.directory) {
            const direct = getDirectGame(appId);
            if (direct && (direct.status !== 'installed' || direct.hasExecutable !== Boolean(res?.found))) {
              saveDirectGame({
                appId,
                status: 'installed',
                hasExecutable: Boolean(res?.found),
                executablePath: res?.executable || null,
              });
            }
          }
        } catch {
          updates[appId] = false;
        }
      }

      if (active && Object.keys(updates).length > 0) {
        setExecutableStatus((prev) => ({ ...prev, ...updates }));
      }
    };

    runChecks();
    const interval = setInterval(runChecks, 3500);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [allInstalledGameIds, directGames, libraryCatalogGames, customSteamFolder, steamSnapshot]);

  useEffect(() => {
    const handleUpdate = (e) => {
      setDirectGames(Array.isArray(e?.detail) ? e.detail : getDirectGames());
    };
    window.addEventListener('deadsteam:direct-games-updated', handleUpdate);
    return () => window.removeEventListener('deadsteam:direct-games-updated', handleUpdate);
  }, []);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;

    const checkDownloads = async () => {
      try {
        const list = await aria2Engine.listDownloads();
        if (active && Array.isArray(list)) {
          await syncWithAria2List(list, async (appId, customPath, title) => {
            return await invoke('check_game_executable', {
              appId: Number(appId),
              customPath,
              gameName: title,
            });
          });
        }
      } catch {}
    };

    checkDownloads();
    const interval = setInterval(checkDownloads, 2000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const appRootRef = useRef(null);
  const gameActionIdsRef = useRef(new Set());
  const resizeStatusTimer = useRef(null);

  const navigateToTab = (tab) => {
    setMountedTabs((current) => current.has(tab) ? current : new Set([...current, tab]));
    setActiveTab(tab);
  };

  useEffect(() => {
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
    const controller = new AbortController();
    setNewsStatus('loading');
    fetch(`${baseUrl}/api/news`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
      .then((response) => {
        if (!response.ok) throw new Error(`DeadSteam News returned ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (payload?.success !== true || !Array.isArray(payload.results)) {
          throw new Error('DeadSteam News returned an invalid response');
        }
        const results = payload.results.filter((item) =>
          item && typeof item.id === 'string' && typeof item.title === 'string' &&
          typeof item.category === 'string',
        );
        if (!controller.signal.aborted) {
          setNewsItems(results);
          setNewsStatus('ready');
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.warn('Unable to load DeadSteam News:', error);
        setNewsItems([]);
        setNewsStatus('offline');
      });
    return () => controller.abort();
  }, [backendApiUrl]);

  useEffect(() => {
    const root = appRootRef.current;
    if (!root) return undefined;
    let measureFrame = 0;
    let resizeEndTimer = 0;
    let hasInitialObservation = false;
    const scheduleCompactCheck = () => {
      if (measureFrame) return;
      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = 0;
        setIsCompactWindow((current) => {
          const compact = current ? root.clientWidth < 980 : root.clientWidth < 920;
          return current === compact ? current : compact;
        });
      });
    };
    const measureWindow = () => {
      if (!hasInitialObservation) {
        hasInitialObservation = true;
        scheduleCompactCheck();
        return;
      }
      if (root.dataset.windowResizing !== 'true') root.setAttribute('data-window-resizing', 'true');
      window.clearTimeout(resizeEndTimer);
      // Native window resize notifications can arrive in uneven bursts. Keep
      // the lightweight resize styles in place until resizing has genuinely
      // settled so blur effects do not repeatedly re-enable mid-drag.
      resizeEndTimer = window.setTimeout(() => {
        root.removeAttribute('data-window-resizing');
      }, 360);
      scheduleCompactCheck();
    };
    const observer = new ResizeObserver(measureWindow);
    observer.observe(root);
    scheduleCompactCheck();
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(measureFrame);
      window.clearTimeout(resizeEndTimer);
      root.removeAttribute('data-window-resizing');
    };
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten;
    const appWindow = getCurrentWindow();
    appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); });
    appWindow.onResized(() => {
      window.clearTimeout(resizeStatusTimer.current);
      resizeStatusTimer.current = window.setTimeout(() => {
        appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); }).catch((error) => {
          console.error('Unable to read window state:', error);
        });
      }, 160);
    }).then((dispose) => {
      if (active) unlisten = dispose;
      else dispose();
    });
    return () => {
      active = false;
      unlisten?.();
      clearTimeout(resizeStatusTimer.current);
    };
  }, []);

  const toggleMaximize = async () => {
    const appWindow = getCurrentWindow();
    try {
      await appWindow.toggleMaximize();
      setIsMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.error('Unable to toggle window size:', error);
    }
  };

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:frosted-sidebar', String(frostedSidebar)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [frostedSidebar]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:compact-sidebar', String(isSidebarCollapsed)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [isSidebarCollapsed]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:auto-rotate', String(autoRotate)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [autoRotate]);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = String(reduceMotion);
    try { window.localStorage.setItem('deadsteam:reduce-motion', String(reduceMotion)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
    return () => { delete document.documentElement.dataset.reduceMotion; };
  }, [reduceMotion]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:startup-page', startupPage); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [startupPage]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    invoke('take_pending_show_installed_games')
      .then((enabled) => {
        if (typeof enabled === 'boolean') setShowInstalledGames(enabled);
      })
      .catch((error) => console.warn('Could not apply the installed-games installer option:', error));
  }, []);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    invoke('set_show_installed_games_preference', { enabled: showInstalledGames })
      .catch((error) => console.warn('Could not sync the installed-games preference:', error));
  }, [showInstalledGames]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:library', JSON.stringify([...libraryGameIds])); }
    catch { /* Keep library controls usable for this session if storage is unavailable. */ }
  }, [libraryGameIds]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:favorites', JSON.stringify([...favoriteGameIds])); }
    catch { /* Keep favorite controls usable for this session if storage is unavailable. */ }
  }, [favoriteGameIds]);

  useEffect(() => {
    try { window.localStorage.setItem(STEAM_APP_DETAILS_CACHE_KEY, JSON.stringify(steamAppDetails)); }
    catch { /* Keep resolved names available for this session. */ }
  }, [steamAppDetails]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:last-played', JSON.stringify(lastPlayedAt)); }
    catch { /* Keep last-played labels usable for this session if storage is unavailable. */ }
  }, [lastPlayedAt]);

  useEffect(() => {
    const trimmed = backendApiUrl.trim().replace(/\/$/, '');
    try { window.localStorage.setItem('deadsteam:backend-api-url', trimmed); }
    catch { /* Keep the configured endpoint usable for this session. */ }
    if (window.__TAURI_INTERNALS__) {
      invoke('set_backend_api_url', { url: trimmed }).catch(() => {});
    }
  }, [backendApiUrl]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/+$/, '');
    setIsApiOffline(false);

    const timeout = window.setTimeout(() => controller.abort(), 5000);
    fetch(`${baseUrl}/api/health`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
      .then((response) => {
        if (!response.ok) throw new Error(`API health check returned ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (payload?.success !== true) throw new Error('API health check returned an invalid response');
        if (active) setIsApiOffline(false);
      })
      .catch(() => {
        if (active) setIsApiOffline(true);
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [backendApiUrl]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:include-manifests', JSON.stringify(includeManifests)); }
    catch { /* Keep preference in memory for this session if storage is unavailable. */ }
  }, [includeManifests]);

  useEffect(() => {
    try {
      if (customSteamFolder) {
        window.localStorage.setItem('deadsteam:custom-steam-folder', customSteamFolder);
      } else {
        window.localStorage.removeItem('deadsteam:custom-steam-folder');
      }
    } catch { /* Keep preference in memory for this session if storage is unavailable. */ }
  }, [customSteamFolder]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    if (!customSteamFolder) {
      invoke('detect_steam_folder')
        .then((detected) => {
          if (detected) {
            setCustomSteamFolder(detected);
          }
        })
        .catch(() => {});
    }
  }, []);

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
        setInstalledGameIds(new Set(snapshot.installedAppIds));
        setLastPlayedAt(Object.fromEntries(snapshot.recentGames.map((game) => [game.appId, Number(game.lastPlayedAt) * 1000])));
        setSteamScanStatus(snapshot.steamFound ? 'ready' : 'not-found');
        try { window.localStorage.setItem(STEAM_LIBRARY_CACHE_KEY, JSON.stringify(snapshot)); }
        catch { /* Keep the Steam list available in memory for this session. */ }
      })
      .catch((error) => {
        if (!active) return;
        setSteamScanStatus(hasCachedSteamData ? 'cached' : 'error');
        setSteamScanError(String(error?.message || error || 'Steam scan failed'));
      });

    return () => { active = false; };
  }, [steamScanRequest, customSteamFolder]);

  useEffect(() => {
    const previousTab = previousActiveTabRef.current;
    previousActiveTabRef.current = activeTab;
    if (activeTab === 'library' && previousTab !== 'library') {
      // Route library visits through the same full disk scan used at startup
      // and after installs. That scan reads all Steam libraries and Lua files
      // once, avoiding one manifest walk per game ID.
      if (window.__TAURI_INTERNALS__) {
        setSteamScanRequest((request) => request + 1);
      }
    }
  }, [activeTab]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;
    const refreshRunningGames = () => {
      invoke('get_running_game_ids')
        .then((appIds) => {
          if (!active || !Array.isArray(appIds)) return;
          setRunningGameIds(new Set(appIds.map(Number).filter(isValidGameId)));
        })
        .catch((error) => {
          if (active) console.warn('Could not refresh running games:', error);
        });
    };
    refreshRunningGames();
    const interval = window.setInterval(refreshRunningGames, 1500);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
    const appIds = [...new Set([
      ...(steamSnapshot?.luaAppIds || []),
      ...(steamSnapshot?.libraryAppIds || []),
      ...(steamSnapshot?.installedAppIds || []),
      ...(steamSnapshot?.gameStats || []).map((game) => game.appId),
      ...(steamSnapshot?.recentGames || []).map((game) => game.appId),
      ...libraryGameIds,
    ].map(Number).filter(isValidGameId))].filter((appId) => !steamAppDetails[appId]?.name);
    if (!baseUrl || !appIds.length) return undefined;

    let active = true;
    const controller = new AbortController();
    const batches = [];
    for (let index = 0; index < appIds.length; index += 100) batches.push(appIds.slice(index, index + 100));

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
        const results = outcomes.flatMap((outcome) => outcome.status === 'fulfilled' ? outcome.value : []);
        if (!results.length) throw new Error('No Steam game details could be loaded');
        setSteamAppDetails((current) => {
          const next = { ...current };
          results.flat().forEach((game) => {
            if (!isValidGameId(game?.appId) || typeof game?.name !== 'string' || !game.name.trim()) return;
            next[game.appId] = { appId: game.appId, name: game.name.trim(), lookupSucceeded: game.lookupSucceeded !== false };
          });
          return next;
        });
      })
      .catch((error) => {
        if (active && error?.name !== 'AbortError') console.warn('Unable to resolve some Steam game names:', error);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [backendApiUrl, libraryGameIds, steamSnapshot]);

  const minimizeWindow = () => getCurrentWindow().minimize();
  const closeWindow = () => getCurrentWindow().close();
  const handlePreferAutoBypassChange = (enabled) => {
    setPreferAutoBypass(enabled);
    try {
      window.localStorage.setItem('deadsteam:prefer-auto-bypass', String(enabled));
    } catch { /* LocalStorage access fallback */ }
  };

  const askToInstallBypass = !preferAutoBypass;

  const handleAskToInstallBypassChange = (enabled) => {
    const autoBypass = !enabled;
    setPreferAutoBypass(autoBypass);
    try {
      window.localStorage.setItem('deadsteam:prefer-auto-bypass', String(autoBypass));
    } catch { /* LocalStorage access fallback */ }
  };

  const executeLaunch = async (appId) => {
    const game = libraryCatalogGames.find((item) => Number(item.appId) === appId);
    const customPath = getDirectGamePath(appId);
    let launchOptions = '';
    try {
      launchOptions = window.localStorage.getItem(`deadsteam:launch-options:${appId}`) || '';
    } catch { /* Launch without saved options when local storage is unavailable. */ }
    await invoke('launch_game', {
      appId,
      steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      gameName: game?.title || game?.name || null,
      launchOptions,
      customPath: customPath || null,
    });
    setRunningGameIds((current) => new Set(current).add(appId));
    setLastPlayedAt((current) => ({ ...current, [appId]: Date.now() }));
  };

  const handleApplyBypass = async (preferByDefault) => {
    if (!pendingBypassGame) return;
    const { appId } = pendingBypassGame;
    setApplyingBypass(true);
    setBypassError('');
    try {
      if (preferByDefault) {
        handlePreferAutoBypassChange(true);
      }
      const steamFolder = customSteamFolder || steamSnapshot?.steamRoot || null;
      await invoke('install_game_bypass', {
        appId,
        steamFolder,
      });
      setPendingBypassGame(null);
      await executeLaunch(appId);
    } catch (err) {
      setBypassError(String(err?.message || err || 'Failed to apply game bypass.'));
    } finally {
      setApplyingBypass(false);
    }
  };

  const handleCancelBypass = () => {
    if (applyingBypass) return;
    setPendingBypassGame(null);
    setBypassError('');
  };

  const toggleRunning = async (appIdValue) => {
    const appId = Number(appIdValue);
    if (!isValidGameId(appId) || gameActionIdsRef.current.has(appId)) return false;

    const wasRunning = runningGameIds.has(appId);
    gameActionIdsRef.current.add(appId);
    setGameActionIds((current) => new Set(current).add(appId));
    setLaunchError('');
    try {
      if (window.__TAURI_INTERNALS__) {
        if (wasRunning) {
          await invoke('stop_game', { appId });
          setRunningGameIds((current) => {
            const next = new Set(current);
            next.delete(appId);
            return next;
          });
        } else {
          const customPath = getDirectGamePath(appId);
          if (!allInstalledGameIds.has(appId) && !customPath) {
            throw new Error('This game is not installed in the selected Steam libraries.');
          }

          if (customPath) {
            const check = await invoke('check_game_executable', {
              appId,
              customPath,
              gameName: libraryCatalogGames.find((item) => Number(item.appId) === appId)?.title || null,
            });
            if (!check.found) {
              throw new Error('Could not find a game executable. Please browse local files to locate the game or run setup.');
            }
            await executeLaunch(appId);
            return true;
          }

          const steamFolder = customSteamFolder || steamSnapshot?.steamRoot || null;

          // Check if game bypass is already applied to this installed game
          let isBypassApplied = false;
          try {
            isBypassApplied = await invoke('is_game_bypass_applied', {
              appId,
              steamFolder,
            });
          } catch {
            isBypassApplied = false;
          }

          // If not yet applied, check if a bypass is available via backend API
          let availableBypass = null;
          if (!isBypassApplied) {
            try {
              const bypassInfo = await invoke('check_game_bypass', { appId });
              if (bypassInfo?.success && Array.isArray(bypassInfo.files) && bypassInfo.files.length > 0) {
                availableBypass = bypassInfo;
              }
            } catch {
              availableBypass = null;
            }
          }

          if (availableBypass) {
            let preferAuto = false;
            try {
              preferAuto = window.localStorage.getItem('deadsteam:prefer-auto-bypass') === 'true';
            } catch {
              preferAuto = false;
            }

            if (preferAuto) {
              // Automatically apply bypass without prompting
              await invoke('install_game_bypass', {
                appId,
                steamFolder,
              });
              await executeLaunch(appId);
              return true;
            } else {
              // Prompt user with Game Bypass Dialog on first launch
              const game = libraryCatalogGames.find((item) => Number(item.appId) === appId) || { appId, title: `Game ${appId}` };
              setPendingBypassGame({
                appId,
                game,
                bypassInfo: availableBypass,
              });
              return false;
            }
          }

          // If bypass is already applied or none is available, launch immediately
          await executeLaunch(appId);
        }
      } else {
        setRunningGameIds((current) => {
          const next = new Set(current);
          if (wasRunning) next.delete(appId);
          else next.add(appId);
          return next;
        });
        if (!wasRunning) setLastPlayedAt((current) => ({ ...current, [appId]: Date.now() }));
      }
      return true;
    } catch (error) {
      setLaunchError(String(error?.message || error || 'The game action failed.'));
      return false;
    } finally {
      gameActionIdsRef.current.delete(appId);
      setGameActionIds((current) => {
        const next = new Set(current);
        next.delete(appId);
        return next;
      });
    }
  };
  const installGame = (_appId) => {
    // Currently reserved for a different function; does nothing for now.
  };
  const handleSteamDirectoryChange = async (value) => {
    const trimmed = (value || '').trim();
    setCustomSteamFolder(trimmed);
    if (!trimmed) {
      setSteamDirectoryStatus(null);
      setSteamScanRequest((r) => r + 1);
      return;
    }
    if (window.__TAURI_INTERNALS__) {
      try {
        const canonical = await invoke('validate_steam_folder', { path: trimmed });
        setCustomSteamFolder(canonical);
        invoke('set_steam_folder_registry', { path: canonical }).catch(() => {});
        setSteamDirectoryStatus({ isError: false, message: `Valid Steam folder: ${canonical}` });
        setSteamScanRequest((r) => r + 1);
      } catch (err) {
        setSteamDirectoryStatus({ isError: true, message: String(err?.message || err || 'Invalid Steam installation.') });
      }
    }
  };

  const handleBrowseSteamDirectory = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const selected = await invoke('pick_steam_folder');
      if (selected) {
        await handleSteamDirectoryChange(selected);
      }
    } catch (err) {
      console.error('Failed to browse folder:', err);
    }
  };

  const handleAutoDetectSteamDirectory = async () => {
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
      setSteamDirectoryStatus({ isError: true, message: 'Could not auto-detect Steam folder on this PC. Please set it manually.' });
    }
  };

  const handleReinstallBetterSteamTools = async (customZipUrl = null) => {
    if (!window.__TAURI_INTERNALS__) {
      throw new Error('BetterSteamTools installation is only available in the desktop app.');
    }
    const effectiveFolder = customSteamFolder || steamSnapshot?.steamRoot || null;
    return await invoke('install_better_steam_tools', {
      steamFolder: effectiveFolder,
      zipUrl: customZipUrl || null,
    });
  };

  const removeSteamGame = async (appId, { preserveArtwork = false } = {}) => {
    if (!window.__TAURI_INTERNALS__) throw new Error('File removal is only available in the DeadSteam desktop app.');
    const numId = Number(appId);
    const customPath = getDirectGamePath(numId);
    try {
      if (!preserveArtwork) await removeCachedArtworkForGame(numId);
      const receipt = await invoke('remove_steam_game', {
        appId: numId,
        steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
        customPath: customPath || null,
      });
      if (customPath) {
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
  };

  const openGameFiles = async (appId) => {
    if (!window.__TAURI_INTERNALS__) throw new Error('Opening game folders is only available in the DeadSteam desktop app.');
    const customPath = getDirectGamePath(appId);
    return await invoke('open_game_folder', {
      appId: Number(appId),
      steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      customPath: customPath || null,
    });
  };

  const createDesktopShortcut = async (appId, gameName) => {
    if (!window.__TAURI_INTERNALS__) throw new Error('Desktop shortcuts are only available in the DeadSteam desktop app.');
    const customPath = getDirectGamePath(appId);
    return await invoke('create_game_desktop_shortcut', {
      appId: Number(appId),
      gameName: String(gameName || '').trim(),
      steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      customPath: customPath || null,
    });
  };

  const executeInstall = async (gameOrAppId, targetSteamFolder) => {
    const game = typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId : null;
    const appId = Number(game ? game.appId : gameOrAppId);
    if (!isValidGameId(appId)) return;

    if (game && (game.name || game.title)) {
      setSteamAppDetails((current) => ({
        ...current,
        [appId]: {
          ...current[appId],
          appId,
          name: String(game.name || game.title).trim(),
        },
      }));
    }

    setHiddenGameIds((current) => {
      const next = new Set(current);
      next.delete(appId);
      try { window.localStorage.setItem('deadsteam:hidden-lua-apps', JSON.stringify([...next])); } catch {}
      return next;
    });
    setLibraryGameIds((current) => new Set(current).add(appId));

    const effectiveFolder = targetSteamFolder || customSteamFolder || steamSnapshot?.steamRoot || null;

    if (window.__TAURI_INTERNALS__) {
      try {
        const receipt = await invoke('install_steam_game', {
          appId,
          steamFolder: effectiveFolder,
          includeManifests: Boolean(includeManifests),
          backendUrl: backendApiUrl || null,
        });

        if (receipt && receipt.success) {
          setInstalledGameIds((current) => new Set(current).add(appId));
        }
      } catch (err) {
        console.error('Failed to download and install game files:', err);
        setLibraryGameIds((current) => {
          const next = new Set(current);
          next.delete(appId);
          return next;
        });
        setHiddenGameIds((current) => {
          const next = new Set(current).add(appId);
          try { window.localStorage.setItem('deadsteam:hidden-lua-apps', JSON.stringify([...next])); } catch {}
          return next;
        });
        throw err;
      } finally {
        setSteamScanRequest((request) => request + 1);
      }
    } else {
      setInstalledGameIds((current) => new Set(current).add(appId));
    }
  };

  const toggleLibrary = async (gameOrAppId) => {
    const game = typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId : null;
    const appId = Number(game ? game.appId : gameOrAppId);
    if (!isValidGameId(appId)) return;

    const isInLibrary = libraryGameIdsForUi.has(appId);

    if (isInLibrary) {
      // Removing: delete files and remove from library
      if (window.__TAURI_INTERNALS__) {
        await removeSteamGame(appId);
      }
      setHiddenGameIds((current) => {
        const next = new Set(current).add(appId);
        try { window.localStorage.setItem('deadsteam:hidden-lua-apps', JSON.stringify([...next])); } catch {}
        return next;
      });
      setLibraryGameIds((current) => {
        const next = new Set(current);
        next.delete(appId);
        return next;
      });
      setInstalledGameIds((current) => {
        const next = new Set(current);
        next.delete(appId);
        return next;
      });
      setSteamScanRequest((request) => request + 1);
      return;
    }

    // Adding: check if we have a valid Steam folder or can autodetect it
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
        // Try autodetecting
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
        // Cannot autodetect: ask user to set Steam directory!
        setPendingSteamFolderInstall(game || appId);
        return;
      }
    }

    await executeInstall(game || appId, targetFolder);
  };
  const clearLibrary = () => {
    setLibraryGameIds(new Set());
    setHiddenGameIds(new Set(steamLibraryIds));
  };
  const clearArtworkCache = async () => {
    if (!window.__TAURI_INTERNALS__) throw new Error('Artwork cache clearing is available in the desktop app.');
    const removed = await clearArtworkCacheEntries();
    setMountedTabs(new Set([activeTab]));
    return `Cleared ${removed} cached artwork files.`;
  };
  const clearWebviewCache = async () => {
    if (!window.__TAURI_INTERNALS__) throw new Error('WebView cache clearing is available in the desktop app.');
    const entries = Array.from({ length: window.localStorage.length }, (_, index) => {
      const key = window.localStorage.key(index);
      return key === null ? null : [key, window.localStorage.getItem(key)];
    }).filter(Boolean);
    let clearError;
    try {
      await getCurrentWebview().clearAllBrowsingData();
    } catch (error) {
      clearError = error;
    }
    try {
      entries.forEach(([key, value]) => window.localStorage.setItem(key, value));
    } catch (error) {
      if (!clearError) clearError = error;
    }
    if (clearError) throw clearError;
    return 'WebView cache cleared. DeadSteam settings and library data were restored.';
  };
  const toggleFavorite = (gameOrAppId) => {
    const appId = Number(typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId.appId : gameOrAppId);
    if (!isValidGameId(appId)) return;
    setFavoriteGameIds((current) => {
      const next = new Set(current);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
  };
  const startWindowResize = async (event, direction) => {
    if (event.button !== 0 || isMaximized) return;
    event.preventDefault();
    try {
      await getCurrentWindow().startResizeDragging(direction);
    } catch (error) {
      console.error('Unable to resize window:', error);
    }
  };
  const favoriteGames = useMemo(() => {
    return [...favoriteGameIds]
      .reverse()
      .map((appId) => libraryCatalogGames.find((game) => String(game.appId) === String(appId)))
      .filter(Boolean)
      .filter((game) => {
        const numId = Number(game.appId);
        const strId = String(game.appId);
        return installedGameIds.has(game.appId) ||
               installedGameIds.has(numId) ||
               installedGameIds.has(strId) ||
               runningGameIds.has(game.appId) ||
               runningGameIds.has(numId) ||
               runningGameIds.has(strId);
      });
  }, [favoriteGameIds, libraryCatalogGames, installedGameIds, runningGameIds]);
  const resizeHandles = [
    { direction: 'North', edge: 'north' }, { direction: 'South', edge: 'south' },
    { direction: 'East', edge: 'east' }, { direction: 'West', edge: 'west' },
    { direction: 'NorthEast', edge: 'north-east' }, { direction: 'NorthWest', edge: 'north-west' },
    { direction: 'SouthEast', edge: 'south-east' }, { direction: 'SouthWest', edge: 'south-west' },
  ];

  return (
    <AppShell
      {...{
        activeTab,
        appRootRef,
        autoRotate,
        backendApiUrl,
        isApiOffline,
        clearArtworkCache,
        clearLibrary,
        clearWebviewCache,
        closeWindow,
        customSteamFolder,
        applyingBypass,
        bypassError,
        executeInstall,
        favoriteGameIds,
        favoriteGames,
        profiles,
        activeProfileId,
        activeProfile,
        onSelectProfile: selectProfile,
        onCreateProfile: createProfile,
        onDeleteActiveProfile: deleteActiveProfile,
        onUpdateActiveProfile: updateActiveProfile,
        showInstalledGames,
        featuredGames,
        frostedSidebar,
        handleAutoDetectSteamDirectory,
        handleBrowseSteamDirectory,
        handleSteamDirectoryChange,
        handleReinstallBetterSteamTools,
        includeManifests,
        installError,
        installGame,
        installedGameIds: allInstalledGameIds,
        directGames,
        directGamesMap,
        executableStatus,
        installingGameIds,
        setIsApiOffline,
        gameActionIds,
        launchError,
        isCompactWindow,
        isMaximized,
        isSidebarCollapsed,
        libraryCatalogGames,
        libraryGameIdsForUi,
        minimizeWindow,
        mountedTabs,
        navigateToTab,
        newsItems,
        newsStatus,
        onApplyBypass: handleApplyBypass,
        askToInstallBypass,
        onAskToInstallBypassChange: handleAskToInstallBypassChange,
        onCancelBypass: handleCancelBypass,
        onPreferAutoBypassChange: handlePreferAutoBypassChange,
        pendingBypassGame,
        pendingSteamFolderInstall,
        preferAutoBypass,
        reduceMotion,
        removeSteamGame,
        openGameFiles,
        createDesktopShortcut,
        resizeHandles,
        runningGameIds,
        setAutoRotate,
        setBackendApiUrl,
        setCustomSteamFolder,
        setFrostedSidebar,
        setIncludeManifests,
        setInstallError,
        setLaunchError,
        setIsSidebarCollapsed,
        setPendingSteamFolderInstall,
        setReduceMotion,
        setShowInstalledGames,
        setStartupPage,
        setSteamScanRequest,
        sidebarCollapsed,
        startWindowResize,
        startupPage,
        steamDirectoryStatus,
        steamLibraryGames,
        steamRecentGames,
        steamScanError,
        steamScanStatus,
        steamSnapshot,
        toggleFavorite,
        toggleLibrary,
        toggleMaximize,
        toggleRunning,
      }}
    />
  );
}
