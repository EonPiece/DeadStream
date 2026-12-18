import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { FolderOpen, Trash2, Download, RefreshCw, LoaderCircle, CheckCircle2, Archive, Upload, Cloud, Link2, Unlink } from 'lucide-react';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { DialogShell } from '../components/modals/DialogShell';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { CleanSelect } from '../components/ui/CleanSelect';
import { Checkbox } from '../components/ui/Checkbox';
import { SyncBreadcrumbBar, SyncBranchNode, SyncCollapsibleBody } from '../components/ui/SyncBreadcrumbTree';
import { SyncConflictDialog } from '../components/modals/SyncConflictDialog';
import { imageFileToAvatarDataUrl } from '../lib/avatar';
import { flushToPersistentStorage, reloadLocalStorageFromDisk } from '../lib/storage';
import { cancelPendingProfileCloudSync } from '../lib/cloudSync';

const DISCORD_RPC_INPUT_CLASS =
  'h-8 w-full min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-3 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 placeholder:text-gray-500 disabled:cursor-not-allowed disabled:opacity-60';

const DISCORD_RPC_TEXT_FIELDS = [
  { key: 'homeText', id: 'rpc-home-text', label: 'Home page text', placeholder: 'Browsing Homepage', maxLength: 128 },
  { key: 'searchText', id: 'rpc-search-text', label: 'Search page text', placeholder: 'Searching Games', maxLength: 128 },
  { key: 'libraryText', id: 'rpc-library-text', label: 'Library page text', placeholder: 'Browsing Library', maxLength: 128 },
  { key: 'downloadsText', id: 'rpc-downloads-text', label: 'Downloads page text', placeholder: 'Managing Downloads', maxLength: 128 },
  { key: 'settingsText', id: 'rpc-settings-text', label: 'Settings page text', placeholder: 'Configuring Settings', maxLength: 128 },
  { key: 'idleText', id: 'rpc-idle-text', label: 'Idle text (when page status is off)', placeholder: 'In DeadStream', maxLength: 128 },
  { key: 'browsingStateText', id: 'rpc-browsing-state', label: 'Browsing subtext (optional)', placeholder: 'Optional second line', maxLength: 128 },
  { key: 'playingPrefix', id: 'rpc-playing-prefix', label: 'Playing prefix', placeholder: 'Playing', maxLength: 32 },
  { key: 'playingStateText', id: 'rpc-playing-state', label: 'Playing subtext', placeholder: 'In Game', maxLength: 128 },
  { key: 'largeLogoUrl', id: 'rpc-logo-url', label: 'DeadStream logo image URL', placeholder: 'https://deadstream.gg/logo.png', type: 'url', mono: true },
];

