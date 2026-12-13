import { useState, useEffect, useCallback, useRef } from 'react';
import {
  X,
  Minus,
  ShieldAlert,
  CheckCircle2,
  RefreshCw,
  Trash2,
  Download,
  FolderOpen,
  Wrench,
  Globe,
  ExternalLink,
  Save,
  Cloud,
  Upload,
} from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { loadCustomSteamFolder } from '../lib/preferences';
import {
  flushToPersistentStorage,
  setLocalStorageMirrorOnly,
  setStorageItem,
} from '../lib/storage';
import {
  flushProfileCloudSync,
  initCloudProfileAutoSync,
  scheduleProfileCloudSync,
} from '../lib/cloudSync';
import {
  getDirectGame,
  getDirectGamePath,
  updateGamePaths,
  resetGamePaths,
} from '../lib/directGames';
import { RESIZE_HANDLES } from '../hooks/useAppSettings';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../fluidHover.jsx';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { SyncBreadcrumbBar, SyncBranchNode } from '../components/ui/SyncBreadcrumbTree';

const cleanPath = (p) => {
  if (!p || typeof p !== 'string') return '';
  return p.replace(/^\\\\\?\\/, '');
};

const ManageOptionRow = ({ title, description, children, last = false, stacked = false }) => (
  <div
    className={`group flex min-w-0 flex-col gap-2.5 px-4 py-3 transition-colors hover:bg-white/[0.02] ${
      stacked ? '' : 'sm:flex-row sm:items-center sm:justify-between sm:gap-4'
    } ${last ? '' : 'border-b border-white/[0.06]'}`}
  >
    <div className="min-w-0 flex-1">
      <h4 className="text-xs font-semibold leading-tight text-white">{title}</h4>
      {description && <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-gray-400">{description}</p>}
    </div>
    {Boolean(children) && (
      <div
        className={`min-w-0 ${
          stacked
            ? 'w-full pt-0.5'
            : 'flex w-full items-center justify-start sm:w-auto sm:shrink-0 sm:justify-end'
        }`}
      >
        {children}
      </div>
    )}
  </div>
);

export const ManageGameWindow = ({ game }) => {
  const [section, setSection] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('section');
    return ['bypass', 'installed_files', 'goldberg', 'saves'].includes(requested) ? requested : 'general';
  });

  const [isMaximized, setIsMaximized] = useState(false);
  const [launchOptions, setLaunchOptions] = useState(() => {
    try {
      return window.localStorage.getItem(`deadstream:launch-options:${game.appId}`) || '';
    } catch {
      return '';
    }
  });

  // Desktop shortcut state
  const [shortcutState, setShortcutState] = useState('');
  const [shortcutFeedback, setShortcutFeedback] = useState({ text: '', isError: false });

  // Community Bypass state
  const [isBypassApplied, setIsBypassApplied] = useState(false);
  const [bypassInfo, setBypassInfo] = useState(null);
  const [checkingBypass, setCheckingBypass] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionProgress, setActionProgress] = useState(null);
  const [actionMessage, setActionMessage] = useState({ type: '', text: '' });

  // Online-Fix state
  const [isOnlineFixApplied, setIsOnlineFixApplied] = useState(false);
  const [onlineFixInfo, setOnlineFixInfo] = useState(null);
  const [checkingOnlineFix, setCheckingOnlineFix] = useState(true);
  const [onlineFixLoading, setOnlineFixLoading] = useState(false);
  const [onlineFixMessage, setOnlineFixMessage] = useState({ type: '', text: '' });

  // Goldberg Emulator state
  const [isGoldbergApplied, setIsGoldbergApplied] = useState(false);
  const [checkingGoldberg, setCheckingGoldberg] = useState(true);
  const [goldbergLoading, setGoldbergLoading] = useState(false);
  const [goldbergSettings, setGoldbergSettings] = useState({
    nickname: 'DeadStream Player',
    userSteamId: '76561197960287930',
    language: 'english',
    listenPort: 4788,
    offline: false,
  });
  const [savingGoldbergSettings, setSavingGoldbergSettings] = useState(false);
  const [goldbergMessage, setGoldbergMessage] = useState({ type: '', text: '' });
  const [drmStatus, setDrmStatus] = useState({
    checked: false,
    hasThirdPartyDrm: false,
    drmName: '',
    drmDetails: '',
    isGoldbergCompatible: true,
  });

  // Download Health & Repair state
  const [repairLoading, setRepairLoading] = useState(false);
  const [repairMessage, setRepairMessage] = useState({ type: '', text: '' });

  // Game paths and executable state
  const directGame = getDirectGame(game?.appId);
  const [saveStatus, setSaveStatus] = useState(null);
  const [cloudState, setCloudState] = useState(null);
  const [cloudLoadError, setCloudLoadError] = useState('');
  const [saveLoading, setSaveLoading] = useState(false);
  const [saveActionBusy, setSaveActionBusy] = useState('');
  const [customSaveInput, setCustomSaveInput] = useState('');
  const [saveFeedback, setSaveFeedback] = useState({ type: '', text: '' });
  const [confirmClearSnapshots, setConfirmClearSnapshots] = useState(false);
  const [confirmDeleteCloudData, setConfirmDeleteCloudData] = useState(false);
  const [confirmSnapshotAction, setConfirmSnapshotAction] = useState('');
  const saveRefreshSeqRef = useRef(0);
  const policySaveQueueRef = useRef(Promise.resolve());
  const [gamePolicy, setGamePolicy] = useState({
    syncGame: true,
    syncSaves: true,
    syncGoldbergSettings: true,
    preLaunchCheck: true,
    postExitUpload: true,
    autoRestoreOnInstall: false,
  });

  const refreshSaveStatus = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    const seq = ++saveRefreshSeqRef.current;
    setSaveLoading(true);
    setCloudLoadError('');
    try {
      const [status, cloudRes] = await Promise.all([
        invoke('get_game_save_status', { appId: Number(game.appId) }),
        invoke('get_game_cloud_state', { appId: Number(game.appId) })
          .then((data) => ({ ok: true, data }))
          .catch((err) => ({ ok: false, err })),
      ]);
      if (seq !== saveRefreshSeqRef.current) return;
      setSaveStatus(status);
      setCustomSaveInput(cleanPath(status?.customSavePath || ''));
      if (status?.gamePolicy) setGamePolicy(status.gamePolicy);
      if (cloudRes.ok) {
        setCloudState(cloudRes.data);
      } else {
        setCloudLoadError(String(cloudRes.err?.message || cloudRes.err || 'Could not reach Google Drive right now.'));
      }
    } catch (err) {
      if (seq !== saveRefreshSeqRef.current) return;
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Could not load save status.') });
    } finally {
      if (seq === saveRefreshSeqRef.current) {
        setSaveLoading(false);
      }
    }
  }, [game?.appId]);

  const updateGamePolicy = (patch) => {
    if (!game?.appId) return;
    let previous = null;
    let nextSnapshot = null;
    setGamePolicy((curr) => {
      previous = curr;
      nextSnapshot = { ...curr, ...patch };
      return nextSnapshot;
    });
    if (!window.__TAURI_INTERNALS__) return;
    policySaveQueueRef.current = policySaveQueueRef.current.then(async () => {
      if (!nextSnapshot) return;
      try {
        const saved = await invoke('set_game_sync_policy', {
          appId: Number(game.appId),
          policy: nextSnapshot,
        });
        if (saved) setGamePolicy(saved);
        scheduleProfileCloudSync();
      } catch (err) {
        if (previous) setGamePolicy(previous);
        setSaveFeedback({
          type: 'error',
          text: String(err?.message || err || 'Could not save sync policy setting.'),
        });
      }
    });
  };

  useEffect(() => {
    if (section === 'saves') {
      refreshSaveStatus();
    }
  }, [section, refreshSaveStatus]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return undefined;
    let active = true;
    let unlisten = null;
    listen('cloud-sync-status', (event) => {
      if (Number(event.payload?.appId) === Number(game.appId) && section === 'saves') {
        refreshSaveStatus();
      }
    })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else if (typeof fn === 'function') {
          fn();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (typeof unlisten === 'function') unlisten();
    };
  }, [game?.appId, section, refreshSaveStatus]);

  const handleSaveCustomSavePath = async (nextPath) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy('path');
    setSaveFeedback({ type: '', text: '' });
    try {
      const trimmed = cleanPath(nextPath || '').trim();
      await invoke('set_game_custom_save_path', {
        appId: Number(game.appId),
        savePath: trimmed || null,
      });
      setLocalStorageMirrorOnly(`deadstream:save-path:${game.appId}`, trimmed || null);
      setCustomSaveInput(trimmed);
      await refreshSaveStatus();
      setSaveFeedback({ type: 'ok', text: trimmed ? 'Custom save folder saved.' : 'Custom save folder cleared.' });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Failed updating save folder.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handlePickCustomSaveFolder = async () => {
    if (!window.__TAURI_INTERNALS__ || saveActionBusy) return;
    try {
      const picked = await invoke('pick_custom_save_folder', {
        defaultPath: cleanPath(customSaveInput || customFolder || detectedDirectory) || null,
      });
      if (picked) {
        await handleSaveCustomSavePath(picked);
      }
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Could not open folder picker.') });
    }
  };

  const handleCreateSnapshotNow = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy('snapshot');
    setSaveFeedback({ type: '', text: '' });
    try {
      const created = await invoke('create_game_backup_snapshot', {
        appId: Number(game.appId),
        title: game.title || game.name || `App ${game.appId}`,
        reason: 'manual',
        force: true,
      });
      await refreshSaveStatus();
      setSaveFeedback({
        type: created ? 'ok' : 'error',
        text: created
          ? `Saved backup (${created.fileCount} files).`
          : 'No save files were found in the detected save paths yet.',
      });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Snapshot failed.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleRestoreSnapshot = async (snapshotId) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy(snapshotId);
    setSaveFeedback({ type: '', text: '' });
    try {
      setConfirmSnapshotAction('');
      const res = await invoke('restore_game_backup_snapshot', {
        appId: Number(game.appId),
        title: game.title || game.name || `App ${game.appId}`,
        snapshotId,
      });
      await refreshSaveStatus();
      setSaveFeedback({
        type: 'ok',
        text: res.remainingPending
          ? `Restored ${res.appliedFiles} files; remaining files staged until game folder is linked.`
          : `Restored ${res.appliedFiles} save file(s). Previous saves were backed up automatically.`,
      });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Snapshot restore failed.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleApplyPendingSave = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy('pending');
    setSaveFeedback({ type: '', text: '' });
    try {
      await flushToPersistentStorage();
      const res = await invoke('apply_pending_game_save', {
        appId: Number(game.appId),
        title: game.title || game.name || `App ${game.appId}`,
      });
      await refreshSaveStatus();
      setSaveFeedback({
        type: res.remainingPending ? 'error' : 'ok',
        text: res.remainingPending
          ? `Applied ${res.appliedFiles} files, but some paths still need their folder set.`
          : `Applied ${res.appliedFiles} pending save file(s) cleanly.`,
      });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Failed applying staged saves.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleUploadToDrive = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy('cloud-up');
    setSaveFeedback({ type: '', text: '' });
    try {
      const res = await invoke('upload_game_to_drive', {
        appId: Number(game.appId),
        title: game.title || game.name || `App ${game.appId}`,
        force: true,
      });
      await refreshSaveStatus();
      setSaveFeedback({
        type: res?.uploaded ? 'ok' : 'error',
        text: res?.uploaded ? 'Uploaded latest saves and settings to Google Drive.' : 'Nothing to upload yet.',
      });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Cloud upload failed.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleDownloadFromDrive = async (snapshotFileId = null) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy(snapshotFileId || 'cloud-down');
    setSaveFeedback({ type: '', text: '' });
    try {
      setConfirmSnapshotAction('');
      const res = await invoke('download_game_from_drive', {
        appId: Number(game.appId),
        title: game.title || game.name || `App ${game.appId}`,
        snapshotFileId,
      });
      await refreshSaveStatus();
      setSaveFeedback({
        type: 'ok',
        text: res.remainingPending
          ? `Downloaded from Google Drive (${res.appliedFiles} applied, remaining staged until game folder is set).`
          : `Restored ${res.appliedFiles} save file(s) from Google Drive. Local saves were backed up first.`,
      });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Cloud restore failed.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleDeleteLocalSnapshot = async (snapshotId) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy(`del:${snapshotId}`);
    setSaveFeedback({ type: '', text: '' });
    try {
      setConfirmSnapshotAction('');
      await invoke('delete_game_backup_snapshot', {
        appId: Number(game.appId),
        snapshotId,
      });
      await refreshSaveStatus();
      setSaveFeedback({ type: 'ok', text: 'Local snapshot deleted.' });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Could not delete snapshot.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleClearLocalSnapshots = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy('clear-local');
    setSaveFeedback({ type: '', text: '' });
    try {
      const removed = await invoke('clear_game_backup_snapshots', { appId: Number(game.appId) });
      setConfirmClearSnapshots(false);
      await refreshSaveStatus();
      setSaveFeedback({ type: 'ok', text: `Deleted ${removed} local snapshot(s).` });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Could not clear local snapshots.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleDeleteCloudSnapshot = async (fileId) => {
    if (!window.__TAURI_INTERNALS__ || !fileId || saveActionBusy) return;
    setSaveActionBusy(`del-cloud:${fileId}`);
    setSaveFeedback({ type: '', text: '' });
    try {
      setConfirmSnapshotAction('');
      await invoke('delete_game_cloud_snapshot', { fileId });
      await refreshSaveStatus();
      setSaveFeedback({ type: 'ok', text: 'Deleted snapshot from Google Drive.' });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Could not delete Google Drive snapshot.') });
    } finally {
      setSaveActionBusy('');
    }
  };

  const handleDeleteCloudGameData = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || saveActionBusy) return;
    setSaveActionBusy('clear-cloud');
    setSaveFeedback({ type: '', text: '' });
    try {
      await invoke('delete_game_cloud_data', { appId: Number(game.appId) });
      setConfirmDeleteCloudData(false);
      await refreshSaveStatus();
      setSaveFeedback({ type: 'ok', text: 'Deleted cloud backup data for this game from Google Drive.' });
    } catch (err) {
      setSaveFeedback({ type: 'error', text: String(err?.message || err || 'Could not delete cloud backup.') });
    } finally {
      setSaveActionBusy('');
    }
  };
  const [customFolder, setCustomFolder] = useState(() => cleanPath(directGame?.installPath) || '');
  const [customExe, setCustomExe] = useState(() => cleanPath(directGame?.executablePath) || '');
  const [debouncedFolder, setDebouncedFolder] = useState(() => cleanPath(directGame?.installPath) || '');
  const [debouncedExe, setDebouncedExe] = useState(() => cleanPath(directGame?.executablePath) || '');
  const exeCheckRequestRef = useRef(0);
  const isThirdPartyGame = Boolean(getDirectGame(game?.appId) || debouncedFolder || debouncedExe);
  const [detectedDirectory, setDetectedDirectory] = useState('');
  const [detectedExecutable, setDetectedExecutable] = useState('');
  const [exeCheckStatus, setExeCheckStatus] = useState({
    checking: true,
    found: false,
    executable: '',
    directory: '',
    error: '',
    fromCustomMapping: false,
    customGameExePath: '',
  });
  const [pathFeedback, setPathFeedback] = useState({ text: '', isError: false });
  const [gameSourceInfo, setGameSourceInfo] = useState({
    loading: true,
    isCustomImport: false,
    isDeadstreamImport: false,
    hasLuaFile: false,
    hasManifest: false,
    sourceType: '',
    sourceLabel: '',
  });

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    const directGame = getDirectGame(game.appId);
    if (directGame) {
      setGameSourceInfo({
        loading: false,
        isCustomImport: true,
        isDeadstreamImport: true,
        hasLuaFile: false,
        hasManifest: false,
        sourceType: 'deadstream',
        sourceLabel: 'Added via DeadStream',
      });
      return;
    }
    const steamFolder = loadCustomSteamFolder() || null;
    invoke('check_game_source', {
      appId: Number(game.appId),
      steamFolder,
    })
      .then((info) => {
        setGameSourceInfo({
          loading: false,
          isCustomImport: Boolean(info?.isCustomImport),
          isDeadstreamImport: Boolean(info?.isDeadstreamImport),
          hasLuaFile: Boolean(info?.hasLuaFile),
          hasManifest: Boolean(info?.hasManifest),
          sourceType: info?.sourceType || (info?.isDeadstreamImport ? 'deadstream' : info?.isCustomImport ? 'custom' : 'store'),
          sourceLabel: info?.sourceLabel || '',
        });
      })
      .catch((err) => {
        console.warn('Could not check game source:', err);
        setGameSourceInfo((prev) => ({ ...prev, loading: false }));
      });
  }, [game?.appId]);

  const runExeCheck = useCallback(async (folderPath, exePath) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    const requestId = ++exeCheckRequestRef.current;
    setExeCheckStatus((prev) => ({ ...prev, checking: true }));
    const steamFolder = loadCustomSteamFolder() || null;
    const existingDirect = getDirectGame(game.appId);
    const testPath = existingDirect?.manualExe
      ? (cleanPath(exePath?.trim()) || cleanPath(folderPath?.trim()) || null)
      : (cleanPath(folderPath?.trim()) || cleanPath(exePath?.trim()) || null);
    try {
      const res = await invoke('check_game_executable', {
        appId: Number(game.appId),
        steamFolder,
        customPath: testPath,
        gameName: game.title || game.name || null,
      });
      if (requestId !== exeCheckRequestRef.current) return;
      const cleanedExe = cleanPath(res?.executable || '');
      const cleanedDir = cleanPath(res?.directory || '');
      const fromCustomMapping = Boolean(res?.fromCustomMapping);
      setExeCheckStatus({
        checking: false,
        found: Boolean(res?.found),
        executable: cleanedExe,
        directory: cleanedDir,
        error: res?.error || '',
        fromCustomMapping,
        customGameExePath: res?.customGameExePath || '',
      });
      if (cleanedDir) setDetectedDirectory(cleanedDir);
      if (cleanedExe) setDetectedExecutable(cleanedExe);
      if (res?.found && cleanedExe && fromCustomMapping && existingDirect && !existingDirect.manualExe) {
        if (cleanPath(existingDirect.executablePath) !== cleanedExe) {
          setCustomExe(cleanedExe);
          setDebouncedExe(cleanedExe);
          updateGamePaths(game.appId, {
            installPath: cleanPath(folderPath) || cleanedDir || existingDirect.installPath,
            executablePath: cleanedExe,
            manualExe: false,
            title: game.title || game.name,
          });
        }
      }
    } catch (err) {
      if (requestId !== exeCheckRequestRef.current) return;
      setExeCheckStatus({
        checking: false,
        found: false,
        executable: '',
        directory: '',
        error: String(err?.message || err || 'Check failed'),
        fromCustomMapping: false,
        customGameExePath: '',
      });
    }
  }, [game?.appId, game?.title, game?.name]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedFolder(customFolder);
      setDebouncedExe(customExe);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [customFolder, customExe]);

  useEffect(() => {
    runExeCheck(debouncedFolder, debouncedExe);
  }, [runExeCheck, debouncedFolder, debouncedExe]);

  const handlePickFolder = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const selected = await invoke('pick_game_directory', {
        defaultPath: cleanPath(customFolder || detectedDirectory) || null,
      });
      if (selected) {
        const cleaned = cleanPath(selected);
        setCustomFolder(cleaned);
        setDebouncedFolder(cleaned);
        updateGamePaths(game.appId, {
          installPath: cleaned,
          executablePath: cleanPath(customExe),
          title: game.title || game.name,
        });
        await flushToPersistentStorage();
        const pendingApplied = await invoke('apply_pending_game_save', {
          appId: Number(game.appId),
          title: game.title || game.name || `App ${game.appId}`,
        }).catch(() => null);
        setPathFeedback({
          text: pendingApplied?.appliedFiles > 0
            ? `Folder updated and applied ${pendingApplied.appliedFiles} staged save file(s).`
            : 'Installation folder updated successfully.',
          isError: false,
        });
        setTimeout(() => setPathFeedback({ text: '', isError: false }), 4000);
        runExeCheck(cleaned, customExe);
        if (section === 'saves') refreshSaveStatus();
      }
    } catch (err) {
      setPathFeedback({ text: `Failed to select folder: ${err?.message || err}`, isError: true });
    }
  };

  const handlePickExe = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const selected = await invoke('pick_game_executable', {
        defaultPath: cleanPath(customExe || customFolder || detectedDirectory) || null,
      });
      if (selected) {
        const cleanedExe = cleanPath(selected);
        setCustomExe(cleanedExe);
        setDebouncedExe(cleanedExe);
        let newFolder = cleanPath(customFolder);
        if (!newFolder) {
          const norm = cleanedExe.replace(/\//g, '\\');
          const lastSlash = norm.lastIndexOf('\\');
          if (lastSlash > 0) {
            newFolder = norm.slice(0, lastSlash);
            setCustomFolder(newFolder);
            setDebouncedFolder(newFolder);
          }
        }
        updateGamePaths(game.appId, {
          installPath: newFolder,
          executablePath: cleanedExe,
          manualExe: true,
          title: game.title || game.name,
        });
        await flushToPersistentStorage();
        const pendingApplied = await invoke('apply_pending_game_save', {
          appId: Number(game.appId),
          title: game.title || game.name || `App ${game.appId}`,
        }).catch(() => null);
        setPathFeedback({
          text: pendingApplied?.appliedFiles > 0
            ? `Executable updated and applied ${pendingApplied.appliedFiles} staged save file(s).`
            : 'Game executable updated successfully.',
          isError: false,
        });
        setTimeout(() => setPathFeedback({ text: '', isError: false }), 4000);
        runExeCheck(newFolder, cleanedExe);
        if (section === 'saves') refreshSaveStatus();
      }
    } catch (err) {
      setPathFeedback({ text: `Failed to select executable: ${err?.message || err}`, isError: true });
    }
  };

  const handleSavePaths = async () => {
    if (!game?.appId) return;
    const trimmedFolder = cleanPath(customFolder.trim());
    const trimmedExe = cleanPath(customExe.trim());
    setCustomFolder(trimmedFolder);
    setCustomExe(trimmedExe);
    setDebouncedFolder(trimmedFolder);
    setDebouncedExe(trimmedExe);
    if (trimmedFolder || trimmedExe) {
      updateGamePaths(game.appId, {
        installPath: trimmedFolder,
        executablePath: trimmedExe,
        manualExe: Boolean(trimmedExe),
        title: game.title || game.name,
      });
      if (window.__TAURI_INTERNALS__) {
        await flushToPersistentStorage();
        await invoke('apply_pending_game_save', {
          appId: Number(game.appId),
          title: game.title || game.name || `App ${game.appId}`,
        }).catch(() => null);
      }
      scheduleProfileCloudSync();
      setPathFeedback({ text: 'Path settings saved.', isError: false });
      setTimeout(() => setPathFeedback({ text: '', isError: false }), 3000);
      runExeCheck(trimmedFolder, trimmedExe);
      if (section === 'saves') refreshSaveStatus();
    }
  };

  const handleResetPaths = () => {
    if (!game?.appId) return;
    resetGamePaths(game.appId);
    setCustomFolder('');
    setCustomExe('');
    setDebouncedFolder('');
    setDebouncedExe('');
    scheduleProfileCloudSync();
    setPathFeedback({ text: 'Paths reset to default Steam library directory.', isError: false });
    setTimeout(() => setPathFeedback({ text: '', isError: false }), 4000);
    runExeCheck('', '');
  };

  const handleCreateShortcut = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setShortcutState('creating');
    setShortcutFeedback({ text: '', isError: false });
    const customPath = getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      await invoke('create_game_desktop_shortcut', {
        appId: Number(game.appId),
        gameName: game.title || game.name || '',
        steamFolder,
        customPath,
      });
      setShortcutFeedback({ text: 'Desktop shortcut created successfully!', isError: false });
      setTimeout(() => setShortcutFeedback({ text: '', isError: false }), 4000);
    } catch (err) {
      setShortcutFeedback({
        text: String(err?.message || err || 'Failed to create desktop shortcut.'),
        isError: true,
      });
    } finally {
      setShortcutState('');
    }
  };

  const handleRepairDownload = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setRepairLoading(true);
    setRepairMessage({ type: '', text: '' });
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const receipt = await invoke('repair_steam_download_cache', {
        appId: Number(game.appId),
        steamFolder,
      });
      setRepairMessage({
        type: 'success',
        text: receipt?.message || 'Download cache flushed and manifests synchronized.',
      });
    } catch (err) {
      setRepairMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to repair download cache.'),
      });
    } finally {
      setRepairLoading(false);
    }
  };

  const handleOpenGameFolder = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    try {
      const rawTarget = customFolder || customExe || getDirectGamePath(game.appId) || null;
      const customPath = rawTarget ? cleanPath(rawTarget) : null;
      const steamFolder = loadCustomSteamFolder() || null;
      await invoke('open_game_folder', {
        appId: Number(game.appId),
        steamFolder,
        customPath,
      });
    } catch (err) {
      console.error('Failed to open game folder:', err);
    }
  };

  const checkBypassState = useCallback(async (preserveMessage = false, verifyLocalOnly = false) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    if (isThirdPartyGame) {
      setIsBypassApplied(false);
      setBypassInfo(null);
      setCheckingBypass(false);
      return;
    }
    setCheckingBypass(true);
    if (!preserveMessage) {
      setActionMessage({ type: '', text: '' });
    }
    const customTargetFolder = cleanPath(debouncedFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;

    try {
      const localApplied = await invoke('is_game_bypass_applied', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      }).catch(() => false);
      setIsBypassApplied(Boolean(localApplied));
    } catch {
      // keep existing state
    }

    if (verifyLocalOnly) {
      setCheckingBypass(false);
      return;
    }

    try {
      const info = await invoke('check_game_bypass', { appId: Number(game.appId) }).catch(() => null);
      if (info) setBypassInfo(info);
    } catch {
      // keep existing state
    } finally {
      setCheckingBypass(false);
    }
  }, [game?.appId, debouncedFolder, isThirdPartyGame]);

  const checkOnlineFixState = useCallback(async (preserveMessage = false, verifyLocalOnly = false, forceRefresh = false) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setCheckingOnlineFix(true);
    if (!preserveMessage) {
      setOnlineFixMessage({ type: '', text: '' });
    }
    const customTargetFolder = cleanPath(debouncedFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    const gameTitle = game.title || game.name || '';

    // Fast local verification first so UI updates immediately
    try {
      const localApplied = await invoke('is_online_fix_applied', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      }).catch(() => false);
      setIsOnlineFixApplied(Boolean(localApplied));
    } catch {
      // keep existing state
    }

    if (verifyLocalOnly) {
      setCheckingOnlineFix(false);
      return;
    }

    try {
      const info = await invoke('check_online_fix', { gameTitle, forceRefresh }).catch(() => null);
      if (info) setOnlineFixInfo(info);
    } catch {
      // keep existing state
    } finally {
      setCheckingOnlineFix(false);
    }
  }, [game?.appId, game?.title, game?.name, debouncedFolder]);

  const checkGoldbergState = useCallback(async (preserveMessage = false) => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    if (isThirdPartyGame) {
      setIsGoldbergApplied(false);
      setCheckingGoldberg(false);
      return;
    }
    setCheckingGoldberg(true);
    if (!preserveMessage) {
      setGoldbergMessage({ type: '', text: '' });
    }
    const customTargetFolder = cleanPath(debouncedFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;

    try {
      const drmRes = await invoke('check_game_drm', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      }).catch(() => null);
      if (drmRes) {
        setDrmStatus({
          checked: true,
          hasThirdPartyDrm: Boolean(drmRes.hasThirdPartyDrm),
          drmName: drmRes.drmName || '',
          drmDetails: drmRes.drmDetails || '',
          isGoldbergCompatible: Boolean(drmRes.isGoldbergCompatible),
        });
      }

      const applied = await invoke('is_goldberg_applied', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      }).catch(() => false);
      setIsGoldbergApplied(Boolean(applied));

      const settings = await invoke('get_goldberg_game_settings', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      }).catch(() => null);
      if (settings) {
        setGoldbergSettings({
          nickname: settings.nickname || 'DeadStream Player',
          userSteamId: settings.userSteamId || '76561197960287930',
          language: settings.language || 'english',
          listenPort: Number(settings.listenPort) || 4788,
          offline: Boolean(settings.offline),
        });
      }
    } catch {
      // keep existing state
    } finally {
      setCheckingGoldberg(false);
    }
  }, [game?.appId, debouncedFolder, isThirdPartyGame]);

  useEffect(() => {
    checkBypassState();
    checkOnlineFixState();
    checkGoldbergState();
  }, [checkBypassState, checkOnlineFixState, checkGoldbergState]);

  // Real-time progress events during bypass or online-fix operations
  useEffect(() => {
    let active = true;
    let unlisten;
    if (window.__TAURI_INTERNALS__) {
      listen('game-bypass-progress', (event) => {
        const payload = event?.payload;
        if (payload && (!payload.appId || Number(payload.appId) === Number(game?.appId))) {
          setActionProgress(payload);
        }
      })
        .then((fn) => {
          if (active) {
            unlisten = fn;
          } else if (typeof fn === 'function') {
            fn();
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, [game?.appId]);

  const handleApplyBypass = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || isThirdPartyGame) return;
    setActionLoading(true);
    setActionMessage({ type: '', text: '' });
    setActionProgress(null);
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const receipt = await invoke('install_game_bypass', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      });
      setIsBypassApplied(true);
      setActionMessage({
        type: 'success',
        text: receipt?.message || 'Game bypass applied successfully.',
      });
    } catch (err) {
      setActionMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to apply game bypass.'),
      });
    } finally {
      setActionLoading(false);
      checkBypassState(true, true);
      runExeCheck(customFolder, customExe);
    }
  };

  const handleRemoveBypass = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || isThirdPartyGame) return;
    setActionLoading(true);
    setActionMessage({ type: '', text: '' });
    setActionProgress(null);
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const msg = await invoke('remove_game_bypass', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      });
      setIsBypassApplied(false);
      setActionMessage({
        type: 'success',
        text: msg || 'Bypass removed and original files restored.',
      });
    } catch (err) {
      setActionMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to remove game bypass.'),
      });
    } finally {
      setActionLoading(false);
      checkBypassState(true, true);
      runExeCheck(customFolder, customExe);
    }
  };

  const handleApplyOnlineFix = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setOnlineFixLoading(true);
    setOnlineFixMessage({ type: '', text: '' });
    setActionProgress(null);
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    const gameTitle = game.title || game.name || '';
    try {
      const receipt = await invoke('install_online_fix', {
        appId: Number(game.appId),
        gameTitle,
        steamFolder,
        customTargetFolder,
      });
      setIsOnlineFixApplied(true);
      setOnlineFixMessage({
        type: 'success',
        text: receipt?.message || 'Online-Fix applied successfully.',
      });
    } catch (err) {
      setOnlineFixMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to apply Online-Fix.'),
      });
    } finally {
      setOnlineFixLoading(false);
      checkOnlineFixState(true, true);
    }
  };

  const handleRemoveOnlineFix = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setOnlineFixLoading(true);
    setOnlineFixMessage({ type: '', text: '' });
    setActionProgress(null);
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const msg = await invoke('remove_online_fix', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      });
      setIsOnlineFixApplied(false);
      setOnlineFixMessage({
        type: 'success',
        text: msg || 'Online-Fix removed and original files restored.',
      });
    } catch (err) {
      setOnlineFixMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to remove Online-Fix.'),
      });
    } finally {
      setOnlineFixLoading(false);
      checkOnlineFixState(true, true);
    }
  };

  const handleApplyGoldberg = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || isThirdPartyGame) return;
    setGoldbergLoading(true);
    setGoldbergMessage({ type: '', text: '' });
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const receipt = await invoke('install_goldberg_bypass', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
        nickname: goldbergSettings.nickname?.trim() || null,
      });
      setIsGoldbergApplied(true);
      setGoldbergMessage({
        type: 'success',
        text: receipt?.message || (isGoldbergApplied ? 'Goldberg emulator re-applied successfully.' : 'Goldberg emulator applied successfully.'),
      });
      scheduleProfileCloudSync();
    } catch (err) {
      setGoldbergMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to apply Goldberg emulator.'),
      });
    } finally {
      setGoldbergLoading(false);
      checkGoldbergState(true);
    }
  };

  const handleRemoveGoldberg = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || isThirdPartyGame) return;
    setGoldbergLoading(true);
    setGoldbergMessage({ type: '', text: '' });
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const msg = await invoke('remove_goldberg_bypass', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      });
      setIsGoldbergApplied(false);
      scheduleProfileCloudSync();
      setGoldbergMessage({
        type: 'success',
        text: msg || 'Goldberg emulator removed and original files restored.',
      });
    } catch (err) {
      setGoldbergMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to remove Goldberg emulator.'),
      });
    } finally {
      setGoldbergLoading(false);
      checkGoldbergState(true);
    }
  };

  const handleSaveGoldbergSettings = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId || isThirdPartyGame) return;
    setSavingGoldbergSettings(true);
    setGoldbergMessage({ type: '', text: '' });
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      await invoke('set_goldberg_game_settings', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
        settings: {
          nickname: goldbergSettings.nickname?.trim() || 'DeadStream Player',
          userSteamId: goldbergSettings.userSteamId?.trim() || '76561197960287930',
          language: goldbergSettings.language?.trim() || 'english',
          listenPort: Number(goldbergSettings.listenPort) || 4788,
          offline: Boolean(goldbergSettings.offline),
        },
      });
      scheduleProfileCloudSync();
      setGoldbergMessage({
        type: 'success',
        text: 'Goldberg emulator configuration saved to steam_settings successfully.',
      });
      setTimeout(() => {
        setGoldbergMessage((prev) => (prev.text.includes('saved to steam_settings') ? { type: '', text: '' } : prev));
      }, 4000);
    } catch (err) {
      setGoldbergMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to save Goldberg settings.'),
      });
    } finally {
      setSavingGoldbergSettings(false);
    }
  };

  const handleOpenSettingsFolder = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    const customTargetFolder = cleanPath(customFolder) || getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      await invoke('open_goldberg_game_settings_folder', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      });
    } catch (err) {
      console.warn('Failed to open steam_settings folder:', err);
    }
  };

  const handleOpenGlobalSaves = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      await invoke('open_goldberg_saves_folder');
    } catch (err) {
      console.warn('Failed to open AppData saves folder:', err);
    }
  };

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let active = true;
    let unlisten;
    appWindow
      .isMaximized()
      .then((maximized) => {
        if (active) setIsMaximized(maximized);
      })
      .catch(() => {});
    appWindow
      .onResized(() => {
        appWindow
          .isMaximized()
          .then((maximized) => {
            if (active) setIsMaximized(maximized);
          })
          .catch(() => {});
      })
      .then((dispose) => {
        if (active) unlisten = dispose;
        else dispose();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    return initCloudProfileAutoSync();
  }, []);

  const handleCloseWindow = useCallback(async () => {
    await flushToPersistentStorage();
    await flushProfileCloudSync();
    getCurrentWindow().close();
  }, []);

  const saveLaunchOptions = () => {
    try {
      setStorageItem(`deadstream:launch-options:${game.appId}`, launchOptions);
      scheduleProfileCloudSync();
    } catch {}
  };

  const startWindowResize = useCallback(async (event, direction) => {
    if (event.button !== 0 || isMaximized) return;
    event.preventDefault();
    if (!window.__TAURI_INTERNALS__) return;
    try {
      await getCurrentWindow().startResizeDragging(direction);
    } catch (error) {
      console.error('Unable to resize window:', error);
    }
  }, [isMaximized]);

  // 4 genuine, fully functional sections
  const navItems = [
    { id: 'general', label: 'General' },
    { id: 'installed_files', label: 'Installed files' },
    { id: 'saves', label: 'Saves & backups' },
    { id: 'bypass', label: 'Bypasses' },
    { id: 'goldberg', label: 'Goldberg' },
  ];

  const sectionTitle = navItems.find((item) => item.id === section)?.label || 'General';

  const navRef = useRef(null);
  const generalRef = useRef(null);
  const installedFilesRef = useRef(null);
  const savesNavRef = useRef(null);
  const bypassRef = useRef(null);
  const goldbergNavRef = useRef(null);

  const activeIndex = navItems.findIndex((item) => item.id === section);
  const hover = useFluidHover(navRef, { skipIndex: activeIndex >= 0 ? activeIndex : null });

  useRegisterFluidHoverItem(hover.registerItem, 0, generalRef);
  useRegisterFluidHoverItem(hover.registerItem, 1, installedFilesRef);
  useRegisterFluidHoverItem(hover.registerItem, 2, savesNavRef);
  useRegisterFluidHoverItem(hover.registerItem, 3, bypassRef);
  useRegisterFluidHoverItem(hover.registerItem, 4, goldbergNavRef);

  const itemRefs = [generalRef, installedFilesRef, savesNavRef, bypassRef, goldbergNavRef];
  const isBusy = actionLoading || onlineFixLoading || goldbergLoading || Boolean(saveActionBusy);

  return (
    <main className="manage-game-window relative flex h-screen w-screen overflow-hidden bg-[#161616] text-gray-200 select-none">
      {/* Titlebar drag region */}
      <div data-tauri-drag-region aria-hidden="true" className="absolute inset-x-0 top-0 z-20 h-10 cursor-move" />

      {/* Window Controls */}
      <div className="absolute right-0 top-0 z-30 flex h-10 items-center">
        <button
          type="button"
          onClick={() => getCurrentWindow().minimize()}
          aria-label="Minimize"
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Minus size={14} strokeWidth={2} />
        </button>
        <button
          type="button"
          onClick={handleCloseWindow}
          aria-label="Close"
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-red-500 hover:text-white"
        >
          <X size={15} strokeWidth={2} />
        </button>
      </div>

      <section className="relative z-10 grid h-full w-full min-h-0 grid-cols-1 overflow-hidden bg-[#161616] sm:grid-cols-[220px_minmax(0,1fr)]">
        {/* Sidebar */}
        <aside className="min-h-0 overflow-y-auto border-r border-white/[0.06] bg-[#2F3030] px-3 pb-5 pt-7 sm:px-3 sm:pt-8" aria-label="Game properties sidebar">
          <h1 className="mb-5 break-words px-3 text-base font-bold leading-snug text-white">{game.title}</h1>
          <nav ref={navRef} {...hover.handlers} aria-label="Game properties sections" className="relative flex flex-col gap-1">
            <FluidHoverHighlight hover={hover} className="rounded-md bg-white/[0.08]" />
            {navItems.map(({ id, label }, index) => {
              const isActive = section === id;
              const isDisabled = isThirdPartyGame && id === 'goldberg';
              return (
                <button
                  key={id}
                  ref={itemRefs[index]}
                  type="button"
                  disabled={isDisabled}
                  aria-current={isActive ? 'page' : undefined}
                  title={isDisabled ? 'Goldberg is unavailable for 3rd-party games' : undefined}
                  onClick={() => {
                    if (isDisabled) return;
                    setSection(id);
                    hover.handlers.onMouseLeave();
                  }}
                  onFocus={() => (isActive || isDisabled ? hover.handlers.onMouseLeave() : hover.setHovered(index))}
                  className={`group relative z-10 flex h-7 items-center rounded-md px-3 text-left text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 ${
                    isDisabled
                      ? 'cursor-not-allowed text-gray-500 opacity-45'
                      : isActive
                        ? 'text-white'
                        : 'text-gray-300 hover:text-white'
                  }`}
                >
                  {isActive && !isDisabled && (
                    <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 rounded-md bg-white/[0.14]" />
                  )}
                  <span className="relative z-10">{label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Content View */}
        <section className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#161616]">
          <header className="relative flex h-14 flex-shrink-0 items-center px-6 pr-32 sm:px-8">
            <h2 className="text-lg font-bold text-white">{sectionTitle}</h2>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8 sm:px-8">
            {/* GENERAL TAB */}
            {section === 'general' && (
              <div className="max-w-[700px]">
                {/* Game origin & source */}
                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Game details</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Installation source"
                    description={
                      gameSourceInfo.isDeadstreamImport
                        ? "This game was added via DeadStream."
                        : gameSourceInfo.isCustomImport
                          ? "This game was added via custom Lua or manifest files."
                          : "Standard Steam license / Library game."
                    }
                    last
                  >
                    {gameSourceInfo.loading ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-gray-400">Checking…</span>
                    ) : gameSourceInfo.isDeadstreamImport ? (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.08] px-2.5 py-1 text-xs font-medium text-white">
                        Added via DeadStream
                      </span>
                    ) : gameSourceInfo.isCustomImport ? (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.05] px-2.5 py-1 text-xs font-medium text-gray-300">
                        Custom Lua / Manifest
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs font-medium text-gray-400">
                        Steam Store
                      </span>
                    )}
                  </ManageOptionRow>
                </div>

                {/* Launch options */}
                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Launch parameters</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Custom launch arguments"
                    description="Specify command line parameters passed directly to the game executable upon launch."
                    stacked
                    last
                  >
                    <input
                      type="text"
                      value={launchOptions}
                      onChange={(event) => setLaunchOptions(event.target.value)}
                      onBlur={saveLaunchOptions}
                      placeholder="e.g. -novid -console"
                      aria-label={`${game.title} launch options`}
                      className="h-8 w-full min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 placeholder:text-gray-500"
                    />
                  </ManageOptionRow>
                </div>

                {/* Shortcuts & file location */}
                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Desktop & files</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Installation folder"
                    description="Open the local directory on disk containing this game's executables and installed files."
                  >
                    <button
                      type="button"
                      onClick={handleOpenGameFolder}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                    >
                      <FolderOpen size={13} />
                      <span>Browse files</span>
                    </button>
                  </ManageOptionRow>

                  <ManageOptionRow
                    title="Create desktop shortcut"
                    description="Place a native Windows shortcut on your desktop that launches this game directly."
                    last
                  >
                    <button
                      type="button"
                      onClick={handleCreateShortcut}
                      disabled={Boolean(shortcutState)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                    >
                      <ExternalLink size={13} />
                      <span>{shortcutState === 'creating' ? 'Creating…' : 'Create shortcut'}</span>
                    </button>
                  </ManageOptionRow>
                </div>

                {shortcutFeedback.text && (
                  <div
                    className={`mt-2.5 flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                      shortcutFeedback.isError
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {shortcutFeedback.isError ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{shortcutFeedback.text}</span>
                  </div>
                )}
              </div>
            )}

            {/* INSTALLED FILES TAB */}
            {section === 'installed_files' && (
              <div className="max-w-[700px]">
                {/* Installation & executable paths */}
                {directGame?.needsRelink && (
                  <div className="mb-4 rounded-lg border border-amber-400/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-100">
                    Restored from a backup on another PC. Browse this game&apos;s installation folder or `.exe` below to relink it and apply any staged saves.
                  </div>
                )}
                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Installation & executable paths</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  {/* Installation directory */}
                  <ManageOptionRow
                    title="Installation folder"
                    description="Root directory on disk containing this game's installed files and assets."
                    stacked
                  >
                    <div className="flex w-full items-center gap-2">
                      <input
                        type="text"
                        value={cleanPath(customFolder)}
                        onChange={(e) => setCustomFolder(e.target.value)}
                        onBlur={handleSavePaths}
                        placeholder={cleanPath(detectedDirectory) || "e.g. C:\\Games\\MyGame"}
                        aria-label="Installation folder path"
                        className="h-8 flex-1 min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 placeholder:text-gray-500"
                      />
                      <button
                        type="button"
                        onClick={handlePickFolder}
                        title="Browse for installation folder"
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                      >
                        <FolderOpen size={13} />
                        <span>Browse</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleOpenGameFolder}
                        title="Open folder in Windows Explorer"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                      >
                        <ExternalLink size={13} />
                      </button>
                    </div>
                  </ManageOptionRow>

                  {/* Executable path */}
                  <ManageOptionRow
                    title="Game executable (.exe)"
                    description="Binary launched by the Play button. Configure this for 3rd-party source games that aren't auto-detected."
                    stacked
                    last
                  >
                    <div className="flex w-full flex-col gap-2">
                      <div className="flex w-full items-center gap-2">
                        <input
                          type="text"
                          value={cleanPath(customExe || (exeCheckStatus.fromCustomMapping ? exeCheckStatus.executable : ''))}
                          onChange={(e) => setCustomExe(e.target.value)}
                          onBlur={handleSavePaths}
                          placeholder={cleanPath(detectedExecutable) || "e.g. C:\\Games\\MyGame\\game.exe"}
                          aria-label="Game executable path"
                          className="h-8 flex-1 min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 placeholder:text-gray-500"
                        />
                        <button
                          type="button"
                          onClick={handlePickExe}
                          title="Browse for game executable (.exe)"
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                        >
                          <FolderOpen size={13} />
                          <span>Browse</span>
                        </button>
                        {(Boolean(customFolder) || Boolean(customExe)) && (
                          <button
                            type="button"
                            onClick={handleResetPaths}
                            title="Reset custom paths to default"
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20"
                          >
                            <span>Reset</span>
                          </button>
                        )}
                      </div>

                      {/* Live Executable Status */}
                      {exeCheckStatus.found ? (
                        <div className="flex items-center gap-1.5 text-[11px] text-emerald-400 font-mono">
                          <CheckCircle2 size={12} className="shrink-0" />
                          <span className="truncate max-w-full" title={cleanPath(exeCheckStatus.executable)}>
                            Ready: {cleanPath(exeCheckStatus.executable).split('\\').pop() || 'Executable verified'}{exeCheckStatus.fromCustomMapping ? ' (mapped)' : ''}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-[11px] text-amber-400/90">
                          <ShieldAlert size={12} className="shrink-0" />
                          <span>No executable detected. Please browse to select the game .exe</span>
                        </div>
                      )}
                    </div>
                  </ManageOptionRow>
                </div>

                {pathFeedback.text && (
                  <div
                    className={`mt-2.5 flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                      pathFeedback.isError
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {pathFeedback.isError ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{pathFeedback.text}</span>
                  </div>
                )}

                {/* Download health */}
                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Download health</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Flush staging cache & resync manifests"
                    description="Purge corrupted steamapps/downloading files and re-sync depot manifests across all Steam library folders."
                    last
                  >
                    <button
                      type="button"
                      onClick={handleRepairDownload}
                      disabled={repairLoading}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {repairLoading ? (
                        <>
                          <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                          <span>Repairing…</span>
                        </>
                      ) : (
                        <>
                          <Wrench size={13} />
                          <span>Repair download</span>
                        </>
                      )}
                    </button>
                  </ManageOptionRow>
                </div>

                {/* Repair message feedback */}
                {repairMessage.text && (
                  <div
                    className={`mt-2.5 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      repairMessage.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {repairMessage.type === 'error' ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{repairMessage.text}</span>
                  </div>
                )}
              </div>
            )}

            {/* BYPASSES & FIXES TAB */}
            {section === 'bypass' && (
              <div className="max-w-[680px]">
                {/* 1. Community DRM Bypass (Singleplayer) - Disabled/greyed for 3rd-party games */}
                <div className={isThirdPartyGame ? 'cursor-not-allowed' : ''} aria-disabled={isThirdPartyGame}>
                  <div className={isThirdPartyGame ? 'pointer-events-none select-none opacity-45 transition-opacity' : ''}>
                    <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Offline DRM bypass</h3>
                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                      <ManageOptionRow
                        title={
                          <div className="flex items-center gap-2">
                            {isThirdPartyGame ? (
                              <>
                                <span className="inline-block h-2 w-2 rounded-full bg-gray-500" />
                                <span className="text-gray-400">Unavailable for 3rd-party games</span>
                              </>
                            ) : checkingBypass ? (
                              <>
                                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-gray-400" />
                                <span>Checking local files…</span>
                              </>
                            ) : isBypassApplied ? (
                              <>
                                <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                                <span className="text-emerald-400">Bypass deployed</span>
                              </>
                            ) : bypassInfo?.success && bypassInfo?.files?.length > 0 ? (
                              <>
                                <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
                                <span className="text-sky-400">Bypass package available</span>
                              </>
                            ) : (
                              <>
                                <span className="inline-block h-2 w-2 rounded-full bg-gray-500" />
                                <span className="text-gray-400">No bypass required</span>
                              </>
                            )}
                          </div>
                        }
                        description={
                          isThirdPartyGame
                            ? 'Offline DRM bypasses only apply to Steam library installs. Only Online-Fix can be deployed on 3rd-party games.'
                            : isBypassApplied
                            ? 'Singleplayer DRM bypass files are deployed in the game directory.'
                            : bypassInfo?.success && bypassInfo?.files?.length > 0
                            ? `A community DRM bypass package (${bypassInfo.files.length} file${bypassInfo.files.length === 1 ? '' : 's'}) is available.`
                            : `No standalone offline bypass package is registered for App ID ${game.appId}.`
                        }
                      >
                        <button
                          type="button"
                          onClick={() => checkBypassState(false, false)}
                          disabled={isThirdPartyGame || checkingBypass || isBusy}
                          title="Refresh bypass status"
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <RefreshCw size={12} className={!isThirdPartyGame && checkingBypass ? 'animate-spin' : ''} />
                          <span>Refresh</span>
                        </button>
                      </ManageOptionRow>

                      <ManageOptionRow
                        title="Deploy offline bypass"
                        description="Install emulator hooks (steam_api DLLs) into the game folder for singleplayer DRM bypass."
                        last
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={handleApplyBypass}
                            disabled={isThirdPartyGame || isBusy || checkingBypass}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.08] px-3.5 text-xs font-medium text-white transition-colors hover:border-white/20 hover:bg-white/[0.15] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {actionLoading ? (
                              <>
                                <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                                <span>Applying…</span>
                              </>
                            ) : (
                              <>
                                <Download size={13} />
                                <span>{isBypassApplied ? 'Re-apply bypass' : 'Apply bypass'}</span>
                              </>
                            )}
                          </button>

                          {!isThirdPartyGame && isBypassApplied && (
                            <button
                              type="button"
                              onClick={handleRemoveBypass}
                              disabled={isBusy || checkingBypass}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-3 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 hover:border-red-400/30 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Trash2 size={13} />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>
                      </ManageOptionRow>
                    </div>
                  </div>
                </div>

                {/* 2. Online-Fix Multiplayer */}
                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Online multiplayer fix</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title={
                      <div className="flex items-center gap-2">
                        {checkingOnlineFix ? (
                          <>
                            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-gray-400" />
                            <span>Checking Online-Fix…</span>
                          </>
                        ) : isOnlineFixApplied ? (
                          <>
                            <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                            <span className="text-emerald-400">Online-Fix deployed</span>
                          </>
                        ) : onlineFixInfo?.hasFix ? (
                          <>
                            <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
                            <span className="text-sky-400">
                              Online-Fix available{onlineFixInfo?.version ? ` (${onlineFixInfo.version})` : ''}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="inline-block h-2 w-2 rounded-full bg-gray-500" />
                            <span className="text-gray-400">No Online-Fix available</span>
                          </>
                        )}
                      </div>
                    }
                    description={
                      isOnlineFixApplied
                        ? 'Online-Fix multiplayer emulator is deployed. Multiplayer is routed via Steam / Spacewar (AppID 480).'
                        : onlineFixInfo?.hasFix
                        ? `Multiplayer repair package (${onlineFixInfo?.rawFileName || 'Repair_Steam.rar'}) is available to install.`
                        : `No Online-Fix package is available for "${game.title || game.name}".`
                    }
                  >
                    <button
                      type="button"
                      onClick={() => checkOnlineFixState(false, false, true)}
                      disabled={checkingOnlineFix || isBusy}
                      title="Refresh Online-Fix status"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:opacity-40"
                    >
                      <RefreshCw size={12} className={checkingOnlineFix ? 'animate-spin' : ''} />
                      <span>Refresh</span>
                    </button>
                  </ManageOptionRow>

                  <ManageOptionRow
                    title="Deploy online multiplayer fix"
                    description="Download and unpack OnlineFix64.dll, SteamOverlay, and Spacewar network hooks directly into the game folder."
                    last
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleApplyOnlineFix}
                        disabled={isBusy || checkingOnlineFix || (!onlineFixInfo?.hasFix && !isOnlineFixApplied)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.08] px-3.5 text-xs font-medium text-white transition-colors hover:border-white/20 hover:bg-white/[0.15] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {onlineFixLoading ? (
                          <>
                            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                            <span>Applying Online-Fix…</span>
                          </>
                        ) : (
                          <>
                            <Globe size={13} />
                            <span>{isOnlineFixApplied ? 'Re-apply Online-Fix' : 'Apply Online-Fix'}</span>
                          </>
                        )}
                      </button>

                      {isOnlineFixApplied && (
                        <button
                          type="button"
                          onClick={handleRemoveOnlineFix}
                          disabled={isBusy || checkingOnlineFix}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-3 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 hover:border-red-400/30 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 size={13} />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  </ManageOptionRow>
                </div>

                {/* Progress bar during download/extraction */}
                {isBusy && (
                  <div className="mt-3 overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324] p-3.5">
                    <div className="flex items-center justify-between text-xs text-gray-300">
                      <span className="truncate pr-3">{actionProgress?.message || 'Processing package…'}</span>
                      <span className="font-mono text-gray-400">
                        {actionProgress?.percent != null ? `${actionProgress.percent}%` : ''}
                      </span>
                    </div>
                    <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className="h-full bg-white transition-all duration-150"
                        style={{
                          width: `${actionProgress?.percent || (actionProgress?.phase === 'extracting' ? 100 : 15)}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Status Messages */}
                {actionMessage.text && (
                  <div
                    className={`mt-3 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      actionMessage.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {actionMessage.type === 'error' ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{actionMessage.text}</span>
                  </div>
                )}

                {onlineFixMessage.text && (
                  <div
                    className={`mt-3 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      onlineFixMessage.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {onlineFixMessage.type === 'error' ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{onlineFixMessage.text}</span>
                  </div>
                )}
              </div>
            )}

            {/* GOLDBERG STEAM EMULATOR TAB */}
            {section === 'goldberg' && (
              <div
                className={`max-w-[700px] ${isThirdPartyGame ? 'cursor-not-allowed' : ''}`}
                aria-disabled={isThirdPartyGame}
              >
                <div className={isThirdPartyGame ? 'pointer-events-none select-none opacity-45 transition-opacity' : ''}>
                {isThirdPartyGame ? (
                  <>
                    <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Emulator status</h3>
                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                      <ManageOptionRow
                        title={
                          <div className="flex items-center gap-2">
                            <span className="inline-block h-2 w-2 rounded-full bg-gray-500" />
                            <span className="text-gray-400">Unavailable for 3rd-party games</span>
                          </div>
                        }
                        description="Goldberg Steam Emulator only applies to Steam library installs. Only Online-Fix can be deployed on 3rd-party games."
                        last
                      />
                    </div>
                  </>
                ) : checkingGoldberg && !drmStatus.checked ? (
                  <>
                    <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Emulator status</h3>
                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                      <ManageOptionRow
                        title={
                          <div className="flex items-center gap-2">
                            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-gray-400" />
                            <span>Checking compatibility…</span>
                          </div>
                        }
                        description="Inspecting store metadata and local game binaries for third-party DRM."
                        last
                      />
                    </div>
                  </>
                ) : drmStatus.hasThirdPartyDrm && !isGoldbergApplied ? (
                  <>
                    <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Emulator compatibility</h3>
                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                      <ManageOptionRow
                        title={
                          <div className="flex items-center gap-2">
                            <span className="inline-block h-2 w-2 rounded-full bg-amber-400" />
                            <span className="text-amber-400">
                              Incompatible · {drmStatus.drmName || 'Third-Party DRM'}
                            </span>
                          </div>
                        }
                        description={`This game uses ${drmStatus.drmName || 'external third-party DRM'}. Goldberg only emulates Steamworks and cannot bypass third-party DRM — apply a dedicated bypass from the Bypasses section instead.`}
                        last
                      >
                        <button
                          type="button"
                          onClick={() => setSection('bypass')}
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.08] px-3.5 text-xs font-medium text-white transition-colors hover:border-white/20 hover:bg-white/[0.15]"
                        >
                          <ExternalLink size={12} />
                          <span>Go to Bypasses</span>
                        </button>
                      </ManageOptionRow>
                    </div>
                  </>
                ) : (
                  <>
                    {/* 1. Emulator Deployment */}
                    <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Emulator deployment</h3>
                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                      <ManageOptionRow
                        title={
                          <div className="flex items-center gap-2">
                            {checkingGoldberg ? (
                              <>
                                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-gray-400" />
                                <span>Checking Goldberg emulator…</span>
                              </>
                            ) : drmStatus.hasThirdPartyDrm ? (
                              <>
                                <span className="inline-block h-2 w-2 rounded-full bg-amber-400" />
                                <span className="text-amber-400">
                                  Incompatible · {drmStatus.drmName || 'Third-Party DRM'}
                                </span>
                              </>
                            ) : isGoldbergApplied ? (
                              <>
                                <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                                <span className="text-emerald-400">Goldberg emulator deployed</span>
                              </>
                            ) : (
                              <>
                                <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
                                <span className="text-sky-400">Goldberg emulator ready</span>
                              </>
                            )}
                          </div>
                        }
                        description={
                          drmStatus.hasThirdPartyDrm
                            ? `This game uses ${drmStatus.drmName || 'third-party DRM'}. Remove Goldberg and apply a dedicated crack from Bypasses.`
                            : isGoldbergApplied
                              ? 'Universal Steam emulator hooks (steam_api DLLs) and local settings are active in the game folder.'
                              : 'Deploy clean Steam emulator hooks for offline play, LAN co-op, and automatic DLC unlocking.'
                        }
                      >
                        {drmStatus.hasThirdPartyDrm && (
                          <button
                            type="button"
                            onClick={() => setSection('bypass')}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                          >
                            <ExternalLink size={12} />
                            <span>Go to Bypasses</span>
                          </button>
                        )}
                      </ManageOptionRow>

                      <ManageOptionRow
                        title="Deploy Goldberg bypass"
                        description="Installs bundled steam_api.dll and steam_api64.dll with steam_appid.txt and steam_settings."
                        last
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          {!drmStatus.hasThirdPartyDrm && (
                            <button
                              type="button"
                              onClick={handleApplyGoldberg}
                              disabled={isBusy || checkingGoldberg}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.08] px-3.5 text-xs font-medium text-white transition-colors hover:border-white/20 hover:bg-white/[0.15] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {goldbergLoading ? (
                                <>
                                  <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                                  <span>{isGoldbergApplied ? 'Re-applying…' : 'Applying…'}</span>
                                </>
                              ) : (
                                <span>{isGoldbergApplied ? 'Re-apply Goldberg bypass' : 'Apply Goldberg bypass'}</span>
                              )}
                            </button>
                          )}

                          {isGoldbergApplied && (
                            <button
                              type="button"
                              onClick={handleRemoveGoldberg}
                              disabled={isBusy || checkingGoldberg}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-3 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 hover:border-red-400/30 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Trash2 size={13} />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>
                      </ManageOptionRow>
                    </div>

                    {/* 2. Configuration (steam_settings) */}
                    <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Configuration</h3>
                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                      <ManageOptionRow
                        title="In-game nickname"
                        description="Player name used for LAN co-op and local saves (steam_user_name.txt)."
                      >
                        <input
                          type="text"
                          value={goldbergSettings.nickname}
                          onChange={(e) => setGoldbergSettings({ ...goldbergSettings, nickname: e.target.value })}
                          placeholder="DeadStream Player"
                          aria-label="Goldberg in-game nickname"
                          className="h-8 w-full sm:w-52 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 placeholder:text-gray-500"
                        />
                      </ManageOptionRow>

                      <ManageOptionRow
                        title="Custom SteamID64"
                        description="64-bit Steam ID for save slot isolation (user_steam_id.txt)."
                      >
                        <input
                          type="text"
                          value={goldbergSettings.userSteamId}
                          onChange={(e) => setGoldbergSettings({ ...goldbergSettings, userSteamId: e.target.value })}
                          placeholder="76561197960287930"
                          aria-label="Goldberg user Steam ID"
                          className="h-8 w-full sm:w-52 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 placeholder:text-gray-500"
                        />
                      </ManageOptionRow>

                      <ManageOptionRow
                        title="Game language"
                        description="Language reported to the game by Steamworks (language.txt)."
                      >
                        <input
                          type="text"
                          value={goldbergSettings.language}
                          onChange={(e) => setGoldbergSettings({ ...goldbergSettings, language: e.target.value })}
                          placeholder="english"
                          aria-label="Goldberg language"
                          className="h-8 w-full sm:w-52 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 placeholder:text-gray-500"
                        />
                      </ManageOptionRow>

                      <ManageOptionRow
                        title="LAN broadcast port"
                        description="UDP port used for local co-op peer discovery (default: 4788)."
                      >
                        <input
                          type="number"
                          value={goldbergSettings.listenPort}
                          onChange={(e) => setGoldbergSettings({ ...goldbergSettings, listenPort: Number(e.target.value) || 4788 })}
                          placeholder="4788"
                          aria-label="Goldberg broadcast port"
                          className="h-8 w-full sm:w-52 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 placeholder:text-gray-500"
                        />
                      </ManageOptionRow>

                      <ManageOptionRow
                        title="Offline mode"
                        description="Disable network socket listeners for standalone offline play (offline.txt)."
                        last
                      >
                        <ToggleSwitch
                          label="Offline mode"
                          checked={goldbergSettings.offline}
                          onChange={(val) => setGoldbergSettings({ ...goldbergSettings, offline: val })}
                          disabled={isBusy}
                        />
                      </ManageOptionRow>
                    </div>

                    {/* Save & Folders Bar */}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleOpenSettingsFolder}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                        >
                          <FolderOpen size={13} />
                          <span>Open steam_settings</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenGlobalSaves}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                        >
                          <FolderOpen size={13} />
                          <span>Open AppData saves</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleSaveGoldbergSettings}
                        disabled={savingGoldbergSettings || isBusy}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {savingGoldbergSettings ? (
                          <>
                            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-black border-r-transparent" />
                            <span>Saving…</span>
                          </>
                        ) : (
                          <>
                            <Save size={13} />
                            <span>Save settings</span>
                          </>
                        )}
                      </button>
                    </div>
                  </>
                )}

                {/* Feedback Message */}
                {goldbergMessage.text && (
                  <div
                    className={`mt-3 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      goldbergMessage.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {goldbergMessage.type === 'error' ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{goldbergMessage.text}</span>
                  </div>
                )}
                </div>
              </div>
            )}

            {/* SAVES & BACKUPS TAB */}
            {section === 'saves' && (
              <div className="max-w-[700px]">
                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Backup & sync policy</h3>
                <div className="mb-6 overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <SyncBreadcrumbBar
                    segments={[
                      'Saves & backups',
                      game?.title || game?.name || `App ${game?.appId || ''}`,
                      gamePolicy.syncGame ? 'Included' : 'Excluded',
                    ]}
                    presets={[
                      {
                        label: 'Sync all',
                        active:
                          gamePolicy.syncGame &&
                          gamePolicy.syncSaves &&
                          gamePolicy.syncGoldbergSettings &&
                          gamePolicy.preLaunchCheck &&
                          gamePolicy.postExitUpload,
                        onClick: () =>
                          updateGamePolicy({
                            syncGame: true,
                            syncSaves: true,
                            syncGoldbergSettings: true,
                            preLaunchCheck: true,
                            postExitUpload: true,
                          }),
                      },
                      {
                        label: 'Saves only',
                        active: gamePolicy.syncGame && gamePolicy.syncSaves && !gamePolicy.syncGoldbergSettings,
                        onClick: () =>
                          updateGamePolicy({
                            syncGame: true,
                            syncSaves: true,
                            syncGoldbergSettings: false,
                          }),
                      },
                      {
                        label: 'Exclude game',
                        active: !gamePolicy.syncGame,
                        onClick: () => updateGamePolicy({ syncGame: false }),
                      },
                    ]}
                  />

                  <SyncBranchNode
                    title="Sync & backup this game"
                    description="Include this game's saves and settings during Google Drive sync and .zip backup exports."
                    checked={gamePolicy.syncGame}
                    onChange={(syncGame) => updateGamePolicy({ syncGame })}
                    last
                  >
                    <SyncBranchNode
                      level={1}
                      title="Sync game saves"
                      badge={saveStatus?.syncSettings?.syncGameSaves === false ? 'Paused globally' : ''}
                      description="Back up and restore detected save folders for this game."
                      checked={gamePolicy.syncSaves}
                      disabled={!gamePolicy.syncGame}
                      onChange={(syncSaves) => updateGamePolicy({ syncSaves })}
                    >
                      <SyncBranchNode
                        level={2}
                        title="Pre-launch cloud check"
                        description="Check Google Drive for newer saves or conflicts before launching this game."
                        checked={gamePolicy.preLaunchCheck}
                        disabled={!gamePolicy.syncGame || !gamePolicy.syncSaves}
                        onChange={(preLaunchCheck) => updateGamePolicy({ preLaunchCheck })}
                      />
                      <SyncBranchNode
                        level={2}
                        title="Auto-upload on game exit"
                        description="Snapshot and upload modified saves automatically when the game closes."
                        checked={gamePolicy.postExitUpload}
                        disabled={!gamePolicy.syncGame || !gamePolicy.syncSaves}
                        onChange={(postExitUpload) => updateGamePolicy({ postExitUpload })}
                      />
                      <SyncBranchNode
                        level={2}
                        last
                        title="Auto-sync latest backup on install"
                        description="Automatically pull your latest Google Drive save backup when this game is installed, creating missing save folders before first launch."
                        checked={Boolean(gamePolicy.autoRestoreOnInstall)}
                        disabled={!gamePolicy.syncGame || !gamePolicy.syncSaves}
                        onChange={(autoRestoreOnInstall) => updateGamePolicy({ autoRestoreOnInstall })}
                      />
                    </SyncBranchNode>

                    <SyncBranchNode
                      level={1}
                      last
                      title="Sync Goldberg settings"
                      badge={
                        isThirdPartyGame
                          ? '3rd-party game'
                          : saveStatus?.syncSettings?.syncGoldbergGameSettings === false
                            ? 'Paused globally'
                            : ''
                      }
                      description={
                        isThirdPartyGame
                          ? 'Goldberg emulator settings are disabled for 3rd-party games.'
                          : "Sync this game's steam_settings folder and Goldberg SteamEmu config."
                      }
                      checked={!isThirdPartyGame && gamePolicy.syncGoldbergSettings}
                      disabled={!gamePolicy.syncGame || isThirdPartyGame}
                      onChange={(syncGoldbergSettings) => updateGamePolicy({ syncGoldbergSettings })}
                    />
                  </SyncBranchNode>
                </div>

                {saveStatus?.pendingSave && (
                  <div className="mb-5 flex flex-col gap-3 rounded-lg border border-white/15 bg-white/[0.05] p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <h3 className="text-xs font-semibold text-white">Staged save ready to restore</h3>
                      <p className="mt-1 text-[11px] leading-relaxed text-gray-300">
                        {saveStatus.pendingSave.fileCount} save file(s) from your backup are waiting for this game&apos;s folder ({saveStatus.pendingSave.unresolvedTokens.join(', ')}).
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(saveActionBusy)}
                      onClick={handleApplyPendingSave}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200 disabled:opacity-50"
                    >
                      <Download size={13} />
                      <span>{saveActionBusy === 'pending' ? 'Applying…' : 'Apply staged saves'}</span>
                    </button>
                  </div>
                )}

                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Save locations</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Custom save folder override"
                    description="Optional folder for games that save outside standard Goldberg, Online-Fix, or Steam userdata directories."
                    stacked
                  >
                    <div className="flex w-full items-center gap-2">
                      <input
                        type="text"
                        value={customSaveInput}
                        onChange={(event) => setCustomSaveInput(event.target.value)}
                        onBlur={() => {
                          if (cleanPath(customSaveInput) !== cleanPath(saveStatus?.customSavePath || '')) {
                            handleSaveCustomSavePath(customSaveInput);
                          }
                        }}
                        placeholder="e.g. C:\Users\You\Documents\My Games\GameName"
                        aria-label="Custom save folder path"
                        className="h-8 flex-1 min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 placeholder:text-gray-500"
                      />
                      <button
                        type="button"
                        disabled={Boolean(saveActionBusy)}
                        onClick={handlePickCustomSaveFolder}
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
                      >
                        <FolderOpen size={13} />
                        <span>Browse</span>
                      </button>
                      {Boolean(customSaveInput || saveStatus?.customSavePath) && (
                        <button
                          type="button"
                          disabled={Boolean(saveActionBusy)}
                          onClick={() => handleSaveCustomSavePath('')}
                          className="inline-flex h-8 shrink-0 items-center rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </ManageOptionRow>

                  <ManageOptionRow
                    title="Detected save roots"
                    description={
                      saveLoading
                        ? 'Scanning known save folders…'
                        : saveStatus?.totalFiles
                          ? `${saveStatus.totalFiles} file(s) (${(saveStatus.totalBytes / 1024).toFixed(1)} KB total) across active paths.`
                          : 'No active save files detected yet.'
                    }
                    stacked
                    last
                  >
                    {saveStatus?.detectedRoots?.length ? (
                      <div className="space-y-1.5">
                        {saveStatus.detectedRoots.map((root) => (
                          <div
                            key={`${root.token}:${root.path}`}
                            className="flex items-center justify-between gap-3 rounded-md border border-white/[0.06] bg-[#1c1d1e] px-3 py-2 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-gray-200">
                                  {root.sourceKind}
                                </span>
                                <span className="truncate font-mono text-gray-300" title={root.path}>
                                  {root.path}
                                </span>
                              </div>
                            </div>
                            <span className="shrink-0 text-gray-400">
                              {root.exists ? `${root.fileCount} file(s)` : 'Not found'}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-gray-500">
                        Play the game once or pick a custom save folder above to start tracking saves.
                      </p>
                    )}
                  </ManageOptionRow>
                </div>

                <div className="mb-2 mt-6 flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <h3 className="text-xs font-semibold text-gray-400">
                    Rolling snapshots ({saveStatus?.snapshots?.length || 0} / {saveStatus?.syncSettings?.maxSnapshots || 5})
                  </h3>
                  <div className="flex items-center gap-2">
                    {saveStatus?.snapshots?.length > 0 && (
                      confirmClearSnapshots ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={Boolean(saveActionBusy)}
                            onClick={() => setConfirmClearSnapshots(false)}
                            className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-gray-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(saveActionBusy)}
                            onClick={handleClearLocalSnapshots}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-red-400/30 bg-red-500/20 px-2.5 text-[11px] font-medium text-red-200 hover:bg-red-500/30 disabled:opacity-50"
                          >
                            <Trash2 size={11} />
                            <span>{saveActionBusy === 'clear-local' ? 'Clearing…' : 'Confirm clear'}</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(saveActionBusy)}
                          onClick={() => setConfirmClearSnapshots(true)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-red-400/20 bg-red-500/10 px-2.5 text-[11px] font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                        >
                          <Trash2 size={11} />
                          <span>Clear all</span>
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      disabled={Boolean(saveActionBusy) || !saveStatus?.totalFiles}
                      onClick={handleCreateSnapshotNow}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.06] px-2.5 text-[11px] font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.12] hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Save size={12} />
                      <span>{saveActionBusy === 'snapshot' ? 'Saving…' : 'Snapshot now'}</span>
                    </button>
                  </div>
                </div>

                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  {saveStatus?.snapshots?.length ? (
                    saveStatus.snapshots.map((snap, idx) => (
                      <ManageOptionRow
                        key={snap.snapshotId}
                        title={`${snap.createdAt ? new Date(snap.createdAt * 1000).toLocaleString() : 'Unknown date'} · ${snap.reason}`}
                        description={`${snap.fileCount} files (${(snap.totalBytes / 1024).toFixed(1)} KB) · ${snap.deviceName}`}
                        last={idx === saveStatus.snapshots.length - 1}
                      >
                        <div className="flex shrink-0 items-center gap-1.5">
                          {confirmSnapshotAction === `restore:${snap.snapshotId}` ? (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(saveActionBusy)}
                                onClick={() => setConfirmSnapshotAction('')}
                                className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-gray-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(saveActionBusy)}
                                onClick={() => handleRestoreSnapshot(snap.snapshotId)}
                                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-white px-2.5 text-[11px] font-semibold text-[#18191a] hover:bg-gray-200 disabled:opacity-50"
                              >
                                <RefreshCw size={11} />
                                <span>{saveActionBusy === snap.snapshotId ? 'Restoring…' : 'Confirm restore'}</span>
                              </button>
                            </>
                          ) : confirmSnapshotAction === `del-local:${snap.snapshotId}` ? (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(saveActionBusy)}
                                onClick={() => setConfirmSnapshotAction('')}
                                className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-gray-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(saveActionBusy)}
                                onClick={() => handleDeleteLocalSnapshot(snap.snapshotId)}
                                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-red-400/30 bg-red-500/20 px-2.5 text-[11px] font-medium text-red-200 hover:bg-red-500/30 disabled:opacity-50"
                              >
                                <Trash2 size={11} />
                                <span>{saveActionBusy === `del:${snap.snapshotId}` ? 'Deleting…' : 'Confirm delete'}</span>
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(saveActionBusy)}
                                onClick={() => setConfirmSnapshotAction(`restore:${snap.snapshotId}`)}
                                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.05] px-2.5 text-[11px] font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.12] hover:text-white disabled:opacity-50"
                              >
                                <RefreshCw size={11} />
                                <span>Restore</span>
                              </button>
                              <button
                                type="button"
                                title="Delete snapshot"
                                aria-label="Delete snapshot"
                                disabled={Boolean(saveActionBusy)}
                                onClick={() => setConfirmSnapshotAction(`del-local:${snap.snapshotId}`)}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-400/20 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                              >
                                <Trash2 size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      </ManageOptionRow>
                    ))
                  ) : (
                    <div className="px-4 py-4 text-xs text-gray-400">
                      No local save snapshots yet. Click &quot;Snapshot now&quot; once save files exist.
                    </div>
                  )}
                </div>

                {cloudLoadError && !cloudState?.linked && (
                  <div role="alert" className="mt-5 flex items-center justify-between gap-2 rounded-lg border border-red-400/20 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
                    <span>Google Drive status unavailable: {cloudLoadError}</span>
                    <button
                      type="button"
                      onClick={refreshSaveStatus}
                      className="rounded border border-red-400/30 px-2 py-0.5 text-[11px] font-medium text-red-100 hover:bg-red-500/20"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {cloudState?.linked && (
                  <>
                    <div className="mb-2 mt-6 flex flex-wrap items-center justify-between gap-2 px-0.5">
                      <h3 className="text-xs font-semibold text-gray-400">Google Drive cloud saves</h3>
                      <div className="flex flex-wrap items-center gap-2">
                        {(cloudState?.remoteMeta || cloudState?.remoteSnapshots?.length > 0) && (
                          confirmDeleteCloudData ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={Boolean(saveActionBusy)}
                                onClick={() => setConfirmDeleteCloudData(false)}
                                className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-gray-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(saveActionBusy)}
                                onClick={handleDeleteCloudGameData}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-red-400/30 bg-red-500/20 px-2.5 text-[11px] font-medium text-red-200 hover:bg-red-500/30 disabled:opacity-50"
                              >
                                <Trash2 size={11} />
                                <span>{saveActionBusy === 'clear-cloud' ? 'Deleting…' : 'Confirm delete'}</span>
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(saveActionBusy)}
                              onClick={() => setConfirmDeleteCloudData(true)}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-red-400/20 bg-red-500/10 px-2.5 text-[11px] font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                            >
                              <Trash2 size={11} />
                              <span>Delete cloud backup</span>
                            </button>
                          )
                        )}
                        {confirmSnapshotAction === 'cloud-latest' ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(saveActionBusy)}
                              onClick={() => setConfirmSnapshotAction('')}
                              className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-gray-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(saveActionBusy)}
                              onClick={() => handleDownloadFromDrive(null)}
                              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-white px-2.5 text-[11px] font-semibold text-[#18191a] hover:bg-gray-200 disabled:opacity-50"
                            >
                              <Cloud size={12} />
                              <span>{saveActionBusy === 'cloud-down' ? 'Downloading…' : 'Confirm restore'}</span>
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(saveActionBusy) || !cloudState?.remoteMeta}
                            onClick={() => setConfirmSnapshotAction('cloud-latest')}
                            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.06] px-2.5 text-[11px] font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.12] hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <Cloud size={12} />
                            <span>{saveActionBusy === 'cloud-down' ? 'Downloading…' : 'Restore latest'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={Boolean(saveActionBusy)}
                          onClick={handleUploadToDrive}
                          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-white px-2.5 text-[11px] font-semibold text-[#18191a] transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Upload size={12} />
                          <span>{saveActionBusy === 'cloud-up' ? 'Uploading…' : 'Upload now'}</span>
                        </button>
                      </div>
                    </div>

                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                      <ManageOptionRow
                        title={
                          cloudState.remoteMeta
                            ? `Cloud latest · ${new Date(cloudState.remoteMeta.updatedAt * 1000).toLocaleString()}`
                            : 'No cloud backup uploaded for this game yet'
                        }
                        description={
                          cloudState.remoteMeta
                            ? `${cloudState.remoteMeta.fileCount} files (${(cloudState.remoteMeta.totalBytes / 1024).toFixed(1)} KB) · from ${cloudState.remoteMeta.deviceName}`
                            : 'Saves auto-upload when this game exits, or click Upload now.'
                        }
                        last={!cloudState.remoteSnapshots?.length}
                      />
                      {cloudState.remoteSnapshots?.map((item, idx) => (
                        <ManageOptionRow
                          key={item.fileId}
                          title={item.createdTime ? new Date(item.createdTime).toLocaleString() : item.name}
                          description={`${item.name} · ${(item.sizeBytes / 1024).toFixed(1)} KB`}
                          last={idx === cloudState.remoteSnapshots.length - 1}
                        >
                          <div className="flex shrink-0 items-center gap-1.5">
                            {confirmSnapshotAction === `cloud-restore:${item.fileId}` ? (
                              <>
                                <button
                                  type="button"
                                  disabled={Boolean(saveActionBusy)}
                                  onClick={() => setConfirmSnapshotAction('')}
                                  className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-gray-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(saveActionBusy)}
                                  onClick={() => handleDownloadFromDrive(item.fileId)}
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-white px-2.5 text-[11px] font-semibold text-[#18191a] hover:bg-gray-200 disabled:opacity-50"
                                >
                                  <Download size={11} />
                                  <span>{saveActionBusy === item.fileId ? 'Restoring…' : 'Confirm restore'}</span>
                                </button>
                              </>
                            ) : confirmSnapshotAction === `del-cloud:${item.fileId}` ? (
                              <>
                                <button
                                  type="button"
                                  disabled={Boolean(saveActionBusy)}
                                  onClick={() => setConfirmSnapshotAction('')}
                                  className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-gray-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(saveActionBusy)}
                                  onClick={() => handleDeleteCloudSnapshot(item.fileId)}
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-red-400/30 bg-red-500/20 px-2.5 text-[11px] font-medium text-red-200 hover:bg-red-500/30 disabled:opacity-50"
                                >
                                  <Trash2 size={11} />
                                  <span>{saveActionBusy === `del-cloud:${item.fileId}` ? 'Deleting…' : 'Confirm delete'}</span>
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={Boolean(saveActionBusy)}
                                  onClick={() => setConfirmSnapshotAction(`cloud-restore:${item.fileId}`)}
                                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.05] px-2.5 text-[11px] font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.12] hover:text-white disabled:opacity-50"
                                >
                                  <Download size={11} />
                                  <span>Restore</span>
                                </button>
                                <button
                                  type="button"
                                  title="Delete cloud snapshot"
                                  aria-label="Delete cloud snapshot"
                                  disabled={Boolean(saveActionBusy)}
                                  onClick={() => setConfirmSnapshotAction(`del-cloud:${item.fileId}`)}
                                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-400/20 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </>
                            )}
                          </div>
                        </ManageOptionRow>
                      ))}
                    </div>
                  </>
                )}

                {saveFeedback.text && (
                  <div
                    role={saveFeedback.type === 'error' ? 'alert' : 'status'}
                    className={`mt-3 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      saveFeedback.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {saveFeedback.type === 'error' ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{saveFeedback.text}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </section>

      {/* Window resize handles */}
      {!isMaximized && RESIZE_HANDLES.map(({ direction, edge }) => (
        <div
          key={direction}
          aria-hidden="true"
          className={`window-resize-handle window-resize-${edge}`}
          onPointerDown={(event) => startWindowResize(event, direction)}
        />
      ))}
    </main>
  );
};
