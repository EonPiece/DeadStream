import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isValidGameId } from '../lib/gameIds';
import { getDirectGame, getDirectGamePath, saveDirectGame, syncWithAria2List } from '../lib/directGames';
import { aria2Engine } from '../lib/aria2';
import { loadBooleanPreference } from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

export function useGameRuntime({
  directGames,
  allInstalledGameIds,
  libraryCatalogGames,
  customSteamFolder,
  steamSnapshot,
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
    const customPath = getDirectGamePath(appId);
    let launchOptions = '';
    try {
      launchOptions = window.localStorage.getItem(`deadstream:launch-options:${appId}`) || '';
    } catch {}

    await invoke('launch_game', {
      appId,
      steamFolder: customSteamFolder || steamSnapshot?.steamRoot || null,
      gameName: game?.title || game?.name || null,
      launchOptions,
      customPath: customPath || null,
    });

    setRunningGameIds((current) => {
      const next = new Set(current);
      next.add(appId);
      next.add(Number(appId));
      next.add(String(appId));
      return next;
    });
    setLastPlayedAt?.((current) => ({ ...current, [appId]: Date.now() }));
  }, [directGames, libraryCatalogGames, customSteamFolder, steamSnapshot, setLastPlayedAt]);

  const handleLaunchWithoutBypass = useCallback(async () => {
    if (!pendingBypassGame) return;
    const { appId } = pendingBypassGame;
    setPendingBypassGame(null);
    setBypassError('');
    await executeLaunch(appId);
  }, [pendingBypassGame, executeLaunch]);

  const handleApplyBypass = useCallback(async (preferByDefault, customNickname = null) => {
    if (!pendingBypassGame) return;
    const { appId, customPath, bypassType } = pendingBypassGame;
    setApplyingBypass(true);
    setBypassError('');
    try {
      if (preferByDefault) {
        handlePreferAutoBypassChange(true);
      }
      const steamFolder = customSteamFolder || steamSnapshot?.steamRoot || null;
      if (bypassType === 'goldberg') {
        await invoke('install_goldberg_bypass', {
          appId,
          steamFolder,
          customTargetFolder: customPath || null,
          nickname: customNickname || null,
        });
      } else {
        await invoke('install_game_bypass', {
          appId,
          steamFolder,
          customTargetFolder: customPath || null,
        });
      }
      setPendingBypassGame(null);
      await executeLaunch(appId);
    } catch (err) {
      setBypassError(String(err?.message || err || 'Failed to apply game bypass.'));
    } finally {
      setApplyingBypass(false);
    }
  }, [pendingBypassGame, customSteamFolder, steamSnapshot, executeLaunch, handlePreferAutoBypassChange]);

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
          setRunningGameIds((current) => {
            const next = new Set(current);
            next.delete(appId);
            next.delete(Number(appId));
            next.delete(String(appId));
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
            // 3rd-party / direct-folder games launch directly without community bypass or Goldberg prompts
            await executeLaunch(appId);
            return true;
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

          const [isBypassApplied, isOnlineFixApplied] = await Promise.all([
            checkProtectionApplied('is_game_bypass_applied'),
            checkProtectionApplied('is_online_fix_applied'),
          ]);

          // If not yet applied, check if a bypass is available via backend API
          let availableBypass = null;
          if (!isBypassApplied && !isOnlineFixApplied) {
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
              await executeLaunch(appId);
              return true;
            } else {
              const game = libraryCatalogGames.find((item) => Number(item.appId) === appId) || {
                appId,
                title: `Game ${appId}`,
              };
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

          // If no community bypass found and neither bypass nor Online-Fix is applied, check if the game has 3rd-party DRM
          if (!isBypassApplied && !isOnlineFixApplied) {
            const isGoldbergApplied = await checkProtectionApplied('is_goldberg_applied');

            if (!isGoldbergApplied) {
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
                setPendingBypassGame({
                  appId,
                  game,
                  customPath: customPath || null,
                  bypassType: 'goldberg',
                });
                return false;
              }
            }
          }

          // If bypass is already applied, launch immediately
          await executeLaunch(appId);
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
  }, [runningGameIds, customSteamFolder, steamSnapshot, allInstalledGameIds, libraryCatalogGames, executeLaunch, setLastPlayedAt]);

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
      // If the app is hidden in the background, skip polling to conserve CPU & battery
      if (document.visibilityState === 'hidden') return;

      const candidates = [
        ...directGames.map((g) => ({ appId: Number(g.appId), path: g.installPath || null })),
        ...Array.from(allInstalledGameIds).map((id) => ({
          appId: Number(id),
          path: getDirectGamePath(id) || null,
        })),
      ].filter((c) => isValidGameId(c.appId));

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
          for (const id of appIds) {
            const num = Number(id);
            if (isValidGameId(num)) {
              next.add(num);
              next.add(String(num));
            }
          }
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
  }, [directGames, allInstalledGameIds, customSteamFolder, steamSnapshot?.steamRoot]);

  // Polling executable status with equality guard to prevent re-renders
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;

    const runChecks = async () => {
      // Pause executable disk polling when app is minimized or hidden in the background
      if (document.visibilityState === 'hidden') return;

      const updates = {};
      const catalogMap = new Map(libraryCatalogGames.map((g) => [Number(g.appId), g]));
      const ids = Array.from(allInstalledGameIds);
      const CHUNK_SIZE = 6;

      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        if (!active) break;
        const chunk = ids.slice(i, i + CHUNK_SIZE);
        await Promise.all(
          chunk.map(async (appId) => {
            const customPath = getDirectGamePath(appId);
            const game = catalogMap.get(Number(appId));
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
          })
        );
      }

      if (active && Object.keys(updates).length > 0) {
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
  }, [allInstalledGameIds, directGames, libraryCatalogGames, customSteamFolder, steamSnapshot]);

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
    toggleRunning,
    openGameFiles,
    createDesktopShortcut,
  };
}