const RpcTextField = ({ id, label, value, onChange, placeholder, maxLength, type = 'text', mono = false, disabled = false }) => (
  <div className="flex flex-col gap-1">
    <label htmlFor={id} className="text-[11px] font-medium text-gray-400">
      {label}
    </label>
    <input
      id={id}
      type={type}
      maxLength={maxLength}
      value={value ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      spellCheck={mono ? 'false' : undefined}
      className={`${DISCORD_RPC_INPUT_CLASS}${mono ? ' font-mono' : ''}`}
    />
  </div>
);

const SettingRow = ({ title, description, children, last = false, stacked = false }) => (
  <div
    className={`group flex min-w-0 flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.03] ${
      stacked ? '' : 'sm:flex-row sm:items-center sm:justify-between'
    } ${last ? '' : 'border-b border-white/[0.06]'}`}
  >
    <div className={`min-w-0 flex-1 ${stacked ? '' : 'pr-4'}`}>
      <h3 className="text-sm font-medium leading-tight text-white">{title}</h3>
      {description && <p className="mt-1 max-w-2xl text-xs leading-normal text-gray-400">{description}</p>}
    </div>
    <div className={`flex w-full min-w-0 ${stacked ? 'flex-col' : 'items-center justify-end sm:w-auto sm:flex-shrink-0'}`}>
      {children}
    </div>
  </div>
);

export const SettingsView = ({
  frostedSidebar,
  onFrostedSidebarChange,
  frostedMenus = false,
  onFrostedMenusChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  autoRotate,
  onAutoRotateChange,
  reduceMotion,
  onReduceMotionChange,
  showNewsOnStartup = true,
  onShowNewsOnStartupChange,
  hasLatestNews = false,
  onViewLatestNews,
  startupPage,
  onStartupPageChange,
  closeToTray = true,
  onCloseToTrayChange,
  includeManifests = true,
  onIncludeManifestsChange,
  steamDirectory = '',
  onSteamDirectoryChange,
  onBrowseSteamDirectory,
  onAutoDetectSteamDirectory,
  onReinstallBetterSteamTools,
  onClearSteamDownloadCache,
  askToInstallBypass = true,
  onAskToInstallBypassChange,
  showInstalledGames = true,
  onShowInstalledGamesChange,
  activeProfile,
  profileCount = 1,
  onDeleteActiveProfile,
  onUpdateActiveProfile,
  steamDirectoryStatus = null,
  steamScanStatus,
  steamGameCount,
  steamScanError,
  onRefreshSteamLibrary,
  libraryCount,
  onClearLibrary,
  onClearArtworkCache,
  onClearWebviewCache,
  sidebarInset = false,
  autoUpdater = null,
  betterSteamToolsUpdater = null,
  discordRpcSettings = null,
  discordRpcStatus = null,
  onUpdateDiscordRpcSettings,
  onResetDiscordRpcSettings,
  onReconnectDiscordRpc,
}) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cacheAction, setCacheAction] = useState('');
  const [cacheMessage, setCacheMessage] = useState('');
  const [toolsActionState, setToolsActionState] = useState('');
  const [toolsMessage, setToolsMessage] = useState(null);
  const [clearSteamCacheState, setClearSteamCacheState] = useState('');
  const [clearSteamCacheMessage, setClearSteamCacheMessage] = useState(null);
  const [profileNameDraft, setProfileNameDraft] = useState(activeProfile?.name || '');
  const [profileImageError, setProfileImageError] = useState('');
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState(false);
  const [syncSettings, setSyncSettings] = useState({
    maxSnapshots: 5,
    autoSyncSaves: true,
    autoSyncProfile: true,
    syncLibrary: true,
    syncSteamLua: true,
    syncAppSettings: true,
    syncGoldbergGlobal: true,
    syncGameSaves: true,
    syncGoldbergGameSettings: true,
  });
  const syncSettingsRef = useRef(syncSettings);
  const lastCommittedSyncSettingsRef = useRef(syncSettings);
  syncSettingsRef.current = syncSettings;
  const [syncScopeExpanded, setSyncScopeExpanded] = useState(true);
  const [backupBusy, setBackupBusy] = useState('');
  const [backupStatus, setBackupStatus] = useState(null);
  const [restorePreview, setRestorePreview] = useState(null);
  const [restoreSavesChoice, setRestoreSavesChoice] = useState(true);
  const [restoreResult, setRestoreResult] = useState(null);
  const [driveStatus, setDriveStatus] = useState(null);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthHasSecret, setOauthHasSecret] = useState(false);
  const [oauthHasBuiltin, setOauthHasBuiltin] = useState(true);
  const [oauthConfigLoaded, setOauthConfigLoaded] = useState(false);
  const [showOAuthSetup, setShowOAuthSetup] = useState(false);
  const [driveBusy, setDriveBusy] = useState('');
  const [driveCancelling, setDriveCancelling] = useState(false);
  const [driveProgressText, setDriveProgressText] = useState('');
  const [driveMessage, setDriveMessage] = useState(null);
  const [confirmUnlinkDrive, setConfirmUnlinkDrive] = useState(false);
  const [deleteDriveFolderOnUnlink, setDeleteDriveFolderOnUnlink] = useState(false);
  const [confirmDriveRestore, setConfirmDriveRestore] = useState(false);
  const [driveRestoreSaves, setDriveRestoreSaves] = useState(true);
  const [driveRestoreResult, setDriveRestoreResult] = useState(null);
  const [settingsSyncConflicts, setSettingsSyncConflicts] = useState([]);
  const [resolvingSettingsConflict, setResolvingSettingsConflict] = useState(false);
  const [resolvingSettingsAction, setResolvingSettingsAction] = useState('');
  const [settingsConflictError, setSettingsConflictError] = useState('');
  const syncSettingsQueueRef = useRef(Promise.resolve());

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshDriveState = async ({ seedOAuthInput = false } = {}) => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const [status, oauthCfg] = await Promise.all([
        invoke('get_google_drive_status'),
        invoke('get_drive_oauth_config'),
      ]);
      if (!mountedRef.current) return;
      if (status) setDriveStatus(status);
      if (oauthCfg) {
        if (seedOAuthInput) {
          setOauthClientId(oauthCfg.clientId || '');
        }
        setOauthHasSecret(Boolean(oauthCfg.hasClientSecret));
        setOauthHasBuiltin(Boolean(oauthCfg.hasBuiltinDefault));
        if (!oauthCfg.hasBuiltinDefault && !oauthCfg.clientId) {
          setShowOAuthSetup(true);
        }
      }
      setOauthConfigLoaded(true);
    } catch {}
  };

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    invoke('get_sync_settings')
      .then((res) => {
        if (mountedRef.current && res && typeof res === 'object') {
          syncSettingsRef.current = res;
          lastCommittedSyncSettingsRef.current = res;
          setSyncSettings(res);
        }
      })
      .catch(() => {});
    refreshDriveState({ seedOAuthInput: true });

    let active = true;
    let unlisten = null;
    listen('cloud-sync-progress', (event) => {
      if (typeof event.payload === 'string') {
        setDriveProgressText(event.payload);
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
  }, []);

  const handleSaveOAuthConfig = async (clearSecret = false) => {
    if (!window.__TAURI_INTERNALS__ || driveBusy) return;
    const trimmedId = oauthClientId.trim();
    if (!trimmedId && !oauthHasBuiltin) {
      setDriveMessage({ isError: true, text: 'Enter your Google Desktop OAuth Client ID before saving.' });
      return;
    }
    setDriveBusy('oauth');
    setDriveMessage(null);
    try {
      await invoke('set_drive_oauth_config', {
        clientId: trimmedId,
        clientSecret: clearSecret ? '' : (oauthClientSecret.trim() || null),
      });
      setOauthClientSecret('');
      await refreshDriveState();
      setDriveMessage({
        isError: false,
        text: clearSecret
          ? 'Cleared saved OAuth Client Secret.'
          : (trimmedId ? 'Google OAuth client settings saved.' : 'Custom OAuth settings cleared.'),
      });
      if (trimmedId) setShowOAuthSetup(false);
    } catch (err) {
      setDriveMessage({ isError: true, text: String(err?.message || err || 'Could not save OAuth settings.') });
    } finally {
      setDriveBusy('');
    }
  };

  const handleLinkGoogleDrive = async () => {
    if (!window.__TAURI_INTERNALS__ || driveBusy) return;
    setDriveMessage(null);
    setDriveCancelling(false);
    setDriveBusy('link');
    try {
      const res = await invoke('link_google_drive');
      setDriveStatus(res);
      setDriveMessage({ isError: false, text: `Linked Google Drive${res?.email ? ` (${res.email})` : ''}.` });
    } catch (err) {
      const msg = String(err?.message || err || 'Google Drive sign-in failed.');
      const cancelled = msg.toLowerCase().includes('cancelled');
      setDriveMessage({ isError: !cancelled, text: msg });
      if (msg.includes('Client ID')) setShowOAuthSetup(true);
    } finally {
      setDriveBusy('');
      setDriveCancelling(false);
      refreshDriveState();
    }
  };

  const handleCancelDriveLink = () => {
    setDriveCancelling(true);
    invoke('cancel_google_drive_link').catch(() => {});
  };

  const handleConfirmUnlinkDrive = async () => {
    if (!window.__TAURI_INTERNALS__ || driveBusy) return;
    setDriveBusy('unlink');
    setDriveMessage(null);
    try {
      const deletedFolders = await invoke('unlink_google_drive', {
        deleteCloudFolder: deleteDriveFolderOnUnlink,
      });
      const requestedDelete = deleteDriveFolderOnUnlink;
      setConfirmUnlinkDrive(false);
      setDeleteDriveFolderOnUnlink(false);
      await refreshDriveState();
      setDriveMessage({
        isError: false,
        text: requestedDelete
          ? deletedFolders > 0
            ? 'Google Drive unlinked and DeadStreamSync folder deleted.'
            : 'Google Drive unlinked (no DeadStreamSync folder found in Drive).'
          : 'Google Drive unlinked.',
      });
    } catch (err) {
      setDriveMessage({ isError: true, text: String(err?.message || err || 'Could not unlink Google Drive.') });
    } finally {
      setDriveBusy('');
    }
  };

  const handleSyncAllDrive = async () => {
    if (!window.__TAURI_INTERNALS__ || driveBusy) return;
    setDriveBusy('sync');
    setDriveProgressText('Preparing sync…');
    setDriveMessage(null);
    try {
      await flushToPersistentStorage();
      const res = await invoke('sync_all_with_drive');
      await refreshDriveState();
      if (Array.isArray(res?.conflicts) && res.conflicts.length > 0) {
        setSettingsSyncConflicts(res.conflicts);
      }
      const parts = [];
      if (res?.profileUploaded) parts.push('profile synced');
      if (res?.gamesUploaded) parts.push(`${res.gamesUploaded} game(s) uploaded`);
      if (res?.gamesDownloaded) parts.push(`${res.gamesDownloaded} game(s) updated from Drive`);
      if (res?.conflicts?.length) parts.push(`${res.conflicts.length} conflict(s) need review`);
      if (res?.errors?.length) parts.push(`${res.errors.length} issue(s): ${res.errors[0]}`);
      setDriveMessage({
        isError: Boolean(res?.errors?.length),
        text: parts.length ? `Drive sync complete (${parts.join(', ')}).` : 'Everything is already up to date with Google Drive.',
      });
    } catch (err) {
      setDriveMessage({ isError: true, text: String(err?.message || err || 'Google Drive sync failed.') });
    } finally {
      setDriveBusy('');
      setDriveProgressText('');
    }
  };

  const handleConfirmDriveRestore = async () => {
    if (!window.__TAURI_INTERNALS__ || driveBusy) return;
    setDriveBusy('restore-drive');
    try {
      cancelPendingProfileCloudSync();
      const res = await invoke('restore_profile_from_drive', { restoreSaves: driveRestoreSaves });
      await reloadLocalStorageFromDisk();
      cancelPendingProfileCloudSync();
      setDriveRestoreResult(res);
    } catch (err) {
      setDriveMessage({ isError: true, text: String(err?.message || err || 'Could not restore from Google Drive.') });
      setConfirmDriveRestore(false);
    } finally {
      setDriveBusy('');
    }
  };

  const handleResolveSettingsConflict = async (resolution) => {
    const active = settingsSyncConflicts[0];
    if (!active || resolvingSettingsConflict) return;
    setResolvingSettingsConflict(true);
    setResolvingSettingsAction(resolution);
    setSettingsConflictError('');
    try {
      await invoke('resolve_game_launch_conflict', {
        appId: Number(active.appId),
        title: active.title,
        resolution,
      });
      const remaining = settingsSyncConflicts.slice(1);
      setSettingsSyncConflicts(remaining);
      if (remaining.length === 0) {
        await refreshDriveState();
        setDriveMessage({ isError: false, text: 'All Drive sync conflicts resolved.' });
      }
    } catch (err) {
      setSettingsConflictError(String(err?.message || err || 'Conflict resolution failed.'));
    } finally {
      setResolvingSettingsConflict(false);
      setResolvingSettingsAction('');
    }
  };

  const syncSeqRef = useRef(0);

  const updateSyncSettings = (patch) => {
    const nextSnapshot = { ...syncSettingsRef.current, ...patch };
    syncSettingsRef.current = nextSnapshot;
    setSyncSettings(nextSnapshot);
    if (!window.__TAURI_INTERNALS__) return;
    const seq = ++syncSeqRef.current;
    syncSettingsQueueRef.current = syncSettingsQueueRef.current.then(async () => {
      try {
        const saved = await invoke('set_sync_settings', { settings: nextSnapshot });
        if (mountedRef.current && saved) {
          lastCommittedSyncSettingsRef.current = saved;
          if (seq === syncSeqRef.current) {
            syncSettingsRef.current = saved;
            setSyncSettings(saved);
          }
        }
      } catch (err) {
        if (mountedRef.current && seq === syncSeqRef.current) {
          const rollback = lastCommittedSyncSettingsRef.current;
          syncSettingsRef.current = rollback;
          setSyncSettings(rollback);
        }
        if (mountedRef.current) {
          setBackupStatus({
            isError: true,
            text: String(err?.message || err || 'Could not save sync settings.'),
          });
        }
      }
    });
  };

  const handleExportBackupZip = async () => {
    if (!window.__TAURI_INTERNALS__ || backupBusy) return;
    setBackupStatus(null);
    try {
      const zipPath = await invoke('pick_export_backup_zip');
      if (!zipPath) return;
      setBackupBusy('export');
      await flushToPersistentStorage();
      const res = await invoke('export_full_backup_zip', { zipPath });
      const mb = ((res?.totalBytes || 0) / (1024 * 1024)).toFixed(2);
      setBackupStatus({
        isError: false,
        text: `Backup saved (${res.gameCount} games, ${res.saveSnapshotCount} save archives, ${mb} MB).`,
      });
    } catch (err) {
      setBackupStatus({ isError: true, text: String(err?.message || err || 'Backup export failed.') });
    } finally {
      setBackupBusy('');
    }
  };

  const handlePickRestoreBackupZip = async () => {
    if (!window.__TAURI_INTERNALS__ || backupBusy) return;
    setBackupStatus(null);
    setRestoreResult(null);
    try {
      const zipPath = await invoke('pick_restore_backup_zip');
      if (!zipPath) return;
      setBackupBusy('inspect');
      const info = await invoke('inspect_backup_zip', { zipPath });
      setRestoreSavesChoice(true);
      setRestorePreview(info);
    } catch (err) {
      setBackupStatus({ isError: true, text: String(err?.message || err || 'Could not inspect backup file.') });
    } finally {
      setBackupBusy('');
    }
  };

  const handleConfirmRestoreBackup = async () => {
    if (!restorePreview?.zipPath || backupBusy) return;
    setBackupBusy('restore');
    try {
      cancelPendingProfileCloudSync();
      const res = await invoke('restore_full_backup_zip', {
        zipPath: restorePreview.zipPath,
        restoreSaves: restoreSavesChoice,
      });
      await reloadLocalStorageFromDisk();
      cancelPendingProfileCloudSync();
      setRestoreResult(res);
    } catch (err) {
      setBackupStatus({ isError: true, text: String(err?.message || err || 'Backup restore failed.') });
      setRestorePreview(null);
    } finally {
      setBackupBusy('');
    }
  };

  useEffect(() => {
    setProfileNameDraft(activeProfile?.name || '');
    setProfileImageError('');
  }, [activeProfile?.id, activeProfile?.name]);

  const handleProfileImagePick = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const avatar = await imageFileToAvatarDataUrl(file);
      onUpdateActiveProfile?.({ avatar });
      setProfileImageError('');
    } catch (error) {
      setProfileImageError(String(error?.message || error || 'Could not use that profile image.'));
    }
  };

  const bstStatus = betterSteamToolsUpdater?.bstStatus || null;
  const bstNeedsInstall = Boolean(bstStatus?.needsInstall);
  const bstUpdateAvailable = Boolean(bstStatus?.updateAvailable);

  const handleReinstallTools = async () => {
    if (toolsActionState || betterSteamToolsUpdater?.applying) return;
    setToolsActionState('reinstalling');
    setToolsMessage(null);
    try {
      const receipt = await onReinstallBetterSteamTools?.(
        bstStatus?.downloadUrl
          ? {
              zipUrl: bstStatus.downloadUrl,
              expectedSha256: bstStatus.archiveSha256 || null,
              version: bstStatus.latestVersion || null,
              remoteZipSha: bstStatus.remoteZipSha || null,
            }
          : null
      );
      setToolsMessage({
        isError: false,
        text: receipt?.message || 'BetterSteamTools installed successfully.',
      });
      await betterSteamToolsUpdater?.refreshBstStatus?.();
      onRefreshSteamLibrary?.();
    } catch (error) {
      setToolsMessage({
        isError: true,
        text: String(error?.message || error || 'Failed to install BetterSteamTools.'),
      });
    } finally {
      setToolsActionState('');
    }
  };

  const handleClearSteamCache = async () => {
    if (clearSteamCacheState) return;
    setClearSteamCacheState('clearing');
    setClearSteamCacheMessage(null);
    try {
      const receipt = await onClearSteamDownloadCache?.();
      setClearSteamCacheMessage({
        isError: false,
        text: receipt?.message || 'Steam download cache cleared successfully.',
      });
    } catch (error) {
      setClearSteamCacheMessage({
        isError: true,
        text: String(error?.message || error || 'Failed to clear Steam download cache.'),
      });
    } finally {
      setClearSteamCacheState('');
    }
  };

  const runCacheAction = async (action, callback) => {
    if (cacheAction) return;
    setCacheAction(action);
    setCacheMessage('');
    try {
      setCacheMessage(await callback());
    } catch (error) {
      setCacheMessage(String(error?.message || error || 'Could not clear the cache.'));
    } finally {
      setCacheAction('');
    }
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="h-full overflow-y-auto overscroll-y-none px-4 pb-10 pt-14 sm:px-6 sm:pb-12 sm:pt-16">
        <div className="mx-auto max-w-4xl">
          <header className="mb-6 border-b border-white/10 pb-5">
            <h1 className="text-2xl font-bold leading-tight text-white">Settings</h1>
            <p className="mt-1 text-xs text-gray-400">Make DeadStream feel right on your desktop.</p>
          </header>

          {/* Profile Section */}
          <section aria-labelledby="profile-settings-heading" className="mb-6">
            <h2 id="profile-settings-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Profile</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow title="Profile name" description="Choose a name shown in the sidebar profile menu.">
                <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
                  <input
                    type="text"
                    maxLength={32}
                    value={profileNameDraft}
                    onChange={(event) => setProfileNameDraft(event.target.value)}
                    aria-label="Profile name"
                    className="h-8 w-full min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-3 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 sm:w-52"
                  />
                  <button
                    type="button"
                    disabled={!profileNameDraft.trim() || profileNameDraft.trim() === activeProfile?.name}
                    onClick={() => onUpdateActiveProfile?.({ name: profileNameDraft })}
                    className="h-8 flex-shrink-0 rounded-lg bg-white px-3.5 text-xs font-normal text-black transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Save
                  </button>
                </div>
              </SettingRow>

              <SettingRow title="Profile picture" description="Choose a square image; DeadStream crops it to fit your profile avatar.">
                <div className="flex w-full flex-wrap items-center gap-2.5 sm:w-auto sm:justify-end">
                  <span className="grid h-8 w-8 flex-shrink-0 place-items-center overflow-hidden rounded-full bg-[#3b3d3e]">
                    {activeProfile?.avatar ? (
                      <img src={activeProfile.avatar} alt="Current profile picture" className="h-full w-full object-cover" />
                    ) : (
                      <svg viewBox="0 0 24 24" className="h-[68%] w-[68%]" fill="none" aria-hidden="true">
                        <circle cx="12" cy="8" r="4" fill="#aeb2b5" />
                        <path d="M4.5 20c.35-3.55 3.4-6 7.5-6s7.15 2.45 7.5 6H4.5Z" fill="#aeb2b5" />
                      </svg>
                    )}
                  </span>
                  <label className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white focus-within:ring-1 focus-within:ring-white/40">
                    Change picture
                    <input type="file" accept="image/*" onChange={handleProfileImagePick} className="sr-only" aria-label="Change profile picture" />
                  </label>
                  {activeProfile?.avatar && (
                    <button
                      type="button"
                      onClick={() => onUpdateActiveProfile?.({ avatar: null })}
                      className="h-8 rounded-lg px-2 text-xs text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </SettingRow>

              <SettingRow
                title="Delete profile"
                description={profileCount > 1
                  ? `Delete ${activeProfile?.name || 'this profile'} and its library, favorites, and profile picture.`
                  : 'At least one profile must remain, so this profile cannot be deleted yet.'}
                last
              >
                <button
                  type="button"
                  disabled={profileCount <= 1}
                  onClick={() => setConfirmDeleteProfile(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-3 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 hover:border-red-400/30 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 size={13} />
                  Delete profile
                </button>
              </SettingRow>
            </div>
            {profileImageError && <p role="alert" className="mt-2 text-xs text-red-300">{profileImageError}</p>}
          </section>

          {/* Appearance Section */}
          <section aria-labelledby="appearance-heading" className="mb-6">
            <h2 id="appearance-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Appearance</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow title="Frosted sidebar" description="Use translucent frosted glass on the sidebar revealing your desktop behind the window.">
                <ToggleSwitch label="Frosted sidebar" checked={frostedSidebar} onChange={onFrostedSidebarChange} />
              </SettingRow>
              <SettingRow title="Frosted menus" description="Use translucent frosted glass blur on profile menus, card options menus, tooltips, and dialogs.">
                <ToggleSwitch label="Frosted menus" checked={frostedMenus} onChange={onFrostedMenusChange} />
              </SettingRow>
              <SettingRow title="Compact sidebar" description="Keep navigation icons-only when there is room to expand.">
                <ToggleSwitch label="Compact sidebar" checked={sidebarCollapsed} onChange={onSidebarCollapsedChange} />
              </SettingRow>
              <SettingRow
                title="Keep running in system tray on close"
                description="Hide DeadStream to the Windows tray instead of quitting when closing the window, keeping downloads and game-exit cloud sync active. Right-click the tray icon to quit."
              >
                <ToggleSwitch
                  label="Keep running in system tray on close"
                  checked={closeToTray}
                  onChange={onCloseToTrayChange}
                />
              </SettingRow>
              <SettingRow title="Open on launch" description="Choose which page DeadStream opens to." last>
                <CleanSelect
                  ariaLabel="Open on launch"
                  value={startupPage}
                  onChange={onStartupPageChange}
                  className="w-36"
                  options={[
                    { value: 'home', label: 'Home' },
                    { value: 'search', label: 'Search' },
                    { value: 'library', label: 'Library' },
                    { value: 'lobbies', label: 'Lobbies' },
                  ]}
                />
              </SettingRow>
            </div>
          </section>

          {/* Updates Section */}
          <section aria-labelledby="updates-heading" className="mb-6">
            <h2 id="updates-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Updates</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow
                title="Current version"
                description={
                  autoUpdater?.updateInfo?.update_available
                    ? `DeadStream v${autoUpdater.updateInfo.latest_version} is available for download. All your profiles, games, and settings will remain intact.`
                    : autoUpdater?.lastChecked
                      ? `Up to date (v${autoUpdater.updateInfo?.current_version || '1.3.0'}). Checked ${autoUpdater.lastChecked.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
                      : `Installed: v${autoUpdater?.updateInfo?.current_version || '1.3.0'}.`
                }
              >
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {autoUpdater?.status === 'downloading' ? (
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-white">
                        {Math.round(autoUpdater.downloadProgress.percent)}%
                      </span>
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-white transition-all duration-150"
                          style={{ width: `${Math.max(4, autoUpdater.downloadProgress.percent)}%` }}
                        />
                      </div>
                    </div>
                  ) : autoUpdater?.status === 'ready' ? (
                    <span className="flex items-center gap-1.5 text-xs text-gray-300">
                      <LoaderCircle size={13} className="animate-spin text-white" />
                      Restarting…
                    </span>
                  ) : autoUpdater?.updateInfo?.update_available ? (
                    <button
                      type="button"
                      onClick={() => autoUpdater?.setShowUpdateDialog?.(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white px-3.5 text-[13px] font-semibold text-[#202020] transition-colors hover:bg-gray-200"
                    >
                      <Download size={13} />
                      Update available
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={autoUpdater?.status === 'checking'}
                      onClick={() => autoUpdater?.checkForUpdates?.(false)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                    >
                      {autoUpdater?.status === 'checking' ? (
                        <>
                          <LoaderCircle size={13} className="animate-spin text-gray-400" />
                          Checking…
                        </>
                      ) : (
                        <>
                          <RefreshCw size={13} />
                          Check for updates
                        </>
                      )}
                    </button>
                  )}
                </div>
              </SettingRow>

              <SettingRow
                title="Automatic updates"
                description="Check for new releases in the background when DeadStream opens."
                last
              >
                <ToggleSwitch
                  label="Automatic updates"
                  checked={autoUpdater?.autoCheckEnabled ?? true}
                  onChange={autoUpdater?.toggleAutoCheck}
                />
              </SettingRow>
            </div>
            {autoUpdater?.errorMessage && (
              <p role="alert" className="mt-2 text-xs text-red-300">
                {autoUpdater.errorMessage}
              </p>
            )}
            {autoUpdater?.status === 'up_to_date' && (
              <div className="mt-2 flex items-center gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 size={13} />
                <span>You're on the latest version of DeadStream.</span>
              </div>
            )}
          </section>

          {/* Home Section */}
          <section aria-labelledby="home-heading" className="mb-6">
            <h2 id="home-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Home</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow title="Rotate featured games" description="Cycle through home page banners automatically.">
                <ToggleSwitch label="Rotate featured games" checked={autoRotate} onChange={onAutoRotateChange} />
              </SettingRow>
              <SettingRow title="Reduce motion" description="Shorten interface animations and transitions.">
                <ToggleSwitch label="Reduce motion" checked={reduceMotion} onChange={onReduceMotionChange} />
              </SettingRow>
              <SettingRow
                title="Show latest news on startup"
                description="Show a compact dialog for new announcements once when DeadStream opens."
                last
              >
                <div className="flex items-center gap-3">
                  {hasLatestNews && (
                    <button
                      type="button"
                      onClick={() => onViewLatestNews?.()}
                      className="inline-flex h-8 shrink-0 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                    >
                      View latest
                    </button>
                  )}
                  <ToggleSwitch
                    label="Show latest news on startup"
                    checked={showNewsOnStartup}
                    onChange={onShowNewsOnStartupChange}
                  />
                </div>
              </SettingRow>
            </div>
          </section>

          {/* Cache & Storage Section */}
          <section aria-labelledby="cache-heading" className="mb-6">
            <h2 id="cache-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Cache &amp; storage</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow
                title="Steam download cache"
                description="Clears temporary download chunks, staging files, and HTTP caches across your Steam libraries, then restarts Steam cleanly."
              >
                <button
                  type="button"
                  disabled={Boolean(clearSteamCacheState)}
                  onClick={handleClearSteamCache}
                  className="inline-flex h-8 shrink-0 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  {clearSteamCacheState === 'clearing' ? 'Clearing…' : 'Clear download cache'}
                </button>
              </SettingRow>
              <SettingRow title="Downloaded game images" description="Remove the local covers and headers DeadStream saved for your library and search cards. Images download again when needed.">
                <button
                  type="button"
                  disabled={Boolean(cacheAction)}
                  onClick={() => runCacheAction('artwork', onClearArtworkCache)}
                  className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  {cacheAction === 'artwork' ? 'Clearing…' : 'Clear downloaded images'}
                </button>
              </SettingRow>
              <SettingRow title="WebView cache" description="Clear the WebView’s cached files and site data. DeadStream’s local settings and library data are restored afterward." last>
                <button
                  type="button"
                  disabled={Boolean(cacheAction)}
                  onClick={() => runCacheAction('webview', onClearWebviewCache)}
                  className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  {cacheAction === 'webview' ? 'Clearing…' : 'Clear WebView cache'}
                </button>
              </SettingRow>
            </div>
            {clearSteamCacheMessage && (
              <p role="status" className={`mt-2 text-xs ${clearSteamCacheMessage.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                {clearSteamCacheMessage.text}
              </p>
            )}
            {cacheMessage && <p role="status" className="mt-2 text-xs text-gray-400">{cacheMessage}</p>}
          </section>

          {/* Steam Library Section */}
          <section aria-labelledby="steam-library-heading" className="mb-6">
            <h2 id="steam-library-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Steam library</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow
                title="Steam directory"
                description="Location of your Steam installation. DeadStream auto-detects this folder, or you can browse and set it manually."
              >
                <div className="flex w-full min-w-0 flex-col gap-2 lg:w-[min(32rem,48vw)]">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={steamDirectory}
                      onChange={(e) => onSteamDirectoryChange?.(e.target.value)}
                      placeholder="Auto-detected Steam folder"
                      spellCheck="false"
                      className="h-8 min-w-0 flex-1 basis-48 rounded-lg border border-white/10 bg-[#1c1d1e] px-3 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 sm:w-72"
                    />
                    <button
                      type="button"
                      onClick={onBrowseSteamDirectory}
                      title="Browse for folder"
                      className="inline-flex h-8 flex-shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                    >
                      <FolderOpen size={13} />
                      <span>Browse</span>
                    </button>
                    <button
                      type="button"
                      onClick={onAutoDetectSteamDirectory}
                      title="Auto-detect Steam folder"
                      className="inline-flex h-8 flex-shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                    >
                      Detect
                    </button>
                  </div>
                  {steamDirectoryStatus && (
                    <p role="status" className={`text-xs ${steamDirectoryStatus.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                      {steamDirectoryStatus.message}
                    </p>
                  )}
                </div>
              </SettingRow>

              <SettingRow
                title="Include manifests"
                description="Copy depot manifests when installing games to your Steam library."
              >
                <ToggleSwitch label="Include manifests" checked={includeManifests} onChange={onIncludeManifestsChange} />
              </SettingRow>

              <SettingRow
                title="BetterSteamTools"
                description="Installs or reinstalls BetterSteamTools integration into your Steam directory. Closes Steam, clears download cache, cleans conflicting DLLs, and deploys the latest tools."
              >
                <div className="flex flex-wrap items-center justify-end gap-3">
                  {bstStatus?.steamFound && (
                    <span className="text-xs text-gray-400">
                      {bstUpdateAvailable
                        ? `Update available: ${bstStatus.latestVersion || 'latest'}${bstStatus.currentVersion ? ` (installed: ${bstStatus.currentVersion})` : ''}`
                        : bstNeedsInstall
                          ? 'Not installed'
                          : bstStatus.isInstalled
                            ? `Installed${bstStatus.currentVersion ? `: ${bstStatus.currentVersion}` : ''}${bstStatus.isManualInstall ? ' · manual' : ''}`
                            : null}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(toolsActionState) || Boolean(betterSteamToolsUpdater?.applying)}
                    onClick={handleReinstallTools}
                    className="inline-flex h-8 shrink-0 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                  >
                    {toolsActionState === 'reinstalling' || betterSteamToolsUpdater?.applying
                      ? (bstNeedsInstall ? 'Installing…' : bstUpdateAvailable ? 'Updating…' : 'Reinstalling…')
                      : (bstNeedsInstall ? 'Install' : bstUpdateAvailable ? 'Update' : 'Reinstall')}
                  </button>
                </div>
              </SettingRow>

              <SettingRow
                title="Auto-update BetterSteamTools"
                description="Automatically update BetterSteamTools at startup when an existing installation is outdated and no games are running."
              >
                <ToggleSwitch
                  label="Auto-update BetterSteamTools"
                  checked={Boolean(betterSteamToolsUpdater?.autoUpdateEnabled)}
                  onChange={(enabled) => betterSteamToolsUpdater?.setAutoUpdateEnabled?.(enabled)}
                />
              </SettingRow>

              <SettingRow
                title="Local Steam sync"
                description="Reads game IDs from Steam’s local files and playtime from this PC’s Steam account config."
                last
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xs text-gray-400">
                    {steamScanStatus === 'loading' || steamScanStatus === 'refreshing'
                      ? 'Scanning Steam…'
                      : steamScanStatus === 'ready' || steamScanStatus === 'cached'
                        ? `${steamGameCount} local ${steamGameCount === 1 ? 'game' : 'games'}${steamScanStatus === 'cached' ? ' · saved scan' : ''}`
                        : steamScanStatus === 'not-found'
                          ? 'Steam not found'
                          : steamScanStatus === 'unavailable'
                            ? 'Available in the desktop app'
                            : 'Steam scan failed'}
                  </span>
                  <button
                    type="button"
                    onClick={onRefreshSteamLibrary}
                    disabled={steamScanStatus === 'loading' || steamScanStatus === 'refreshing'}
                    className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                  >
                    Refresh
                  </button>
                </div>
              </SettingRow>
            </div>
            {toolsMessage && (
              <p role="status" className={`mt-2 text-xs ${toolsMessage.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                {toolsMessage.text}
              </p>
            )}
            {!toolsMessage && betterSteamToolsUpdater?.autoUpdatedNotice && (
              <p role="status" className="mt-2 text-xs text-emerald-400">
                {betterSteamToolsUpdater.autoUpdatedNotice}
              </p>
            )}
            {steamScanError && <p role="status" className="mt-2 text-xs text-gray-500">{steamScanError}</p>}
          </section>

          {/* Library Section */}
          <section aria-labelledby="library-settings-heading" className="mb-6">
            <h2 id="library-settings-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Library</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow
                title="Show installed Steam games"
                description="Include games already installed through Steam in this profile’s library."
              >
                <ToggleSwitch
                  label="Show installed Steam games"
                  checked={showInstalledGames}
                  onChange={onShowInstalledGamesChange}
                />
              </SettingRow>

              <SettingRow
                title="Ask to install bypass"
                description="Prompt before applying game bypasses on first launch. When disabled, bypasses will be applied automatically by default."
              >
                <ToggleSwitch
                  label="Ask to install bypass"
                  checked={askToInstallBypass}
                  onChange={onAskToInstallBypassChange}
                />
              </SettingRow>

              <SettingRow
                title="Clear collection"
                description={`${libraryCount} ${libraryCount === 1 ? 'game' : 'games'} shown in your DeadStream library. This clears the local list until you add more.`}
                last
              >
                {confirmClear ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="h-8 rounded-lg px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      Keep games
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClearLibrary();
                        setConfirmClear(false);
                      }}
                      className="h-8 rounded-lg bg-red-600 px-3 text-xs font-medium text-white transition-colors hover:bg-red-500"
                    >
                      Clear collection
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    disabled={!libraryCount}
                    className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-300 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Clear collection
                  </button>
                )}
              </SettingRow>
            </div>
          </section>

          {/* Discord Rich Presence Section */}
          {discordRpcSettings && (
            <section aria-labelledby="discord-rpc-heading" className="mb-6">
              <h2 id="discord-rpc-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Discord Rich Presence</h2>
              <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                <SettingRow
                  title="Enable Discord Rich Presence"
                  description={
                    discordRpcSettings.enabled
                      ? (discordRpcStatus?.message || 'Share your DeadStream activity and current game on Discord.')
                      : 'Discord Rich Presence is currently disabled.'
                  }
                >
                  <div className="flex items-center gap-3">
                    {discordRpcSettings.enabled && (
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-block h-2 w-2 rounded-full ${
                            discordRpcStatus?.connected
                              ? 'bg-emerald-400'
                              : discordRpcStatus?.clientIdConfigured
                                ? 'bg-amber-400'
                                : 'bg-gray-500'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={onReconnectDiscordRpc}
                          className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                        >
                          Reconnect
                        </button>
                      </div>
                    )}
                    <ToggleSwitch
                      label="Enable Discord Rich Presence"
                      checked={Boolean(discordRpcSettings.enabled)}
                      onChange={(enabled) => onUpdateDiscordRpcSettings?.({ enabled })}
                    />
                  </div>
                </SettingRow>

                <div
                  className={discordRpcSettings.enabled ? '' : 'cursor-not-allowed'}
                  aria-disabled={!discordRpcSettings.enabled}
                >
                  <div className={discordRpcSettings.enabled ? '' : 'pointer-events-none select-none opacity-45 transition-opacity'}>
                    <SettingRow
                      title="Discord Application ID"
                      description="Application ID from the Discord Developer Portal (named DeadStream) used to connect Rich Presence."
                    >
                      <input
                        type="text"
                        inputMode="numeric"
                        disabled={!discordRpcSettings.enabled}
                        value={discordRpcSettings.clientId || ''}
                        onChange={(event) => onUpdateDiscordRpcSettings?.({ clientId: event.target.value.replace(/[^\d]/g, '') })}
                        placeholder="1578037348434837524"
                        aria-label="Discord Application ID"
                        spellCheck="false"
                        className="h-8 w-full min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-3 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 placeholder:text-gray-500 disabled:cursor-not-allowed sm:w-56"
                      />
                    </SettingRow>

                    <SettingRow
                      title="Show current page"
                      description="Display what page you are browsing (Homepage, Search, Library, Downloads, or Settings) when not in a game."
                    >
                      <ToggleSwitch
                        label="Show current page"
                        disabled={!discordRpcSettings.enabled}
                        checked={Boolean(discordRpcSettings.showPageStatus)}
                        onChange={(showPageStatus) => onUpdateDiscordRpcSettings?.({ showPageStatus })}
                      />
                    </SettingRow>

                    <SettingRow
                      title="Show active game"
                      description="Display the game title you are currently playing instead of browsing status."
                    >
                      <ToggleSwitch
                        label="Show active game"
                        disabled={!discordRpcSettings.enabled}
                        checked={Boolean(discordRpcSettings.showGameStatus)}
                        onChange={(showGameStatus) => onUpdateDiscordRpcSettings?.({ showGameStatus })}
                      />
                    </SettingRow>

                    <SettingRow
                      title="Show game name as activity title"
                      description="Display 'Playing <Game Name>' instead of 'Playing DeadStream' on your Discord profile while keeping everything else the same."
                    >
                      <ToggleSwitch
                        label="Show game name as activity title"
                        disabled={!discordRpcSettings.enabled}
                        checked={discordRpcSettings.showGameNameAsActivity !== false}
                        onChange={(showGameNameAsActivity) => onUpdateDiscordRpcSettings?.({ showGameNameAsActivity })}
                      />
                    </SettingRow>

                    <SettingRow
                      title="Show game logo"
                      description="Use the running game's logo icon as the main image on Discord; otherwise show the DeadStream logo."
                    >
                      <ToggleSwitch
                        label="Show game logo"
                        disabled={!discordRpcSettings.enabled}
                        checked={Boolean(discordRpcSettings.showGameArtwork)}
                        onChange={(showGameArtwork) => onUpdateDiscordRpcSettings?.({ showGameArtwork })}
                      />
                    </SettingRow>

                    <SettingRow
                      title="Show DeadStream small badge"
                      description="Display the smaller DeadStream logo overlay in the corner while playing a game."
                    >
                      <ToggleSwitch
                        label="Show DeadStream small badge"
                        disabled={!discordRpcSettings.enabled}
                        checked={Boolean(discordRpcSettings.showSmallLogo)}
                        onChange={(showSmallLogo) => onUpdateDiscordRpcSettings?.({ showSmallLogo })}
                      />
                    </SettingRow>

                    <SettingRow
                      title="Show elapsed timer"
                      description="Display how long you have been browsing or playing the current game."
                    >
                      <ToggleSwitch
                        label="Show elapsed timer"
                        disabled={!discordRpcSettings.enabled}
                        checked={Boolean(discordRpcSettings.showElapsedTime)}
                        onChange={(showElapsedTime) => onUpdateDiscordRpcSettings?.({ showElapsedTime })}
                      />
                    </SettingRow>

                    <SettingRow
                      title="Show action button"
                      description="Show a clickable button on your Discord profile (visible to other Discord users)."
                    >
                      <ToggleSwitch
                        label="Show action button"
                        disabled={!discordRpcSettings.enabled}
                        checked={Boolean(discordRpcSettings.showButton)}
                        onChange={(showButton) => onUpdateDiscordRpcSettings?.({ showButton })}
                      />
                    </SettingRow>

                    <SettingRow
                      title="Custom status text & logo"
                      description="Personalize the messages shown for each page, active games, and the DeadStream image URL."
                      stacked
                    >
                      <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
                        {DISCORD_RPC_TEXT_FIELDS.map((field) => (
                          <RpcTextField
                            key={field.key}
                            id={field.id}
                            label={field.label}
                            type={field.type}
                            mono={field.mono}
                            maxLength={field.maxLength}
                            disabled={!discordRpcSettings.enabled}
                            value={discordRpcSettings[field.key]}
                            onChange={(val) => onUpdateDiscordRpcSettings?.({ [field.key]: val })}
                            placeholder={field.placeholder}
                          />
                        ))}
                      </div>
                    </SettingRow>

                    <SettingRow
                      title="Reset Discord Rich Presence"
                      description="Restore all Discord Rich Presence toggles, labels, and URLs to their default values."
                      last
                    >
                      <button
                        type="button"
                        disabled={!discordRpcSettings.enabled}
                        onClick={onResetDiscordRpcSettings}
                        className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Reset defaults
                      </button>
                    </SettingRow>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Backups & Sync Section */}
          <section aria-labelledby="backups-sync-heading" className="mb-6">
            <h2 id="backups-sync-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Backups & Sync</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow
                title={driveStatus?.linked ? `Google Drive (${driveStatus.email || driveStatus.displayName || 'Linked'})` : 'Google Drive sync'}
                description={
                  driveStatus?.linked
                    ? driveStatus.needsReauth
                      ? 'Authorization expired or was revoked. Unlink and re-link Google Drive to resume syncing.'
                      : `Syncs to DeadStreamSync/ on your own Drive.${driveStatus.lastProfileSyncAt ? ` Last profile sync: ${new Date(driveStatus.lastProfileSyncAt * 1000).toLocaleString()}.` : ''}`
                    : !oauthHasBuiltin && oauthConfigLoaded && !driveStatus?.configuredClientId
                      ? 'Enter your own Google Cloud Desktop OAuth Client ID below to link Google Drive.'
                      : 'Link your own Google Drive with zero DeadStream account required. Only DeadStream’s DeadStreamSync folder is accessed.'
                }
              >
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {driveBusy === 'link' || driveStatus?.linking ? (
                    <button
                      type="button"
                      disabled={driveCancelling}
                      onClick={handleCancelDriveLink}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] disabled:opacity-50"
                    >
                      <LoaderCircle size={13} className="animate-spin" />
                      <span>{driveCancelling ? 'Cancelling…' : 'Cancel sign-in'}</span>
                    </button>
                  ) : driveStatus?.linked ? (
                    <>
                      <button
                        type="button"
                        disabled={Boolean(driveBusy)}
                        onClick={handleSyncAllDrive}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200 disabled:cursor-wait disabled:opacity-60"
                      >
                        <RefreshCw size={13} className={driveBusy === 'sync' ? 'animate-spin' : ''} />
                        <span>{driveBusy === 'sync' ? 'Syncing…' : 'Sync now'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(driveBusy)}
                        onClick={() => {
                          setDriveRestoreResult(null);
                          setDriveRestoreSaves(true);
                          setConfirmDriveRestore(true);
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
                      >
                        <Cloud size={13} />
                        <span>Restore from Drive</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(driveBusy)}
                        onClick={() => setConfirmUnlinkDrive(true)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                      >
                        <Unlink size={13} />
                        <span>Unlink</span>
                      </button>
                    </>
                  ) : (
                    <>
                      {!oauthHasBuiltin && oauthConfigLoaded && (
                        <button
                          type="button"
                          onClick={() => setShowOAuthSetup((v) => !v)}
                          className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-300 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                        >
                          {showOAuthSetup ? 'Hide OAuth setup' : (oauthClientId ? 'OAuth configured' : 'OAuth setup')}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={Boolean(driveBusy) || (!oauthHasBuiltin && oauthConfigLoaded && !driveStatus?.configuredClientId)}
                        onClick={handleLinkGoogleDrive}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Link2 size={13} />
                        <span>Link Google Drive</span>
                      </button>
                    </>
                  )}
                </div>
              </SettingRow>

              {showOAuthSetup && !driveStatus?.linked && (
                <SettingRow
                  title="Google Desktop OAuth credentials"
                  description="Paste your Google Cloud Desktop App Client ID (using the non-sensitive drive.file scope)."
                  stacked
                >
                  <div className="flex w-full flex-col gap-2.5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <label htmlFor="oauth-client-id" className="text-[11px] font-medium text-gray-400">
                          Google Desktop OAuth Client ID
                        </label>
                        <input
                          id="oauth-client-id"
                          type="text"
                          value={oauthClientId}
                          onChange={(e) => setOauthClientId(e.target.value)}
                          placeholder="1234567890-xxxx.apps.googleusercontent.com"
                          spellCheck="false"
                          className={DISCORD_RPC_INPUT_CLASS}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label htmlFor="oauth-client-secret" className="text-[11px] font-medium text-gray-400">
                          Client Secret (optional)
                        </label>
                        <input
                          id="oauth-client-secret"
                          type="password"
                          value={oauthClientSecret}
                          onChange={(e) => setOauthClientSecret(e.target.value)}
                          placeholder={oauthHasSecret ? 'Client Secret saved (leave blank to keep)' : 'Client Secret (optional)'}
                          spellCheck="false"
                          className={DISCORD_RPC_INPUT_CLASS}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {oauthHasSecret && (
                        <button
                          type="button"
                          disabled={Boolean(driveBusy)}
                          onClick={() => handleSaveOAuthConfig(true)}
                          className="inline-flex h-8 items-center rounded-lg border border-red-400/20 bg-red-500/10 px-3 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                        >
                          Clear secret
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={Boolean(driveBusy)}
                        onClick={() => handleSaveOAuthConfig(false)}
                        className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.12] hover:text-white disabled:opacity-50"
                      >
                        {driveBusy === 'oauth' ? 'Saving…' : 'Save OAuth settings'}
                      </button>
                    </div>
                  </div>
                </SettingRow>
              )}

              <SettingRow
                title="Sync & backup scope"
                description="Choose exactly what DeadStream backs up to .zip archives and syncs with Google Drive."
                stacked
              >
                <div className="w-full overflow-hidden rounded-lg border border-white/[0.08] bg-[#1a1b1c]">
                  <SyncBreadcrumbBar
                    segments={['Backups & Sync', 'Data Scope']}
                    summary={`${[
                      syncSettings.syncLibrary,
                      syncSettings.syncLibrary && syncSettings.syncSteamLua,
                      syncSettings.syncAppSettings,
                      syncSettings.syncGoldbergGlobal,
                      syncSettings.syncGameSaves,
                      syncSettings.syncGoldbergGameSettings,
                    ].filter(Boolean).length} / 6 active`}
                    expanded={syncScopeExpanded}
                    onToggleExpand={() => setSyncScopeExpanded((v) => !v)}
                    presets={[
                      {
                        label: 'Full',
                        active:
                          syncSettings.syncLibrary &&
                          syncSettings.syncSteamLua &&
                          syncSettings.syncAppSettings &&
                          syncSettings.syncGoldbergGlobal &&
                          syncSettings.syncGameSaves &&
                          syncSettings.syncGoldbergGameSettings,
                        onClick: () =>
                          updateSyncSettings({
                            syncLibrary: true,
                            syncSteamLua: true,
                            syncAppSettings: true,
                            syncGoldbergGlobal: true,
                            syncGameSaves: true,
                            syncGoldbergGameSettings: true,
                            autoSyncSaves: true,
                            autoSyncProfile: true,
                          }),
                      },
                      {
                        label: 'Saves only',
                        active:
                          syncSettings.syncGameSaves &&
                          !syncSettings.syncLibrary &&
                          !syncSettings.syncSteamLua &&
                          !syncSettings.syncAppSettings &&
                          !syncSettings.syncGoldbergGlobal &&
                          !syncSettings.syncGoldbergGameSettings,
                        onClick: () =>
                          updateSyncSettings({
                            syncLibrary: false,
                            syncSteamLua: false,
                            syncAppSettings: false,
                            syncGoldbergGlobal: false,
                            syncGameSaves: true,
                            syncGoldbergGameSettings: false,
                            autoSyncSaves: true,
                          }),
                      },
                      {
                        label: 'Library & configs',
                        active:
                          syncSettings.syncLibrary &&
                          syncSettings.syncSteamLua &&
                          syncSettings.syncAppSettings &&
                          syncSettings.syncGoldbergGlobal &&
                          syncSettings.syncGoldbergGameSettings &&
                          !syncSettings.syncGameSaves,
                        onClick: () =>
                          updateSyncSettings({
                            syncLibrary: true,
                            syncSteamLua: true,
                            syncAppSettings: true,
                            syncGoldbergGlobal: true,
                            syncGameSaves: false,
                            syncGoldbergGameSettings: true,
                          }),
                      },
                    ]}
                  />

                  <SyncCollapsibleBody expanded={syncScopeExpanded}>
                    <div>
                      <SyncBranchNode
                        title="Sync library & profiles"
                        description="Profiles, library game list (including uninstalled games), favorites, 3rd-party paths, and playtime."
                        checked={syncSettings.syncLibrary}
                        onChange={(syncLibrary) => updateSyncSettings({ syncLibrary })}
                      >
                        <SyncBranchNode
                          level={1}
                          last
                          title="Steam Lua unlocks & launch args"
                          description="Backup and sync config/lua unlock files and custom per-game launch arguments."
                          checked={syncSettings.syncSteamLua}
                          disabled={!syncSettings.syncLibrary}
                          onChange={(syncSteamLua) => updateSyncSettings({ syncSteamLua })}
                        />
                      </SyncBranchNode>

                      <SyncBranchNode
                        title="Sync DeadStream app settings"
                        description="Theme toggles, startup page, Discord Rich Presence text/logo, and custom repositories."
                        checked={syncSettings.syncAppSettings}
                        onChange={(syncAppSettings) => updateSyncSettings({ syncAppSettings })}
                      />

                      <SyncBranchNode
                        title="Sync Goldberg settings"
                        description="Global Goldberg SteamEmu config (default nickname, SteamID, language) plus per-game steam_settings."
                        checked={syncSettings.syncGoldbergGlobal || syncSettings.syncGoldbergGameSettings}
                        onChange={(enabled) =>
                          updateSyncSettings({
                            syncGoldbergGlobal: enabled,
                            syncGoldbergGameSettings: enabled,
                          })
                        }
                      >
                        <SyncBranchNode
                          level={1}
                          title="Global Goldberg emulator settings"
                          description="Default account_name, user_steam_id, and language under %APPDATA%\Goldberg SteamEmu Saves\settings."
                          checked={syncSettings.syncGoldbergGlobal}
                          onChange={(syncGoldbergGlobal) => updateSyncSettings({ syncGoldbergGlobal })}
                        />
                        <SyncBranchNode
                          level={1}
                          last
                          title="Per-game Goldberg configs"
                          description="Sync each game's steam_settings folder (can still be overridden per game in Manage)."
                          checked={syncSettings.syncGoldbergGameSettings}
                          onChange={(syncGoldbergGameSettings) => updateSyncSettings({ syncGoldbergGameSettings })}
                        />
                      </SyncBranchNode>

                      <SyncBranchNode
                        title="Sync game saves"
                        description="Cloud save syncing and .zip save archiving for Goldberg, GSE, Online-Fix, Steam userdata, and custom save folders."
                        checked={syncSettings.syncGameSaves}
                        onChange={(syncGameSaves) => updateSyncSettings({ syncGameSaves })}
                      >
                        <SyncBranchNode
                          level={1}
                          last
                          title="Auto-sync on launch & exit"
                          description="Check for newer cloud saves before starting a game and snapshot/upload automatically on exit."
                          checked={syncSettings.autoSyncSaves}
                          disabled={!syncSettings.syncGameSaves}
                          onChange={(autoSyncSaves) => updateSyncSettings({ autoSyncSaves })}
                        />
                      </SyncBranchNode>

                      <SyncBranchNode
                        last
                        title="Auto-sync profile edits in background"
                        description="Automatically upload enabled profile, library, and Goldberg setting changes after edits."
                        checked={syncSettings.autoSyncProfile}
                        onChange={(autoSyncProfile) => updateSyncSettings({ autoSyncProfile })}
                      />
                    </div>
                  </SyncCollapsibleBody>
                </div>
              </SettingRow>

              <SettingRow
                title="Export backup (.zip)"
                description="Save your profiles, library list, settings, Goldberg configs, and detected game saves into one archive file."
              >
                <button
                  type="button"
                  disabled={Boolean(backupBusy)}
                  onClick={handleExportBackupZip}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  {backupBusy === 'export' ? <LoaderCircle size={13} className="animate-spin" /> : <Archive size={13} />}
                  <span>{backupBusy === 'export' ? 'Exporting…' : 'Export Backup'}</span>
                </button>
              </SettingRow>

              <SettingRow
                title="Restore from backup (.zip)"
                description="Bring back profiles, Goldberg settings, and save files on a fresh PC or reinstall. Uninstalled game saves are staged until re-linked."
              >
                <button
                  type="button"
                  disabled={Boolean(backupBusy)}
                  onClick={handlePickRestoreBackupZip}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  {backupBusy === 'inspect' ? <LoaderCircle size={13} className="animate-spin" /> : <Upload size={13} />}
                  <span>{backupBusy === 'inspect' ? 'Reading…' : 'Restore Backup'}</span>
                </button>
              </SettingRow>

              <SettingRow
                title="Rolling save backups"
                description="How many recent save snapshots DeadStream keeps per game before pruning older ones."
                last
              >
                <CleanSelect
                  ariaLabel="Rolling save backup limit"
                  value={syncSettings.maxSnapshots}
                  onChange={(val) => updateSyncSettings({ maxSnapshots: Number(val) })}
                  className="w-36"
                  options={[
                    { value: 3, label: 'Keep last 3' },
                    { value: 4, label: 'Keep last 4' },
                    { value: 5, label: 'Keep last 5' },
                  ]}
                />
              </SettingRow>
            </div>
            {driveBusy === 'sync' && driveProgressText && (
              <p role="status" className="mt-2 text-xs text-gray-300">
                {driveProgressText}
              </p>
            )}
            {driveMessage && (
              <p role={driveMessage.isError ? 'alert' : 'status'} className={`mt-2 text-xs ${driveMessage.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                {driveMessage.text}
              </p>
            )}
            {backupStatus && (
              <p role="status" className={`mt-2 text-xs ${backupStatus.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                {backupStatus.text}
              </p>
            )}
          </section>
        </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
      <DialogShell
        open={confirmDeleteProfile}
        onDismiss={() => setConfirmDeleteProfile(false)}
        labelledBy="delete-profile-title"
        describedBy="delete-profile-description"
      >
        <h2 id="delete-profile-title" className="text-xl font-bold leading-snug text-white">
          Delete “{activeProfile?.name || 'this profile'}”?
        </h2>
        <p id="delete-profile-description" className="mt-3 text-sm leading-relaxed text-gray-300">
          This permanently deletes this profile’s library, favorites, and profile picture. DeadStream will switch to another profile.
        </p>
        <div className="mt-7 flex justify-end gap-2.5">
          <button
            type="button"
            autoFocus
            onClick={() => setConfirmDeleteProfile(false)}
            className="h-8 rounded-lg px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onDeleteActiveProfile?.();
              setConfirmDeleteProfile(false);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-3.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 hover:border-red-400/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/70"
          >
            <Trash2 size={13} />
            Delete
          </button>
        </div>
      </DialogShell>

      <DialogShell
        open={Boolean(restorePreview)}
        onDismiss={() => {
          if (backupBusy === 'restore') return;
          if (restoreResult) {
            window.location.reload();
            return;
          }
          setRestorePreview(null);
        }}
        labelledBy="restore-backup-title"
        describedBy="restore-backup-description"
      >
        {restoreResult ? (
          <>
            <h2 id="restore-backup-title" className="text-xl font-bold leading-snug text-white">
              Backup restored
            </h2>
            <p id="restore-backup-description" className="mt-3 text-sm leading-relaxed text-gray-300">
              Restored {restoreResult.restoredStorageKeys} settings/profile entries and {restoreResult.restoredSaveGames} game save sets.
              {restoreResult.stagedPendingGames > 0 ? ` ${restoreResult.stagedPendingGames} game save(s) were staged until their folder is reinstalled or located.` : ''}
              {restoreResult.relinkRequiredGames > 0 ? ` ${restoreResult.relinkRequiredGames} 3rd-party game(s) need their folder re-linked in Manage.` : ''}
            </p>
            <div className="mt-7 flex justify-end">
              <button
                type="button"
                autoFocus
                onClick={() => window.location.reload()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                Reload DeadStream
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id="restore-backup-title" className="text-xl font-bold leading-snug text-white">
              Restore backup archive?
            </h2>
            <p id="restore-backup-description" className="mt-2.5 text-sm leading-relaxed text-gray-300">
              Your current local saves are backed up automatically before overwriting.
            </p>
            {restorePreview && (
              <div className="mt-4 space-y-1.5 rounded-lg border border-white/[0.08] bg-[#1c1d1e] p-3 text-xs text-gray-300">
                <div className="flex justify-between gap-4">
                  <span className="text-gray-400">Source PC</span>
                  <span className="font-medium text-white">{restorePreview.deviceName || 'Unknown'}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-400">Created</span>
                  <span className="font-medium text-white">
                    {restorePreview.createdAt ? new Date(restorePreview.createdAt * 1000).toLocaleString() : 'Unknown'}
                  </span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-400">Profiles</span>
                  <span className="font-medium text-white">
                    {restorePreview.profileNames?.length ? restorePreview.profileNames.join(', ') : 'Default'}
                  </span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-400">Library & Saves</span>
                  <span className="font-medium text-white">
                    {restorePreview.libraryGameCount} games, {restorePreview.saveGameCount} save archives, {restorePreview.goldbergConfigCount} Goldberg configs
                  </span>
                </div>
              </div>
            )}
            <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-xs text-gray-200">
              <Checkbox
                checked={restoreSavesChoice}
                onChange={setRestoreSavesChoice}
                ariaLabel="Also restore game save files"
              />
              <span>Also restore game save files and Goldberg save folders</span>
            </label>
            <div className="mt-7 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={backupBusy === 'restore'}
                onClick={() => setRestorePreview(null)}
                className="h-8 rounded-lg px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                autoFocus
                disabled={backupBusy === 'restore'}
                onClick={handleConfirmRestoreBackup}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200 disabled:cursor-wait disabled:opacity-60"
              >
                {backupBusy === 'restore' && <LoaderCircle size={13} className="animate-spin" />}
                <span>{backupBusy === 'restore' ? 'Restoring…' : 'Restore Backup'}</span>
              </button>
            </div>
          </>
        )}
      </DialogShell>

      <DialogShell
        open={confirmUnlinkDrive}
        onDismiss={() => {
          if (!driveBusy) {
            setConfirmUnlinkDrive(false);
            setDeleteDriveFolderOnUnlink(false);
          }
        }}
        labelledBy="unlink-drive-title"
        describedBy="unlink-drive-description"
      >
        <h2 id="unlink-drive-title" className="text-xl font-bold leading-snug text-white">
          Unlink Google Drive?
        </h2>
        <p id="unlink-drive-description" className="mt-3 text-sm leading-relaxed text-gray-300">
          DeadStream will revoke its token and stop cloud syncing on this PC. Your local saves and profiles are untouched.
        </p>
        <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-xs text-gray-200">
          <Checkbox
            checked={deleteDriveFolderOnUnlink}
            onChange={setDeleteDriveFolderOnUnlink}
            ariaLabel="Delete DeadStreamSync folder from Google Drive"
          />
          <span>Also delete the DeadStreamSync folder from my Google Drive</span>
        </label>
        {driveMessage?.isError && (
          <p className="mt-3 rounded-lg border border-red-400/20 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {driveMessage.text}
          </p>
        )}
        <div className="mt-7 flex justify-end gap-2.5">
          <button
            type="button"
            disabled={driveBusy === 'unlink'}
            onClick={() => {
              setConfirmUnlinkDrive(false);
              setDeleteDriveFolderOnUnlink(false);
            }}
            className="h-8 rounded-lg px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={driveBusy === 'unlink'}
            onClick={handleConfirmUnlinkDrive}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-3.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
          >
            <Unlink size={13} />
            <span>{driveBusy === 'unlink' ? 'Unlinking…' : 'Unlink'}</span>
          </button>
        </div>
      </DialogShell>

      <DialogShell
        open={confirmDriveRestore}
        onDismiss={() => {
          if (driveBusy === 'restore-drive') return;
          if (driveRestoreResult) {
            window.location.reload();
            return;
          }
          setConfirmDriveRestore(false);
        }}
        labelledBy="restore-drive-title"
        describedBy="restore-drive-description"
      >
        {driveRestoreResult ? (
          <>
            <h2 id="restore-drive-title" className="text-xl font-bold leading-snug text-white">
              Cloud backup restored
            </h2>
            <p id="restore-drive-description" className="mt-3 text-sm leading-relaxed text-gray-300">
              Restored {driveRestoreResult.restoredStorageKeys} settings/profile entries and {driveRestoreResult.restoredSaveGames} game save sets.
              {driveRestoreResult.stagedPendingGames > 0 ? ` ${driveRestoreResult.stagedPendingGames} game save(s) were staged until their folder is reinstalled or located.` : ''}
              {driveRestoreResult.relinkRequiredGames > 0 ? ` ${driveRestoreResult.relinkRequiredGames} 3rd-party game(s) need their folder re-linked in Manage.` : ''}
            </p>
            <div className="mt-7 flex justify-end">
              <button
                type="button"
                autoFocus
                onClick={() => window.location.reload()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200"
              >
                Reload DeadStream
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id="restore-drive-title" className="text-xl font-bold leading-snug text-white">
              Restore profile & saves from Google Drive?
            </h2>
            <p id="restore-drive-description" className="mt-3 text-sm leading-relaxed text-gray-300">
              Downloads your saved profile, Goldberg settings, and save files from DeadStreamSync/. Local saves are automatically backed up first.
            </p>
            <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-xs text-gray-200">
              <Checkbox
                checked={driveRestoreSaves}
                onChange={setDriveRestoreSaves}
                ariaLabel="Also restore game save files from Google Drive"
              />
              <span>Also restore game save files from Google Drive</span>
            </label>
            <div className="mt-7 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={driveBusy === 'restore-drive'}
                onClick={() => setConfirmDriveRestore(false)}
                className="h-8 rounded-lg px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                autoFocus
                disabled={driveBusy === 'restore-drive'}
                onClick={handleConfirmDriveRestore}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200 disabled:cursor-wait disabled:opacity-60"
              >
                {driveBusy === 'restore-drive' && <LoaderCircle size={13} className="animate-spin" />}
                <span>{driveBusy === 'restore-drive' ? 'Restoring…' : 'Restore from Drive'}</span>
              </button>
            </div>
          </>
        )}
      </DialogShell>

      <SyncConflictDialog
        conflict={settingsSyncConflicts[0] || null}
        context="sync"
        resolving={resolvingSettingsConflict}
        resolvingAction={resolvingSettingsAction}
        error={settingsConflictError}
        onResolve={handleResolveSettingsConflict}
        onCancel={() => {
          if (!resolvingSettingsConflict) {
            setSettingsConflictError('');
            setSettingsSyncConflicts([]);
          }
        }}
      />
    </div>
  );
};
