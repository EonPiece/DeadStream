import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Trash2, ChevronDown, Download, RefreshCw, LoaderCircle, CheckCircle2 } from 'lucide-react';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { DialogShell } from '../components/modals/DialogShell';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { imageFileToAvatarDataUrl } from '../lib/avatar';

const SettingRow = ({ title, description, children, last = false }) => (
  <div className={`group flex min-w-0 flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between ${last ? '' : 'border-b border-white/[0.06]'}`}>
    <div className="min-w-0 flex-1 pr-4">
      <h3 className="text-sm font-medium leading-tight text-white">{title}</h3>
      {description && <p className="mt-1 max-w-2xl text-xs leading-normal text-gray-400">{description}</p>}
    </div>
    <div className="flex w-full min-w-0 items-center justify-end sm:w-auto sm:flex-shrink-0">{children}</div>
  </div>
);

export const SettingsView = ({
  frostedSidebar,
  onFrostedSidebarChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  autoRotate,
  onAutoRotateChange,
  reduceMotion,
  onReduceMotionChange,
  startupPage,
  onStartupPageChange,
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

  const handleReinstallTools = async () => {
    if (toolsActionState) return;
    setToolsActionState('reinstalling');
    setToolsMessage(null);
    try {
      const receipt = await onReinstallBetterSteamTools?.();
      setToolsMessage({
        isError: false,
        text: receipt?.message || 'BetterSteamTools installed successfully.',
      });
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
            <p className="mt-1 text-xs text-gray-400">Make DeadSteam feel right on your desktop.</p>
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

              <SettingRow title="Profile picture" description="Choose a square image; DeadSteam crops it to fit your profile avatar.">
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
              <SettingRow title="Compact sidebar" description="Keep navigation icons-only when there is room to expand.">
                <ToggleSwitch label="Compact sidebar" checked={sidebarCollapsed} onChange={onSidebarCollapsedChange} />
              </SettingRow>
              <SettingRow title="Open on launch" description="Choose which page DeadSteam opens to." last>
                <div className="relative">
                  <select
                    value={startupPage}
                    onChange={(event) => onStartupPageChange(event.target.value)}
                    aria-label="Open on launch"
                    className="h-8 cursor-pointer appearance-none rounded-lg border border-white/10 bg-[#2b2c2d] pl-3 pr-8 text-xs font-medium text-white outline-none transition-colors hover:border-white/20 hover:bg-[#323334] focus-visible:ring-1 focus-visible:ring-white/40"
                  >
                    <option value="home">Home</option>
                    <option value="search">Search</option>
                    <option value="library">Library</option>
                  </select>
                  <ChevronDown size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                </div>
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
                    ? `DeadSteam v${autoUpdater.updateInfo.latest_version} is available for download. All your profiles, games, and settings will remain intact.`
                    : autoUpdater?.lastChecked
                      ? `Up to date (v${autoUpdater.updateInfo?.current_version || '1.0.0'}). Checked ${autoUpdater.lastChecked.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
                      : `Installed: v${autoUpdater?.updateInfo?.current_version || '1.0.0'}.`
                }
              >
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {autoUpdater?.status === 'downloading' ? (
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-cyan-400">
                        {Math.round(autoUpdater.downloadProgress.percent)}%
                      </span>
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-cyan-400 transition-all duration-150"
                          style={{ width: `${Math.max(4, autoUpdater.downloadProgress.percent)}%` }}
                        />
                      </div>
                    </div>
                  ) : autoUpdater?.status === 'ready' ? (
                    <span className="flex items-center gap-1.5 text-xs text-cyan-400">
                      <LoaderCircle size={13} className="animate-spin" />
                      Restarting…
                    </span>
                  ) : autoUpdater?.updateInfo?.update_available ? (
                    <>
                      <button
                        type="button"
                        onClick={() => autoUpdater?.setShowNotesModal?.(true)}
                        className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                      >
                        Release notes
                      </button>
                      <button
                        type="button"
                        onClick={autoUpdater?.applyUpdate}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/20 px-3 text-xs font-medium text-cyan-300 transition-colors hover:border-cyan-400/60 hover:bg-cyan-500/30 hover:text-white"
                      >
                        <Download size={13} />
                        Update now
                      </button>
                    </>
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
                description="Check for new releases in the background when DeadSteam opens."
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
                <span>You're on the latest version of DeadSteam.</span>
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
              <SettingRow title="Reduce motion" description="Shorten interface animations and transitions." last>
                <ToggleSwitch label="Reduce motion" checked={reduceMotion} onChange={onReduceMotionChange} />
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
                <div className="flex flex-col items-end gap-1.5 sm:w-auto">
                  <button
                    type="button"
                    disabled={Boolean(clearSteamCacheState)}
                    onClick={handleClearSteamCache}
                    className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                  >
                    {clearSteamCacheState === 'clearing' ? 'Clearing…' : 'Clear download cache'}
                  </button>
                  {clearSteamCacheMessage && (
                    <p role="status" className={`text-xs ${clearSteamCacheMessage.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                      {clearSteamCacheMessage.text}
                    </p>
                  )}
                </div>
              </SettingRow>
              <SettingRow title="Downloaded game images" description="Remove the local covers and headers DeadSteam saved for your library and search cards. Images download again when needed.">
                <button
                  type="button"
                  disabled={Boolean(cacheAction)}
                  onClick={() => runCacheAction('artwork', onClearArtworkCache)}
                  className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  {cacheAction === 'artwork' ? 'Clearing…' : 'Clear downloaded images'}
                </button>
              </SettingRow>
              <SettingRow title="WebView cache" description="Clear the WebView’s cached files and site data. DeadSteam’s local settings and library data are restored afterward." last>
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
            {cacheMessage && <p role="status" className="mt-2 text-xs text-gray-400">{cacheMessage}</p>}
          </section>

          {/* Steam Library Section */}
          <section aria-labelledby="steam-library-heading" className="mb-6">
            <h2 id="steam-library-heading" className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Steam library</h2>
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
              <SettingRow
                title="Steam directory"
                description="Location of your Steam installation. DeadSteam auto-detects this folder, or you can browse and set it manually."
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
                <div className="flex flex-col items-end gap-1.5 sm:w-auto">
                  <button
                    type="button"
                    disabled={Boolean(toolsActionState)}
                    onClick={handleReinstallTools}
                    className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-normal text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-50"
                  >
                    {toolsActionState === 'reinstalling' ? 'Reinstalling…' : 'Reinstall'}
                  </button>
                  {toolsMessage && (
                    <p role="status" className={`text-xs ${toolsMessage.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                      {toolsMessage.text}
                    </p>
                  )}
                </div>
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
                description={`${libraryCount} ${libraryCount === 1 ? 'game' : 'games'} shown in your DeadSteam library. This clears the local list until you add more.`}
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
          This permanently deletes this profile’s library, favorites, and profile picture. DeadSteam will switch to another profile.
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
    </div>
  );
};
