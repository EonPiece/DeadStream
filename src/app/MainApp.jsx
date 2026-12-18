import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isValidGameId } from '../lib/gameIds';
import { useProfiles } from '../hooks/useProfiles';
import { clearArtworkCache as clearArtworkCacheEntries, gameMediaUrl } from '../lib/gameMedia';
import { getDirectGames } from '../lib/directGames';
import {
  loadBackendApiUrl,
  loadBooleanPreference,
  loadCachedSteamLibrary,
  loadLastPlayedAt,
} from '../lib/preferences';
import { initStorageSync, safeClearWebviewCache, setStorageItem } from '../lib/storage';
import { initCloudProfileAutoSync } from '../lib/cloudSync';
import { useAppSettings } from '../hooks/useAppSettings';
import { useNewsFeed } from '../hooks/useNewsFeed';
import { useSteamManagement } from '../hooks/useSteamManagement';
import { useGameRuntime } from '../hooks/useGameRuntime';
import { useAutoUpdater } from '../hooks/useAutoUpdater';
import { useBetterSteamToolsUpdater } from '../hooks/useBetterSteamToolsUpdater';
import { useDiscordRpc } from '../hooks/useDiscordRpc';
import AppShell from './AppShell';

export default function MainApp() {
  const autoUpdater = useAutoUpdater();
  const [storageReady, setStorageReady] = useState(false);

  // Sync persistent storage and cloud profile auto-sync on initial load
  useEffect(() => {
    let mounted = true;
    const stopAutoSync = initCloudProfileAutoSync();
    initStorageSync().then(() => {
      if (!mounted) return;
      const storedUrl = loadBackendApiUrl();
      setBackendApiUrl((prev) => (prev === storedUrl ? prev : storedUrl));
      hydrateShowNewsOnStartup();
      setStorageReady(true);
    });
    return () => {
      mounted = false;
      stopAutoSync();
    };
  }, []);

  // Profile management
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

  // Window, UI preferences, and navigation slice
  const appSettings = useAppSettings();
  const {
    activeTab,
    appRootRef,
    autoRotate,
    canGoBack,
    canGoForward,
    closeToTray,
    closeWindow,
    showNewsOnStartup,
    setShowNewsOnStartup,
    hydrateShowNewsOnStartup,
    frostedMenus,
    frostedSidebar,
    goBack,
    goForward,
    isCompactWindow,
    isMaximized,
    isSidebarCollapsed,
    minimizeWindow,
    mountedTabs,
    navigateToTab,
    reduceMotion,
    resizeHandles,
    setAutoRotate,
    setCloseToTray,
    setFrostedMenus,
    setFrostedSidebar,
    setIsSidebarCollapsed,
    setMountedTabs,
    setReduceMotion,
    setStartupPage,
    sidebarCollapsed,
    startWindowResize,
    startupPage,
    toggleMaximize,
  } = appSettings;

  // Backend API URL state
  const [backendApiUrl, setBackendApiUrl] = useState(loadBackendApiUrl);
  useEffect(() => {
    const trimmed = backendApiUrl.trim().replace(/\/$/, '');
    setStorageItem('deadstream:backend-api-url', trimmed);
    if (window.__TAURI_INTERNALS__) {
      invoke('set_backend_api_url', { url: trimmed }).catch(() => {});
    }
  }, [backendApiUrl]);

  // News feed slice
  const { newsItems, newsStatus, isApiOffline, setIsApiOffline } = useNewsFeed(backendApiUrl);
  const latestNewsItem = newsItems[0] || null;
  const [latestNewsModal, setLatestNewsModal] = useState({ open: false, manual: false });
  const startupNewsEvaluatedRef = useRef(false);

  useEffect(() => {
    if (!storageReady || newsStatus !== 'ready' || !latestNewsItem) return undefined;
    if (startupNewsEvaluatedRef.current) return undefined;
    if (autoUpdater?.showUpdateDialog) return undefined;
    const enabled = loadBooleanPreference('deadstream:show-news-on-startup', true);
    if (!enabled) {
      startupNewsEvaluatedRef.current = true;
      return undefined;
    }
    let lastSeenId = '';
    try {
      lastSeenId = window.localStorage.getItem('deadstream:last-seen-news-id') || '';
    } catch {}
    if (lastSeenId === latestNewsItem.id) {
      startupNewsEvaluatedRef.current = true;
      return undefined;
    }

    const previewUrl =
      latestNewsItem.imageUrl ||
      (latestNewsItem.appId ? gameMediaUrl(latestNewsItem, 'header', backendApiUrl) : '');
    if (!previewUrl || typeof Image === 'undefined') {
      startupNewsEvaluatedRef.current = true;
      setLatestNewsModal({ open: true, manual: false });
      return undefined;
    }

    let cancelled = false;
    let settled = false;
    const openOnce = () => {
      if (!cancelled) {
        startupNewsEvaluatedRef.current = true;
        setLatestNewsModal({ open: true, manual: false });
      }
    };
    const img = new Image();
    img.decoding = 'async';
    const markSettled = () => {
      if (settled) return false;
      settled = true;
      img.onload = null;
      img.onerror = null;
      window.clearTimeout(fallbackTimer);
      return true;
    };
    const fallbackTimer = window.setTimeout(() => {
      if (markSettled()) openOnce();
    }, 2500);
    const settle = () => {
      if (!markSettled()) return;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {}).finally(openOnce);
      } else {
        openOnce();
      }
    };
    img.onload = settle;
    img.onerror = () => {
      if (markSettled()) openOnce();
    };
    img.src = previewUrl;
    if (img.complete && img.naturalWidth > 0) {
      settle();
    }

    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
      img.onload = null;
      img.onerror = null;
    };
  }, [storageReady, newsStatus, latestNewsItem, backendApiUrl, autoUpdater?.showUpdateDialog]);

  const handleOpenLatestNews = useCallback(() => {
    if (!latestNewsItem) return;
    setLatestNewsModal({ open: true, manual: true });
  }, [latestNewsItem]);

  const handleDismissLatestNews = useCallback(
    (dontShowAgain) => {
      const wasManual = latestNewsModal.manual;
      setLatestNewsModal({ open: false, manual: false });
      if (latestNewsItem?.id) {
        setStorageItem('deadstream:last-seen-news-id', latestNewsItem.id);
      }
      if (dontShowAgain) {
        setShowNewsOnStartup(false);
      } else if (wasManual) {
        setShowNewsOnStartup(true);
      }
    },
    [latestNewsItem?.id, latestNewsModal.manual, setShowNewsOnStartup],
  );

  // Direct games state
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

  useEffect(() => {
    const handleUpdate = (e) => {
      setDirectGames(Array.isArray(e?.detail) ? e.detail : getDirectGames());
    };
    const handleStorage = (e) => {
      if (!e?.key || e.key === 'deadstream:direct-games') {
        setDirectGames(getDirectGames());
      }
    };
    window.addEventListener('deadstream:direct-games-updated', handleUpdate);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('deadstream:direct-games-updated', handleUpdate);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // Installed Steam games
  const [installedGameIds, setInstalledGameIds] = useState(
    () => new Set(loadCachedSteamLibrary()?.installedAppIds || []),
  );
  const allInstalledGameIds = useMemo(() => {
    return new Set([...installedGameIds, ...directInstalledIds]);
  }, [installedGameIds, directInstalledIds]);

  // Last played tracking
  const [lastPlayedAt, setLastPlayedAt] = useState(loadLastPlayedAt);
  useEffect(() => {
    setStorageItem('deadstream:last-played', JSON.stringify(lastPlayedAt));
  }, [lastPlayedAt]);

  // Steam management slice
  const steamManagement = useSteamManagement({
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
    lastPlayedAt,
    setLastPlayedAt,
  });

  const {
    steamSnapshot,
    steamAppDetails,
    setSteamAppDetails,
    steamScanStatus,
    customSteamFolder,
    steamDirectoryStatus,
    pendingSteamFolderInstall,
    setPendingSteamFolderInstall,
    steamScanError,
    steamScanRequest,
    setSteamScanRequest,
    includeManifests,
    setIncludeManifests,
    installingGameIds,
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
    confirmPlaceholderInstall,
    cancelPlaceholderInstall,
    steamLibraryIds,
    steamInstalledIds,
    steamLibraryGames,
    steamRecentGames,
    libraryGameIdsForUi,
    libraryCatalogGames,
    featuredGames,
  } = steamManagement;

  // Game runtime slice (polling with equality guards, launch/stop, bypass installation)
  const gameRuntime = useGameRuntime({
    directGames,
    allInstalledGameIds,
    libraryCatalogGames,
    customSteamFolder,
    steamSnapshot,
    steamScanStatus,
    setLastPlayedAt,
  });

  const {
    runningGameIds,
    gameActionIds,
    executableStatus,
    preferAutoBypass,
    askToInstallBypass,
    handleAskToInstallBypassChange,
    handlePreferAutoBypassChange,
    pendingBypassGame,
    applyingBypass,
    bypassError,
    launchError,
    setLaunchError,
    handleApplyBypass,
    handleCancelBypass,
    handleLaunchWithoutBypass,
    pendingSyncConflict,
    resolvingSyncConflict,
    syncConflictAction,
    syncConflictError,
    handleResolveSyncConflict,
    handleCancelSyncConflict,
    toggleRunning,
    openGameFiles,
    createDesktopShortcut,
  } = gameRuntime;

  const {
    discordRpcSettings,
    discordRpcStatus,
    updateDiscordRpcSettings,
    resetDiscordRpcSettings,
    reconnectDiscordRpc,
  } = useDiscordRpc({
    activeTab,
    runningGameIds,
    libraryCatalogGames,
  });

  const betterSteamToolsUpdater = useBetterSteamToolsUpdater({
    backendApiUrl,
    customSteamFolder,
    steamSnapshot,
    runningGameIds,
    isAppUpdateDialogOpen: Boolean(autoUpdater?.showUpdateDialog),
    onReinstallBetterSteamTools: handleReinstallBetterSteamTools,
  });

  // Favorite games calculation
  const favoriteGames = useMemo(() => {
    if (!favoriteGameIds.size || !libraryCatalogGames.length) return [];
    const catalogMap = new Map();
    for (let i = 0; i < libraryCatalogGames.length; i++) {
      const game = libraryCatalogGames[i];
      if (game?.appId != null) {
        catalogMap.set(String(game.appId), game);
        catalogMap.set(Number(game.appId), game);
      }
    }

    const result = [];
    const favArray = [...favoriteGameIds];
    for (let i = favArray.length - 1; i >= 0; i--) {
      const appId = favArray[i];
      const game = catalogMap.get(appId) || catalogMap.get(String(appId)) || catalogMap.get(Number(appId));
      if (!game) continue;
      const numId = Number(game.appId);
      const strId = String(game.appId);
      if (
        allInstalledGameIds.has(game.appId) ||
        allInstalledGameIds.has(numId) ||
        allInstalledGameIds.has(strId) ||
        runningGameIds.has(game.appId) ||
        runningGameIds.has(numId) ||
        runningGameIds.has(strId)
      ) {
        result.push(game);
      }
    }
    return result;
  }, [favoriteGameIds, libraryCatalogGames, allInstalledGameIds, runningGameIds]);

  const toggleFavorite = useCallback((gameOrAppId) => {
    const appId = Number(typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId.appId : gameOrAppId);
    if (!isValidGameId(appId)) return;
    setFavoriteGameIds((current) => {
      const next = new Set(current);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
  }, [setFavoriteGameIds]);

  const clearLibrary = useCallback(() => {
    setLibraryGameIds(new Set());
    setHiddenGameIds(new Set(steamLibraryIds));
  }, [setLibraryGameIds, setHiddenGameIds, steamLibraryIds]);

  const clearArtworkCache = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) throw new Error('Artwork cache clearing is available in the desktop app.');
    const removed = await clearArtworkCacheEntries();
    setMountedTabs(new Set([activeTab]));
    return `Cleared ${removed} cached artwork files.`;
  }, [activeTab, setMountedTabs]);

  const clearWebviewCache = useCallback(async () => {
    return await safeClearWebviewCache();
  }, []);

  const installGame = useCallback((_appId) => {
    // Currently reserved for a different function
  }, []);

  const handleGameImported = useCallback(({ appId, name }) => {
    if (appId) {
      const numId = Number(appId);
      setLibraryGameIds((current) => new Set(current).add(numId));
      setHiddenGameIds((current) => {
        const next = new Set(current);
        next.delete(numId);
        next.delete(String(numId));
        setStorageItem('deadstream:hidden-lua-apps', JSON.stringify([...next]));
        return next;
      });
      if (name) {
        setSteamAppDetails?.((current) => {
          const next = {
            ...current,
            [numId]: { appId: numId, name, lookupSucceeded: true },
            [String(numId)]: { appId: numId, name, lookupSucceeded: true },
          };
          try {
            setStorageItem('deadstream:steam-app-details', JSON.stringify(next));
          } catch {
            // Ignore storage write issues
          }
          return next;
        });
      }
      setSteamScanRequest((r) => r + 1);
    }
  }, [setLibraryGameIds, setHiddenGameIds, setSteamAppDetails, setSteamScanRequest]);

  return (
    <AppShell
      {...{
        activeTab,
        appRootRef,
        autoRotate,
        autoUpdater,
        betterSteamToolsUpdater,
        backendApiUrl,
        isApiOffline,
        clearArtworkCache,
        clearLibrary,
        clearWebviewCache,
        closeToTray,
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
        frostedMenus,
        frostedSidebar,
        handleAutoDetectSteamDirectory,
        handleBrowseSteamDirectory,
        handleSteamDirectoryChange,
        handleReinstallBetterSteamTools,
        handleClearSteamDownloadCache,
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
        canGoBack,
        canGoForward,
        goBack,
        goForward,
        newsItems,
        newsStatus,
        latestNewsItem,
        latestNewsOpen: latestNewsModal.open,
        latestNewsInitialDontShowAgain: latestNewsModal.manual ? !showNewsOnStartup : false,
        onOpenLatestNews: handleOpenLatestNews,
        onDismissLatestNews: handleDismissLatestNews,
        showNewsOnStartup,
        setShowNewsOnStartup,
        onApplyBypass: handleApplyBypass,
        onLaunchWithoutBypass: handleLaunchWithoutBypass,
        pendingSyncConflict,
        resolvingSyncConflict,
        syncConflictAction,
        syncConflictError,
        onResolveSyncConflict: handleResolveSyncConflict,
        onCancelSyncConflict: handleCancelSyncConflict,
        askToInstallBypass,
        onAskToInstallBypassChange: handleAskToInstallBypassChange,
        onCancelBypass: handleCancelBypass,
        onGameImported: handleGameImported,
        onPreferAutoBypassChange: handlePreferAutoBypassChange,
        pendingBypassGame,
        pendingSteamFolderInstall,
        placeholderPrompt,
        confirmPlaceholderInstall,
        cancelPlaceholderInstall,
        preferAutoBypass,
        reduceMotion,
        removeSteamGame,
        openGameFiles,
        createDesktopShortcut,
        resizeHandles,
        runningGameIds,
        setAutoRotate,
        setBackendApiUrl,
        setCloseToTray,
        setCustomSteamFolder: handleSteamDirectoryChange,
        setFrostedMenus,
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
        discordRpcSettings,
        discordRpcStatus,
        updateDiscordRpcSettings,
        resetDiscordRpcSettings,
        reconnectDiscordRpc,
      }}
    />
  );
}
