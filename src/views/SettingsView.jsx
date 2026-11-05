import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Trash2 } from 'lucide-react';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { DialogShell } from '../components/modals/DialogShell';
import { typeClass } from '../components/ui/Button';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { imageFileToAvatarDataUrl } from '../lib/avatar';

 const SettingRow = ({ title, description, children, last = false }) => (
  <div className={`flex min-w-0 flex-col gap-4 py-5 lg:flex-row lg:items-center lg:justify-between ${last ? '' : 'border-b border-white/[0.07]'}`}>
    <div className="min-w-0">
      <h3 className="text-sm font-semibold text-gray-100">{title}</h3>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-gray-400">{description}</p>
    </div>
    <div className="flex w-full min-w-0 items-center justify-start lg:w-auto lg:flex-shrink-0 lg:justify-end">{children}</div>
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
  backendApiUrl,
  onBackendApiUrlChange,
  includeManifests = true,
  onIncludeManifestsChange,
  steamDirectory = '',
  onSteamDirectoryChange,
  onBrowseSteamDirectory,
  onAutoDetectSteamDirectory,
  onReinstallBetterSteamTools,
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
}) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cacheAction, setCacheAction] = useState('');
  const [cacheMessage, setCacheMessage] = useState('');
  const [toolsActionState, setToolsActionState] = useState('');
  const [toolsMessage, setToolsMessage] = useState(null);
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
        <div className="mx-auto max-w-3xl">
          <header className="mb-8 border-b border-white/10 pb-6">
            <h1 className={`${typeClass('display')} text-white`}>Settings</h1>
            <p className="mt-2 text-sm text-gray-400">Make DeadSteam feel right on your desktop.</p>
          </header>

          <section aria-labelledby="profile-settings-heading" className="mb-8">
            <h2 id="profile-settings-heading" className="text-base font-semibold text-white">Profile</h2>
            <SettingRow title="Profile name" description="Choose a name shown in the sidebar profile menu.">
              <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
                <input
                  type="text"
                  maxLength={32}
                  value={profileNameDraft}
                  onChange={(event) => setProfileNameDraft(event.target.value)}
                  aria-label="Profile name"
                  className="h-9 w-full min-w-0 rounded-md border border-white/10 bg-[#242526] px-3 text-sm text-gray-200 outline-none transition-colors hover:border-white/20 focus-visible:ring-2 focus-visible:ring-white/60 sm:w-52"
                />
                <button
                  type="button"
                  disabled={!profileNameDraft.trim() || profileNameDraft.trim() === activeProfile?.name}
                  onClick={() => onUpdateActiveProfile?.({ name: profileNameDraft })}
                  className="h-9 flex-shrink-0 rounded-md bg-white px-3 text-xs font-semibold text-[#202020] transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                >Save</button>
              </div>
            </SettingRow>
            <SettingRow title="Profile picture" description="Choose a square image; DeadSteam crops it to fit your profile avatar." last>
              <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto sm:justify-end">
                <span className="grid h-10 w-10 flex-shrink-0 place-items-center overflow-hidden rounded-full bg-[#3b3d3e]">
                  {activeProfile?.avatar ? (
                    <img src={activeProfile.avatar} alt="Current profile picture" className="h-full w-full object-cover" />
                  ) : (
                    <svg viewBox="0 0 24 24" className="h-[68%] w-[68%]" fill="none" aria-hidden="true">
                      <circle cx="12" cy="8" r="4" fill="#aeb2b5" />
                      <path d="M4.5 20c.35-3.55 3.4-6 7.5-6s7.15 2.45 7.5 6H4.5Z" fill="#aeb2b5" />
                    </svg>
                  )}
                </span>
                <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:bg-white/10 hover:text-white focus-within:ring-2 focus-within:ring-white/50">
                  Change picture
                  <input type="file" accept="image/*" onChange={handleProfileImagePick} className="sr-only" aria-label="Change profile picture" />
                </label>
                {activeProfile?.avatar && <button type="button" onClick={() => onUpdateActiveProfile?.({ avatar: null })} className="h-8 rounded-md px-2 text-xs text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white">Remove</button>}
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
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-red-300/10 bg-red-500/15 px-3 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/25 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 size={14} />
                Delete profile
              </button>
            </SettingRow>
            {profileImageError && <p role="alert" className="-mt-2 pb-3 text-xs text-red-300">{profileImageError}</p>}
          </section>

          <section aria-labelledby="appearance-heading" className="mb-8">
            <h2 id="appearance-heading" className="text-base font-semibold text-white">Appearance</h2>
            <div className="mt-1">
              <SettingRow title="Frosted sidebar" description="Let the page show through a softly blurred glass sidebar.">
                <ToggleSwitch label="Frosted sidebar" checked={frostedSidebar} onChange={onFrostedSidebarChange} />
              </SettingRow>
              <SettingRow title="Compact sidebar" description="Keep the navigation icons-only when there is room to expand it.">
                <ToggleSwitch label="Compact sidebar" checked={sidebarCollapsed} onChange={onSidebarCollapsedChange} />
              </SettingRow>
              <SettingRow title="Open on launch" description="Choose which page DeadSteam opens to." last>
                <select
                  value={startupPage}
                  onChange={(event) => onStartupPageChange(event.target.value)}
                  aria-label="Open on launch"
                  className="h-9 min-w-36 rounded-md border border-white/10 bg-[#242526] px-3 text-sm text-gray-200 outline-none transition-colors hover:border-white/20 focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <option value="home">Home</option>
                  <option value="search">Search</option>
                  <option value="library">Library</option>
                </select>
              </SettingRow>
            </div>
          </section>

          <section aria-labelledby="home-heading" className="mb-8">
            <h2 id="home-heading" className="text-base font-semibold text-white">Home</h2>
            <div className="mt-1">
              <SettingRow title="Rotate featured games" description="Cycle through the home page banners automatically.">
                <ToggleSwitch label="Rotate featured games" checked={autoRotate} onChange={onAutoRotateChange} />
              </SettingRow>
              <SettingRow title="Reduce motion" description="Shorten interface animations and transitions." last>
                <ToggleSwitch label="Reduce motion" checked={reduceMotion} onChange={onReduceMotionChange} />
              </SettingRow>
            </div>
          </section>

          <section aria-labelledby="connection-heading" className="mb-8">
            <h2 id="connection-heading" className="text-base font-semibold text-white">Game search</h2>
            <SettingRow title="Backend API address" description="Search uses the backend service for games outside the built-in catalog. The service must be running and allow this app’s origin.">
              <input
                type="url"
                value={backendApiUrl}
                onChange={(event) => onBackendApiUrlChange(event.target.value)}
                aria-label="Backend API address"
                placeholder="http://127.0.0.1:3000"
                spellCheck="false"
                className="h-9 w-full min-w-0 rounded-md border border-white/10 bg-[#242526] px-3 text-sm text-gray-200 outline-none transition-colors hover:border-white/20 focus-visible:ring-2 focus-visible:ring-white/60 sm:w-72"
              />
            </SettingRow>
          </section>

          <section aria-labelledby="cache-heading" className="mb-8">
            <h2 id="cache-heading" className="text-base font-semibold text-white">Cache &amp; storage</h2>
            <SettingRow title="Downloaded game images" description="Remove the local covers and headers DeadSteam saved for your library and search cards. Images download again when needed.">
              <button
                type="button"
                disabled={Boolean(cacheAction)}
                onClick={() => runCacheAction('artwork', onClearArtworkCache)}
                className="rounded-md border border-white/10 px-3 py-2 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-wait disabled:opacity-50"
              >{cacheAction === 'artwork' ? 'Clearing…' : 'Clear downloaded images'}</button>
            </SettingRow>
            <SettingRow title="WebView cache" description="Clear the WebView’s cached files and site data. DeadSteam’s local settings and library data are restored afterward." last>
              <button
                type="button"
                disabled={Boolean(cacheAction)}
                onClick={() => runCacheAction('webview', onClearWebviewCache)}
                className="rounded-md border border-white/10 px-3 py-2 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-wait disabled:opacity-50"
              >{cacheAction === 'webview' ? 'Clearing…' : 'Clear WebView cache'}</button>
            </SettingRow>
            {cacheMessage && <p role="status" className="mt-2 text-xs text-gray-400">{cacheMessage}</p>}
          </section>

          <section aria-labelledby="steam-library-heading" className="mb-8">
            <h2 id="steam-library-heading" className="text-base font-semibold text-white">Steam library</h2>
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
                    className="h-9 min-w-0 flex-1 basis-48 rounded-md border border-white/10 bg-[#242526] px-3 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus-visible:ring-2 focus-visible:ring-white/60 sm:w-72"
                  />
                  <button
                    type="button"
                    onClick={onBrowseSteamDirectory}
                    title="Browse for folder"
                    className="inline-flex h-9 flex-shrink-0 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.12] hover:text-white"
                  >
                    <FolderOpen size={14} />
                    <span>Browse</span>
                  </button>
                  <button
                    type="button"
                    onClick={onAutoDetectSteamDirectory}
                    title="Auto-detect Steam folder"
                    className="inline-flex h-9 flex-shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.12] hover:text-white"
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
              description="Installs or reinstalls BetterSteamTools integration into your Steam directory. Closes Steam, cleans old files, and deploys the latest tools and plugin configuration."
            >
              <div className="flex flex-col items-end gap-1.5 sm:w-auto">
                <button
                  type="button"
                  disabled={Boolean(toolsActionState)}
                  onClick={handleReinstallTools}
                  className="rounded-md border border-white/10 px-3 py-2 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-wait disabled:opacity-50"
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
                  className="rounded-md border border-white/10 px-3 py-2 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  Refresh
                </button>
              </div>
            </SettingRow>
            {steamScanError && <p role="status" className="-mt-2 text-xs text-gray-500">{steamScanError}</p>}
          </section>

          <section aria-labelledby="library-settings-heading">
            <h2 id="library-settings-heading" className="text-base font-semibold text-white">Library</h2>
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
                  <button type="button" onClick={() => setConfirmClear(false)} className="rounded-md px-3 py-2 text-xs font-medium text-gray-300 transition-colors hover:bg-white/10 hover:text-white">Keep games</button>
                  <button type="button" onClick={() => { onClearLibrary(); setConfirmClear(false); }} className="rounded-md bg-[#743d3d] px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#8b4545]">Clear collection</button>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmClear(true)} disabled={!libraryCount} className="rounded-md border border-white/10 px-3 py-2 text-xs font-medium text-gray-300 transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-40">Clear collection</button>
              )}
            </SettingRow>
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
        <h2 id="delete-profile-title" className="text-xl font-semibold leading-snug tracking-tight text-white">
          Delete “{activeProfile?.name || 'this profile'}”?
        </h2>
        <p id="delete-profile-description" className="mt-3 text-sm leading-relaxed text-gray-300">
          This permanently deletes this profile’s library, favorites, and profile picture. DeadSteam will switch to another profile.
        </p>
        <div className="mt-7 flex justify-end gap-3">
          <button
            type="button"
            autoFocus
            onClick={() => setConfirmDeleteProfile(false)}
            className="h-8 rounded-md px-3 text-[13px] font-semibold text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >Cancel</button>
          <button
            type="button"
            onClick={() => {
              onDeleteActiveProfile?.();
              setConfirmDeleteProfile(false);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-red-300/10 bg-red-500/15 px-3.5 text-[13px] font-semibold text-red-400 transition-colors hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/70"
          >
            <Trash2 size={15} strokeWidth={2.2} />
            Delete
          </button>
        </div>
      </DialogShell>
    </div>
  );
};
