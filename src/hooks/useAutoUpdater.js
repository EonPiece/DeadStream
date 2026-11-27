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
  const [isDismissed, setIsDismissed] = useState(false);
  const [autoCheckEnabled, setAutoCheckState] = useState(() =>
    loadBooleanPreference('deadsteam:auto-check-updates', true)
  );
  const [lastChecked, setLastChecked] = useState(null);
  const [showNotesModal, setShowNotesModal] = useState(false);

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
        setIsDismissed(false);
      } else {
        setStatus('up_to_date');
      }
    } catch (err) {
      const msg = typeof err === 'string' ? err : err?.message || 'Failed to check for updates';
      if (!silent) {
        setStatus('error');
        setErrorMessage(msg);
      } else {
        // In silent mode, remain idle without disrupting the user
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

  const dismissNotification = useCallback(() => {
    setIsDismissed(true);
  }, []);

  const toggleAutoCheck = useCallback((enabled) => {
    setAutoCheckState(enabled);
    setStorageItem('deadsteam:auto-check-updates', String(enabled));
  }, []);

  // Non-blocking initial background check delayed by 4 seconds so startup stays instantaneous
  useEffect(() => {
    if (!autoCheckEnabled) return;

    const timer = setTimeout(() => {
      checkForUpdates(true);
    }, 4000);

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
    isDismissed,
    autoCheckEnabled,
    lastChecked,
    showNotesModal,
    setShowNotesModal,
    checkForUpdates,
    applyUpdate,
    dismissNotification,
    toggleAutoCheck,
  };
};
