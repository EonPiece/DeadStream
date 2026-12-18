import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isValidGameId } from '../lib/gameIds';
import {
  getDirectGame,
  getDirectGameFolderPath,
  getDirectGamePath,
  saveDirectGame,
  syncWithAria2List,
} from '../lib/directGames';

function getRuntimeExecutableTargetPath(appId) {
  const direct = getDirectGame(appId);
  if (direct?.manualExe && direct.executablePath) {
    return direct.executablePath;
  }
  return getDirectGameFolderPath(appId) || getDirectGamePath(appId);
}
import { aria2Engine } from '../lib/aria2';
import { loadBooleanPreference } from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

export function useGameRuntime({
  directGames,
  allInstalledGameIds,
  libraryCatalogGames,
  customSteamFolder,
  steamSnapshot,
  steamScanStatus,
  setLastPlayedAt,
}) {
  const [runningGameIds, setRunningGameIds] = useState(() => new Set());
  const [gameActionIds, setGameActionIds] = useState(() => new Set());
  const gameActionIdsRef = useRef(new Set());
  const isCheckingDownloadsRef = useRef(false);
  const [executableStatus, setExecutableStatus] = useState(() => ({}));
  const [preferAutoBypass, setPreferAutoBypass] = useState(() =>
    loadBooleanPreference('deadstream:prefer-auto-bypass', false)
  );
  const [pendingBypassGame, setPendingBypassGame] = useState(null);
  const [applyingBypass, setApplyingBypass] = useState(false);
  const [bypassError, setBypassError] = useState('');
  const [launchError, setLaunchError] = useState('');
  const [pendingSyncConflictQueue, setPendingSyncConflictQueue] = useState([]);
  const [resolvingSyncConflict, setResolvingSyncConflict] = useState(false);
  const [syncConflictAction, setSyncConflictAction] = useState('');
  const [syncConflictError, setSyncConflictError] = useState('');
  const pendingSyncConflict = pendingSyncConflictQueue[0] || null;

  const libraryCatalogGamesRef = useRef(libraryCatalogGames);
  libraryCatalogGamesRef.current = libraryCatalogGames;
  const directGamesRef = useRef(directGames);
  directGamesRef.current = directGames;
  const isCheckingExecutablesRef = useRef(false);
  const exeCheckRunIdRef = useRef(0);
  const prevNumericRunningRef = useRef(new Set());
  const recentlyStoppedUntilRef = useRef(new Map());
  const exitSyncTimersRef = useRef(new Map());
  const installedBaselineReadyRef = useRef(false);
  const knownInstalledIdsRef = useRef(new Set());
  const autoRestoreInFlightRef = useRef(new Set());

  const resolveGameTitle = useCallback((appId) => {
    const num = Number(appId);
    const match = libraryCatalogGamesRef.current.find((item) => Number(item.appId) === num);
    return match?.title || match?.name || `App ${num}`;
  }, []);

  const scheduleExitSync = useCallback((appId) => {
    if (!window.__TAURI_INTERNALS__) return;
    const numId = Number(appId);
    if (!isValidGameId(numId)) return;
    const existing = exitSyncTimersRef.current.get(numId);
    if (existing) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      exitSyncTimersRef.current.delete(numId);
      invoke('sync_game_on_exit', {
        appId: numId,
        title: resolveGameTitle(numId),
      }).catch((err) => {
        console.warn(`Background exit sync skipped for App ${numId}:`, err);
      });
    }, 1500);
    exitSyncTimersRef.current.set(numId, timer);
  }, [resolveGameTitle]);

  useEffect(() => {
    const timers = exitSyncTimersRef.current;
    return () => {
      for (const [appId, timer] of timers.entries()) {
        window.clearTimeout(timer);
        if (window.__TAURI_INTERNALS__) {
          invoke('sync_game_on_exit', {
            appId,
            title: resolveGameTitle(appId),
          }).catch(() => {});
        }
      }
      timers.clear();
    };
  }, [resolveGameTitle]);

  const askToInstallBypass = !preferAutoBypass;

  const handlePreferAutoBypassChange = useCallback((enabled) => {
    setPreferAutoBypass(enabled);
    setStorageItem('deadstream:prefer-auto-bypass', String(enabled));
  }, []);

  const handleAskToInstallBypassChange = useCallback((enabled) => {
    const autoBypass = !enabled;
    setPreferAutoBypass(autoBypass);
    setStorageItem('deadstream:prefer-auto-bypass', String(autoBypass));
  }, []);

  const handleCancelBypass = useCallback(() => {
    if (applyingBypass) return;
    setPendingBypassGame(null);
    setBypassError('');
  }, [applyingBypass]);

  // Defined before callbacks that reference it
  const executeLaunch = useCallback(async (appId) => {
    const game = libraryCatalogGames.find((item) => Number(item.appId) === appId);
    const customPath = getRuntimeExecutableTargetPath(appId);
    let launchOptions = '';
    try {
      launchOptions = window.localStorage.getItem(`deadstream:launch-options:${appId}`) || '';
    } catch {}

    const pendingTimer = exitSyncTimersRef.current.get(Number(appId));
    if (pendingTimer) {
      window.clearTimeout(pendingTimer);
      exitSyncTimersRef.current.delete(Number(appId));
    }

    await invoke('launch_game', {
      appId,
      steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      gameName: game?.title || game?.name || null,
      launchOptions,
      customPath: customPath || null,
    });

    recentlyStoppedUntilRef.current.delete(Number(appId));
    prevNumericRunningRef.current.add(Number(appId));
    setRunningGameIds((current) => {
      const next = new Set(current);
      next.add(appId);
      next.add(Number(appId));
      next.add(String(appId));
      return next;
    });
    setLastPlayedAt?.((current) => ({ ...current, [appId]: Date.now() }));
  }, [libraryCatalogGames, customSteamFolder, steamSnapshot, setLastPlayedAt]);

  const launchAfterSyncCheck = useCallback(async (appId) => {
    if (!window.__TAURI_INTERNALS__) {
      await executeLaunch(appId);
      return true;
    }
    try {
      const check = await invoke('check_game_cloud_sync_before_launch', {
        appId: Number(appId),
        title: resolveGameTitle(appId),
      });
      if (check?.outcome === 'cloud_newer' || check?.outcome === 'conflict') {
        setSyncConflictError('');
        setPendingSyncConflictQueue((prev) => {
          const withoutDup = prev.filter((item) => Number(item.appId) !== Number(check.appId));
          return [...withoutDup, check];
        });
        return false;
      }
    } catch {
      // Never block game launch if cloud pre-check fails
    }
    await executeLaunch(appId);
    return true;
  }, [executeLaunch, resolveGameTitle]);

  const handleCancelSyncConflict = useCallback(() => {
    if (resolvingSyncConflict) return;
    setPendingSyncConflictQueue((prev) => prev.slice(1));
    setSyncConflictAction('');
    setSyncConflictError('');
  }, [resolvingSyncConflict]);

  const handleResolveSyncConflict = useCallback(async (resolution) => {
    if (!pendingSyncConflict || resolvingSyncConflict) return;
    const { appId, title } = pendingSyncConflict;
    setResolvingSyncConflict(true);
    setSyncConflictAction(resolution);
    setSyncConflictError('');
    try {
      await invoke('resolve_game_launch_conflict', {
        appId: Number(appId),
        title: title || resolveGameTitle(appId),
        resolution,
      });
      setPendingSyncConflictQueue((prev) => prev.slice(1));
    } catch (err) {
      setSyncConflictError(String(err?.message || err || 'Could not apply cloud save decision.'));
      setResolvingSyncConflict(false);
      setSyncConflictAction('');
      return;
    }

    try {
      await executeLaunch(Number(appId));
    } catch (err) {
      setLaunchError(String(err?.message || err || 'Could not launch game.'));
    } finally {
      setResolvingSyncConflict(false);
      setSyncConflictAction('');
    }
  }, [pendingSyncConflict, resolvingSyncConflict, resolveGameTitle, executeLaunch]);

  const handleLaunchWithoutBypass = useCallback(async () => {
    if (!pendingBypassGame) return;
    const { appId } = pendingBypassGame;
    const numId = Number(appId);
    if (gameActionIdsRef.current.has(numId)) return;
    gameActionIdsRef.current.add(numId);
    setGameActionIds((current) => new Set(current).add(numId));
    setPendingBypassGame(null);
    setBypassError('');
    try {
      await launchAfterSyncCheck(numId);
    } catch (err) {
      setLaunchError(String(err?.message || err || 'The game action failed.'));
    } finally {
      gameActionIdsRef.current.delete(numId);
      setGameActionIds((current) => {
        const next = new Set(current);
        next.delete(numId);
        return next;
      });
    }
  }, [pendingBypassGame, launchAfterSyncCheck]);

  const handleApplyBypass = useCallback(async (preferByDefault, customNickname = null) => {
    if (!pendingBypassGame || applyingBypass) return;
    const { appId, customPath, bypassType } = pendingBypassGame;
    const numId = Number(appId);
    if (gameActionIdsRef.current.has(numId)) return;
    gameActionIdsRef.current.add(numId);
    setGameActionIds((current) => new Set(current).add(numId));
    setApplyingBypass(true);
    setBypassError('');
    try {
      if (preferByDefault) {
        handlePreferAutoBypassChange(true);
      }
      const steamFolder = customSteamFolder || steamSnapshot?.steamRoot || null;
      if (bypassType === 'goldberg') {
        await invoke('install_goldberg_bypass', {
          appId: numId,
          steamFolder,
          customTargetFolder: customPath || null,
          nickname: customNickname || null,
        });
      } else {
        await invoke('install_game_bypass', {
          appId: numId,
          steamFolder,
          customTargetFolder: customPath || null,
        });
      }
      setPendingBypassGame(null);
      try {
        await launchAfterSyncCheck(numId);
      } catch (launchErr) {
        setLaunchError(String(launchErr?.message || launchErr || 'Failed to launch game.'));
      }
    } catch (err) {
      setBypassError(String(err?.message || err || 'Failed to apply game bypass.'));
    } finally {
      setApplyingBypass(false);
      gameActionIdsRef.current.delete(numId);
      setGameActionIds((current) => {
        const next = new Set(current);
        next.delete(numId);
        return next;
      });
    }
  }, [pendingBypassGame, applyingBypass, customSteamFolder, steamSnapshot, launchAfterSyncCheck, handlePreferAutoBypassChange]);

  const toggleRunning = useCallback(async (appIdValue) => {
    const appId = Number(appIdValue);
    if (!isValidGameId(appId) || gameActionIdsRef.current.has(appId)) return false;

    const wasRunning = runningGameIds.has(appId) || runningGameIds.has(String(appId));
    gameActionIdsRef.current.add(appId);
    setGameActionIds((current) => new Set(current).add(appId));
    setLaunchError('');

    try {
      if (window.__TAURI_INTERNALS__) {
        if (wasRunning) {
          const customPath = getDirectGamePath(appId);
          await invoke('stop_game', {
            appId,
            steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
            customPath: customPath || null,
          });
          recentlyStoppedUntilRef.current.set(Number(appId), Date.now() + 6500);
          prevNumericRunningRef.current.delete(Number(appId));
          setRunningGameIds((current) => {
            const next = new Set(current);
            next.delete(appId);
            next.delete(Number(appId));
            next.delete(String(appId));
            return next;
          });
          scheduleExitSync(appId);
        } else {
          const customPath = getRuntimeExecutableTargetPath(appId);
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
            return await launchAfterSyncCheck(appId);
          }

          const steamFolder = customSteamFolder || steamSnapshot?.steamRoot || null;

          // Check if game bypass, Online-Fix, or Goldberg emulator is already applied
          const checkProtectionApplied = (command) =>
            invoke(command, {
              appId,
              steamFolder,
              customTargetFolder: customPath || null,
            })
              .then(Boolean)
              .catch(() => false);

          const [isBypassApplied, isOnlineFixApplied, isGoldbergApplied] = await Promise.all([
            checkProtectionApplied('is_game_bypass_applied'),
            checkProtectionApplied('is_online_fix_applied'),
            checkProtectionApplied('is_goldberg_applied'),
          ]);

          // If not yet applied, check if a bypass is available via backend API
          let availableBypass = null;
          if (!isBypassApplied && !isOnlineFixApplied && !isGoldbergApplied) {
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
              preferAuto = window.localStorage.getItem('deadstream:prefer-auto-bypass') === 'true';
            } catch {
              preferAuto = false;
            }

            if (preferAuto) {
              await invoke('install_game_bypass', {
                appId,
                steamFolder,
                customTargetFolder: customPath || null,
              });
              return await launchAfterSyncCheck(appId);
            } else {
              const game = libraryCatalogGames.find((item) => Number(item.appId) === appId) || {
                appId,
                title: `Game ${appId}`,
              };
              setBypassError('');
              setPendingBypassGame({
                appId,
                game,
                bypassInfo: availableBypass,
                customPath: customPath || null,
                bypassType: 'community',
              });
              return false;
            }
          }

          // If no community bypass found and neither bypass, Online-Fix, nor Goldberg is applied, check if the game has 3rd-party DRM
          if (!isBypassApplied && !isOnlineFixApplied && !isGoldbergApplied) {
            let isGoldbergCompatible = true;
            try {
              const drmCheck = await invoke('check_game_drm', {
                appId,
                steamFolder,
                customTargetFolder: customPath || null,
              });
              if (drmCheck && drmCheck.hasThirdPartyDrm) {
                isGoldbergCompatible = false;
              }
            } catch {
              isGoldbergCompatible = true;
            }

            // Only prompt Goldberg bypass for games compatible with Steam DRM emulation
            if (isGoldbergCompatible) {
              const game = libraryCatalogGames.find((item) => Number(item.appId) === appId) || {
                appId,
                title: `Game ${appId}`,
              };
              setBypassError('');
              setPendingBypassGame({
                appId,
                game,
                customPath: customPath || null,
                bypassType: 'goldberg',
              });
              return false;
            }
          }

          // If bypass is already applied, launch after cloud save check
          return await launchAfterSyncCheck(appId);
        }
      } else {
        setRunningGameIds((current) => {
          const next = new Set(current);
          if (wasRunning) {
            next.delete(appId);
            next.delete(String(appId));
          } else {
            next.add(appId);
            next.add(String(appId));
          }
          return next;
        });
        if (!wasRunning) setLastPlayedAt?.((current) => ({ ...current, [appId]: Date.now() }));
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
  }, [runningGameIds, customSteamFolder, steamSnapshot, allInstalledGameIds, libraryCatalogGames, launchAfterSyncCheck, scheduleExitSync, setLastPlayedAt]);

  const openGameFiles = useCallback(async (appId) => {
    if (!window.__TAURI_INTERNALS__) throw new Error('Opening game folders is only available in the DeadStream desktop app.');
    const customPath = getDirectGamePath(appId);
    return await invoke('open_game_folder', {
      appId: Number(appId),
      steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      customPath: customPath || null,
    });
  }, [customSteamFolder, steamSnapshot]);

  const createDesktopShortcut = useCallback(async (appId, gameName) => {
    if (!window.__TAURI_INTERNALS__) throw new Error('Desktop shortcuts are only available in the DeadStream desktop app.');
    const customPath = getDirectGamePath(appId);
    return await invoke('create_game_desktop_shortcut', {
      appId: Number(appId),
      gameName: String(gameName || '').trim(),
      steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      customPath: customPath || null,
    });
  }, [customSteamFolder, steamSnapshot]);

  // Polling running games with equality guard to prevent re-renders
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;

    const refreshRunningGames = () => {
      // Keep polling while hidden if a tracked game is running so auto-sync on exit fires immediately
      if (document.visibilityState === 'hidden' && prevNumericRunningRef.current.size === 0) return;

      const candidateMap = new Map();
      for (const g of directGamesRef.current) {
        const id = Number(g.appId);
        if (isValidGameId(id)) {
          candidateMap.set(id, { appId: id, path: g.installPath || null });
        }
      }
      for (const id of allInstalledGameIds) {
        const numId = Number(id);
        if (isValidGameId(numId) && !candidateMap.has(numId)) {
          candidateMap.set(numId, {
            appId: numId,
            path: getDirectGamePath(numId) || null,
          });
        }
      }
      const candidates = Array.from(candidateMap.values());

      if (candidates.length === 0) {
        setRunningGameIds((prev) => (prev.size === 0 ? prev : new Set()));
        return;
      }

      invoke('get_running_game_ids', {
        candidates,
        steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      })
        .then((appIds) => {
          if (!active || !Array.isArray(appIds)) return;
          const next = new Set();
          const nextNumeric = new Set();
          const now = Date.now();
          for (const id of appIds) {
            const num = Number(id);
            const blockedUntil = recentlyStoppedUntilRef.current.get(num) || 0;
            if (isValidGameId(num) && now >= blockedUntil) {
              next.add(num);
              next.add(String(num));
              nextNumeric.add(num);
            }
          }
          for (const prevId of prevNumericRunningRef.current) {
            if (!nextNumeric.has(prevId)) {
              scheduleExitSync(prevId);
            }
          }
          prevNumericRunningRef.current = nextNumeric;
          // Equality guard: only update state if contents changed
          setRunningGameIds((prev) => {
            if (prev.size === next.size) {
              let equal = true;
              for (const id of next) {
                if (!prev.has(id)) {
                  equal = false;
                  break;
                }
              }
              if (equal) return prev;
            }
            return next;
          });
        })
        .catch((error) => {
          if (active) console.warn('Could not refresh running games:', error);
        });
    };

    refreshRunningGames();
    const interval = window.setInterval(refreshRunningGames, 3500);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshRunningGames();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [allInstalledGameIds, customSteamFolder, steamSnapshot?.steamRoot, scheduleExitSync]);

  // Polling executable status with equality guard to prevent re-renders
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;

    const runChecks = async () => {
      // Pause executable disk polling when app is minimized or hidden in the background
      if (document.visibilityState === 'hidden' || isCheckingExecutablesRef.current) return;
      isCheckingExecutablesRef.current = true;
      const runId = ++exeCheckRunIdRef.current;

      try {
        const updates = {};
        const catalogMap = new Map(libraryCatalogGamesRef.current.map((g) => [Number(g.appId), g]));
        const ids = Array.from(allInstalledGameIds);
        const CHUNK_SIZE = 6;

        for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
          if (!active || runId !== exeCheckRunIdRef.current) break;
          const chunk = ids.slice(i, i + CHUNK_SIZE);
          await Promise.all(
            chunk.map(async (appId) => {
              const customPath = getRuntimeExecutableTargetPath(appId);
              const game = catalogMap.get(Number(appId));
              try {
                const res = await invoke('check_game_executable', {
                  appId: Number(appId),
                  steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
                  customPath: customPath || null,
                  gameName: game?.title || game?.name || null,
                });
                const direct = getDirectGame(appId);
                if (direct && (direct.status === 'downloading' || direct.status === 'error')) {
                  updates[appId] = false;
                  return;
                }
                const found = Boolean(res?.found);
                updates[appId] = found;

                // Never flip a downloading or errored game to installed purely from partial files on disk
                if (customPath && res?.directory && direct && direct.status === 'installed') {
                  if (direct.hasExecutable !== found || (res?.executable && direct.executablePath !== res.executable)) {
                    saveDirectGame({
                      appId,
                      status: 'installed',
                      hasExecutable: found,
                      executablePath: res?.executable || null,
                    });
                  }
                }
              } catch {
                updates[appId] = false;
              }
            })
          );
        }

        if (active && runId === exeCheckRunIdRef.current && Object.keys(updates).length > 0) {
          // Equality guard: only trigger re-render if at least one status changed
          setExecutableStatus((prev) => {
            let hasDiff = false;
            for (const [k, v] of Object.entries(updates)) {
              if (prev[k] !== v) {
                hasDiff = true;
                break;
              }
            }
            return hasDiff ? { ...prev, ...updates } : prev;
          });
        }
      } finally {
        isCheckingExecutablesRef.current = false;
      }
    };

    runChecks();
    const interval = setInterval(runChecks, 15000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        runChecks();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [allInstalledGameIds, customSteamFolder, steamSnapshot?.steamRoot, scheduleExitSync]);

  // Sync with Aria2 downloads
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;

    const checkDownloads = async () => {
      if (document.visibilityState === 'hidden' || isCheckingDownloadsRef.current) return;
      isCheckingDownloadsRef.current = true;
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
      } catch {} finally {
        isCheckingDownloadsRef.current = false;
      }
    };

    checkDownloads();
    const interval = setInterval(checkDownloads, 3500);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  // Auto-restore latest cloud save when a game transitions from uninstalled -> installed
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    const scanSettled =
      steamScanStatus === 'ready' ||
      steamScanStatus === 'not-found' ||
      steamScanStatus === 'error';
    if (!scanSettled) return;

    const currentNumericIds = new Set();
    for (const id of allInstalledGameIds || []) {
      const n = Number(id);
      if (isValidGameId(n)) currentNumericIds.add(n);
    }

    if (!installedBaselineReadyRef.current) {
      knownInstalledIdsRef.current = currentNumericIds;
      installedBaselineReadyRef.current = true;
      return;
    }

    const newlyInstalled = [];
    for (const n of currentNumericIds) {
      if (!knownInstalledIdsRef.current.has(n)) {
        newlyInstalled.push(n);
      }
    }
    knownInstalledIdsRef.current = currentNumericIds;

    for (const appId of newlyInstalled) {
      if (autoRestoreInFlightRef.current.has(appId)) continue;
      autoRestoreInFlightRef.current.add(appId);
      invoke('auto_restore_game_save_on_install', {
        appId,
        title: resolveGameTitle(appId),
      })
        .catch(() => {})
        .finally(() => {
          autoRestoreInFlightRef.current.delete(appId);
        });
    }
  }, [allInstalledGameIds, steamScanStatus, resolveGameTitle]);

  return {
    runningGameIds,
    gameActionIds,
    executableStatus,
    preferAutoBypass,
    askToInstallBypass,
    handleAskToInstallBypassChange,
    handlePreferAutoBypassChange,
    pendingBypassGame,
    setPendingBypassGame,
    applyingBypass,
    bypassError,
    launchError,
    setLaunchError,
    executeLaunch,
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
  };
}
