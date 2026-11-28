import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { loadBooleanPreference } from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

export const useAutoUpdater = () => {
  const [updateInfo, setUpdateInfo] = useState(null);
  const [status, setStatus] = useState('idle'); // 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error' | 'up_to_date'
  const [downloadProgress, setDownloadProgress] = useState({
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    status: 'idle',
  });
  const [errorMessage, setErrorMessage] = useState(null);
  const [showUpdateDialog, setShowUpdateDialog] = useState(false);
  const [autoCheckEnabled, setAutoCheckState] = useState(() =>
    loadBooleanPreference('deadstream:auto-check-updates', true)
  );
  const [lastChecked, setLastChecked] = useState(null);

  const statusRef = useRef(status);
  statusRef.current = status;

  // Listen to Rust updater progress events
  useEffect(() => {
    let unlisten = null;
    let isMounted = true;

    listen('updater-progress', (event) => {
      if (!isMounted) return;
      const payload = event.payload;
      if (payload) {
        setDownloadProgress({
          downloadedBytes: Number(payload.downloaded_bytes || 0),
          totalBytes: Number(payload.total_bytes || 0),
          percent: Number(payload.percent || 0),
          status: payload.status || 'downloading',
        });
        if (payload.status === 'ready') {
          setStatus('ready');
        }
      }
    }).then((cleanup) => {
      if (isMounted) {
        unlisten = cleanup;
      } else {
        cleanup();
      }
    }).catch(() => {});

    return () => {
      isMounted = false;
      if (typeof unlisten === 'function') {
        unlisten();
      }
    };
  }, []);

  // Check for updates
  const checkForUpdates = useCallback(async (silent = false) => {
    if (statusRef.current === 'checking' || statusRef.current === 'downloading') {
      return;
    }

    if (!silent) {
      setStatus('checking');
      setErrorMessage(null);
    }

    try {
      const info = await invoke('check_for_updates');
      setUpdateInfo(info);
      setLastChecked(new Date());

      if (info?.update_available) {
        setStatus('available');
        setShowUpdateDialog(true);
      } else {
        setStatus('up_to_date');
      }
    } catch (err) {
      const msg = typeof err === 'string' ? err : err?.message || 'Failed to check for updates';
      if (!silent) {
        setStatus('error');
        setErrorMessage(msg);
      } else {
        setStatus('idle');
      }
    }
  }, []);

  // Apply update: download and execute installer with zero user data loss
  const applyUpdate = useCallback(async () => {
    if (!updateInfo?.download_url || statusRef.current === 'downloading') {
      return;
    }

    setStatus('downloading');
    setErrorMessage(null);
    setDownloadProgress({
      downloadedBytes: 0,
      totalBytes: updateInfo.asset_size || 0,
      percent: 0,
      status: 'downloading',
    });

    try {
      await invoke('download_and_apply_update', {
        downloadUrl: updateInfo.download_url,
        version: updateInfo.latest_version,
      });
    } catch (err) {
      const msg = typeof err === 'string' ? err : err?.message || 'Failed to download or apply update';
      setStatus('error');
      setErrorMessage(msg);
    }
  }, [updateInfo]);

  const toggleAutoCheck = useCallback((enabled) => {
    setAutoCheckState(enabled);
    setStorageItem('deadstream:auto-check-updates', String(enabled));
  }, []);

  // Immediate check on startup so the update dialog is the first thing that shows up
  useEffect(() => {
    if (!autoCheckEnabled) return;

    // Small 600ms grace period so initial DOM mount finishes smoothly, then immediately pops up the dialog
    const timer = setTimeout(() => {
      checkForUpdates(true);
    }, 600);

    return () => clearTimeout(timer);
  }, [autoCheckEnabled, checkForUpdates]);

  // Periodic background check every 4 hours
  useEffect(() => {
    if (!autoCheckEnabled) return;

    const interval = setInterval(() => {
      checkForUpdates(true);
    }, 4 * 60 * 60 * 1000);

    return () => clearInterval(interval);
  }, [autoCheckEnabled, checkForUpdates]);

  return {
    updateInfo,
    status,
    downloadProgress,
    errorMessage,
    showUpdateDialog,
    setShowUpdateDialog,
    autoCheckEnabled,
    lastChecked,
    checkForUpdates,
    applyUpdate,
    toggleAutoCheck,
  };
};
