import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { loadBooleanPreference } from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

export const BST_AUTO_UPDATE_KEY = 'deadstream:bst-auto-update';

export function useBetterSteamToolsUpdater({
  backendApiUrl,
  customSteamFolder,
  steamSnapshot,
  runningGameIds,
  isAppUpdateDialogOpen = false,
  onReinstallBetterSteamTools,
}) {
  const [bstStatus, setBstStatus] = useState(null);
  const [autoUpdateEnabled, setAutoUpdateState] = useState(() =>
    loadBooleanPreference(BST_AUTO_UPDATE_KEY, false)
  );
  const [dialogMode, setDialogMode] = useState(null); // null | 'install' | 'update'
  const [dialogOpen, setDialogOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [autoUpdatedNotice, setAutoUpdatedNotice] = useState('');

  const dismissedKeyRef = useRef('');
  const hasAutoPromptedInstallRef = useRef(false);
  const inFlightCheckRef = useRef(false);
  const autoApplyAttemptedShaRef = useRef('');

  const setAutoUpdateEnabled = useCallback((enabled) => {
    const next = Boolean(enabled);
    setAutoUpdateState(next);
    setStorageItem(BST_AUTO_UPDATE_KEY, next ? 'true' : 'false');
  }, []);

  const refreshBstStatus = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__ || inFlightCheckRef.current) return null;
    inFlightCheckRef.current = true;
    try {
      const effectiveFolder = customSteamFolder || steamSnapshot?.steamRoot || null;
      const result = await invoke('check_better_steam_tools_status', {
        steamFolder: effectiveFolder,
        backendUrl: backendApiUrl || null,
      });
      setBstStatus(result || null);
      return result || null;
    } catch {
      return null;
    } finally {
      inFlightCheckRef.current = false;
    }
  }, [customSteamFolder, steamSnapshot?.steamRoot, backendApiUrl]);

  const applyBstUpdate = useCallback(async ({ enableAutoUpdate = false } = {}) => {
    if (enableAutoUpdate) {
      setAutoUpdateEnabled(true);
    }
    if (!bstStatus || applying) return null;
    setApplying(true);
    setApplyError('');
    try {
      const receipt = await onReinstallBetterSteamTools?.({
        zipUrl: bstStatus.downloadUrl || null,
        expectedSha256: bstStatus.archiveSha256 || null,
        version: bstStatus.latestVersion || null,
        remoteZipSha: bstStatus.remoteZipSha || null,
      });
      setDialogOpen(false);
      await refreshBstStatus();
      return receipt;
    } catch (err) {
      const msg = String(err?.message || err || 'Failed to install BetterSteamTools.');
      setApplyError(msg);
      throw err;
    } finally {
      setApplying(false);
    }
  }, [bstStatus, applying, onReinstallBetterSteamTools, refreshBstStatus, setAutoUpdateEnabled]);

  const dismissDialog = useCallback(() => {
    if (applying) return;
    const key = bstStatus?.needsInstall
      ? `install:${bstStatus?.remoteZipSha || 'initial'}`
      : `update:${bstStatus?.remoteZipSha || 'latest'}`;
    dismissedKeyRef.current = key;
    setDialogOpen(false);
    setApplyError('');
  }, [applying, bstStatus]);

  // Initial startup check once Steam snapshot or custom folder is ready
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    if (!customSteamFolder && !steamSnapshot?.steamRoot) return undefined;

    const timer = window.setTimeout(() => {
      refreshBstStatus();
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [customSteamFolder, steamSnapshot?.steamRoot, backendApiUrl, refreshBstStatus]);

  // Decide whether to auto-update silently, prompt for update, or prompt for initial install
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || !bstStatus?.steamFound || !bstStatus?.remoteReachable) return;
    if (applying || dialogOpen || isAppUpdateDialogOpen) return;

    const remoteKey = bstStatus.remoteZipSha || bstStatus.latestVersion || 'latest';
    const hasRunningGames = runningGameIds instanceof Set && runningGameIds.size > 0;

    // 1. Not installed yet: never auto-install silently without consent; show Install modal once
    if (bstStatus.needsInstall) {
      const dismissKey = `install:${remoteKey}`;
      if (hasAutoPromptedInstallRef.current || dismissedKeyRef.current === dismissKey) return;
      hasAutoPromptedInstallRef.current = true;
      setDialogMode('install');
      setApplyError('');
      setDialogOpen(true);
      return;
    }

    // 2. Installed & newer version available
    if (bstStatus.updateAvailable) {
      if (autoUpdateEnabled) {
        if (hasRunningGames || autoApplyAttemptedShaRef.current === remoteKey) return;
        autoApplyAttemptedShaRef.current = remoteKey;
        setApplying(true);
        onReinstallBetterSteamTools?.({
          zipUrl: bstStatus.downloadUrl || null,
          expectedSha256: bstStatus.archiveSha256 || null,
          version: bstStatus.latestVersion || null,
          remoteZipSha: bstStatus.remoteZipSha || null,
        })
          .then(() => {
            setAutoUpdatedNotice(
              `BetterSteamTools updated to ${bstStatus.latestVersion || 'latest'}.`
            );
            return refreshBstStatus();
          })
          .catch(() => {
            // Fall back to showing the modal if silent auto-update failed
            setDialogMode('update');
            setDialogOpen(true);
          })
          .finally(() => {
            setApplying(false);
          });
        return;
      }

      const dismissKey = `update:${remoteKey}`;
      if (dismissedKeyRef.current === dismissKey) return;
      setDialogMode('update');
      setApplyError('');
      setDialogOpen(true);
    }
  }, [
    bstStatus,
    autoUpdateEnabled,
    applying,
    dialogOpen,
    isAppUpdateDialogOpen,
    runningGameIds,
    onReinstallBetterSteamTools,
    refreshBstStatus,
  ]);

  return {
    bstStatus,
    autoUpdateEnabled,
    setAutoUpdateEnabled,
    dialogOpen,
    dialogMode,
    applying,
    applyError,
    autoUpdatedNotice,
    refreshBstStatus,
    applyBstUpdate,
    dismissDialog,
  };
}
