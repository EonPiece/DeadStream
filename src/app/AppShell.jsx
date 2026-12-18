import { useState, useMemo, lazy, Suspense } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ChevronDown, ChevronLeft, ChevronRight, Copy, Heart, LoaderCircle, Minus, Play, Sidebar, Square, X } from 'lucide-react';
import { typeClass } from '../components/ui/Button';
import { bindInert } from '../lib/dom';
import { gameMediaUrl, handleGameImageError } from '../lib/gameMedia';
import { SearchView } from '../views/SearchView';
import { HomeView } from '../views/HomeView';
import { SidebarNavigation } from '../components/sidebar/SidebarNavigation';
import { LibraryView } from '../views/LibraryView';
import { SidebarSettingsButton } from '../components/sidebar/SidebarSettingsButton';
import { SetSteamFolderModal } from '../components/modals/SetSteamFolderModal';
import { ApiOfflineDialog } from '../components/modals/ApiOfflineDialog';
import { PlaceholderGameDialog } from '../components/modals/PlaceholderGameDialog';
import { ProfileSwitcher } from '../components/profile/ProfileSwitcher';
import { UpdateDialog } from '../components/modals/UpdateDialog';
import { BetterSteamToolsDialog } from '../components/modals/BetterSteamToolsDialog';
import { SyncConflictDialog } from '../components/modals/SyncConflictDialog';
import { LatestNewsDialog } from '../components/modals/LatestNewsDialog';

const DownloadsView = lazy(() =>
  import('../views/DownloadsView').then((m) => ({ default: m.DownloadsView }))
);
const LobbiesView = lazy(() =>
  import('../views/LobbiesView').then((m) => ({ default: m.LobbiesView }))
);
const Gta6View = lazy(() =>
  import('../views/Gta6View').then((m) => ({ default: m.Gta6View }))
);
const SettingsView = lazy(() =>
  import('../views/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const GameBypassDialog = lazy(() =>
  import('../components/modals/GameBypassDialog').then((m) => ({ default: m.GameBypassDialog }))
);

export default function AppShell({
  activeTab,
  appRootRef,
  autoRotate,
  autoUpdater = null,
  betterSteamToolsUpdater = null,
  backendApiUrl,
  canGoBack = false,
  canGoForward = false,
  goBack,
  goForward,
  clearArtworkCache,
  clearLibrary,
  clearWebviewCache,
  closeToTray = true,
  closeWindow,
  customSteamFolder,
  executeInstall,
  favoriteGameIds,
  favoriteGames,
  profiles,
  activeProfileId,
  activeProfile,
  onSelectProfile,
  onCreateProfile,
  onDeleteActiveProfile,
  onUpdateActiveProfile,
  showInstalledGames,
  featuredGames,
  gameActionIds,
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
  installedGameIds,
  directGames = [],
  directGamesMap = new Map(),
  executableStatus = {},
  installingGameIds,
  isApiOffline,
  launchError,
  isCompactWindow,
  isMaximized,
  isSidebarCollapsed,
  libraryCatalogGames,
  libraryGameIdsForUi,
  minimizeWindow,
  mountedTabs,
  navigateToTab,
  newsItems,
  newsStatus,
  latestNewsItem = null,
  latestNewsOpen = false,
  latestNewsInitialDontShowAgain = false,
  onOpenLatestNews,
  onDismissLatestNews,
  showNewsOnStartup = true,
  setShowNewsOnStartup,
  onApplyBypass,
  onLaunchWithoutBypass,
  onCancelBypass,
  pendingSyncConflict = null,
  resolvingSyncConflict = false,
  syncConflictAction = '',
  syncConflictError = '',
  onResolveSyncConflict,
  onCancelSyncConflict,
  onGameImported,
  askToInstallBypass,
  onAskToInstallBypassChange,
  onPreferAutoBypassChange,
  pendingBypassGame,
  preferAutoBypass,
  applyingBypass,
  bypassError,
  pendingSteamFolderInstall,
  placeholderPrompt,
  confirmPlaceholderInstall,
  cancelPlaceholderInstall,
  reduceMotion,
  removeSteamGame,
  openGameFiles,
  createDesktopShortcut,
  resizeHandles,
  runningGameIds,
  setAutoRotate,
  setCloseToTray,
  setCustomSteamFolder,
  setFrostedMenus,
  setFrostedSidebar,
  setIsApiOffline,
  setIncludeManifests,
  setInstallError,
  setLaunchError,
  setIsSidebarCollapsed,
  setPendingSteamFolderInstall,
  setReduceMotion,
  setStartupPage,
  setShowInstalledGames,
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
}) {
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const installedFavoriteGames = favoriteGames || [];

  return (
    // Background colors inverted: Main is #161616, Sidebar is #2F3030
    <div ref={appRootRef} style={{ '--sidebar-width': sidebarCollapsed ? '72px' : '256px' }} className={`app-root relative flex h-screen w-full min-w-0 overflow-hidden text-gray-300 font-sans ${frostedSidebar ? 'bg-transparent has-frosted-sidebar' : 'bg-[#161616]'}`}>
      <ApiOfflineDialog open={isApiOffline} onDismiss={() => setIsApiOffline(false)} />
      {/* Main titlebar drag region */}
      <div
        data-tauri-drag-region
        onPointerDown={(event) => {
          if (event.button === 0 && window.__TAURI_INTERNALS__) {
            getCurrentWindow().startDragging().catch(() => {});
          }
        }}
        onDoubleClick={toggleMaximize}
        aria-hidden="true"
        style={{ left: sidebarCollapsed ? "72px" : "256px" }}
        className="absolute right-[144px] top-0 z-40 h-10 cursor-move select-none"
      />
      {/* Top edge drag handle for sidebar */}
      <div
        data-tauri-drag-region
        onPointerDown={(event) => {
          if (event.button === 0 && window.__TAURI_INTERNALS__) {
            getCurrentWindow().startDragging().catch(() => {});
          }
        }}
        onDoubleClick={toggleMaximize}
        aria-hidden="true"
        style={{ width: sidebarCollapsed ? "72px" : "256px" }}
        className="absolute left-0 top-0 z-40 h-3 cursor-move select-none"
      />

      {/* Sidebar - Now collapsible */}
      <aside className={`app-sidebar h-full flex flex-col flex-shrink-0 pt-4 border-r transition-[width,background-color,border-color] duration-200 ease-out relative z-20 ${frostedSidebar ? 'app-sidebar-glass' : 'bg-[#2F3030] border-white/5'} ${sidebarCollapsed ? 'w-[72px]' : 'w-64'}`}>

        {/* Top Controls Row: Navigation Arrows & Collapse Icon */}
        <div className={`flex items-center mb-4 overflow-hidden whitespace-nowrap transition-[padding] duration-200 ${sidebarCollapsed ? 'justify-center px-0' : 'justify-between pl-3 pr-6'}`}>
          {!sidebarCollapsed && (
            <div className="flex items-center gap-1 -ml-1 animate-in fade-in duration-150">
              <button
                type="button"
                onClick={goBack}
                disabled={!canGoBack}
                aria-label="Go back"
                title={canGoBack ? 'Back' : undefined}
                className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-25"
              >
                <ChevronLeft size={20} strokeWidth={2.5} />
              </button>
              <button
                type="button"
                onClick={goForward}
                disabled={!canGoForward}
                aria-label="Go forward"
                title={canGoForward ? 'Forward' : undefined}
                className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-25"
              >
                <ChevronRight size={20} strokeWidth={2.5} />
              </button>
            </div>
          )}

          <button
            onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
            disabled={isCompactWindow}
            title={isCompactWindow ? 'Widen the window to expand the sidebar' : undefined}
            className="text-gray-400 hover:text-white transition-colors flex-shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sidebar size={18} strokeWidth={2.5} />
          </button>
        </div>

        {/* DeadStream Logo & Profile Switcher */}
        <div className={`relative z-[80] flex items-center mb-4 h-12 whitespace-nowrap transition-[padding] duration-200 ${sidebarCollapsed ? 'justify-center px-0' : 'justify-between pl-3 pr-5'}`}>

          {/* Left Aligned: Logo & Title */}
          <div className="flex items-center gap-0.5">
            <img
              src="/deadstream-logo.png"
              alt="DeadStream emblem"
              className="w-7 h-7 -translate-y-[1px] object-contain flex-shrink-0"
            />
            {!sidebarCollapsed && (
              <span className={`${typeClass("subtitle")} leading-none text-white tracking-tight -ml-1 animate-in fade-in duration-150`}>
                DeadStream
              </span>
            )}
          </div>

          {/* Right Aligned: Profile Switcher */}
          {!sidebarCollapsed && (
            <ProfileSwitcher
              profiles={profiles}
              activeProfileId={activeProfileId}
              onSelectProfile={onSelectProfile}
              onCreateProfile={onCreateProfile}
              onOpenChange={setProfileMenuOpen}
            />
          )}
        </div>

        {sidebarCollapsed && (
          <div className="relative z-[80] mb-3 flex justify-center">
            <ProfileSwitcher
              profiles={profiles}
              activeProfileId={activeProfileId}
              onSelectProfile={onSelectProfile}
              onCreateProfile={onCreateProfile}
              onOpenChange={setProfileMenuOpen}
            />
          </div>
        )}

        {/* Navigation hover updates stay inside this small component instead of rerendering the whole app. */}
        <SidebarNavigation activeTab={activeTab} setActiveTab={navigateToTab} sidebarCollapsed={sidebarCollapsed} suppressActiveHighlight={profileMenuOpen} />

        {/* Content Below Nav */}
        <div className="flex-1 px-3 overflow-hidden">
          {/* Separator */}
          <div className="py-2.5 -mx-3">
            <div className="h-px bg-white/5 w-full"></div>
          </div>

          {/* Favorites */}
          <div className="flex flex-col mt-1 overflow-hidden whitespace-nowrap">
            {!sidebarCollapsed && (
              <span className={`px-2 ${typeClass("caption", "compact")} font-medium text-gray-400 mb-2 animate-in fade-in duration-150`}>
                Favorites
              </span>
            )}
            {installedFavoriteGames.length ? (
              <div className="flex max-h-[38vh] flex-col gap-1 overflow-y-auto overscroll-contain">
                {installedFavoriteGames.map((game) => {
                  const isRunning = runningGameIds.has(game.appId) || runningGameIds.has(Number(game.appId)) || runningGameIds.has(String(game.appId));
                  const isGameActionPending = gameActionIds.has(game.appId);
                  const isInstalled = installedGameIds.has(game.appId);
                  return (
                    <div key={game.appId} title={game.title} className={`w-full flex min-w-0 items-center rounded-lg transition-colors group hover:bg-white/10 ${sidebarCollapsed ? 'justify-center p-2' : 'gap-3 px-2 py-2 text-left'}`}>
                      <img
                        src={gameMediaUrl(game, 'steam-poster', backendApiUrl)}
                        onError={(event) => handleGameImageError(event, game, 'steam-poster', backendApiUrl)}
                        alt={game.title}
                        className={`rounded-md object-cover shadow-sm transition-[width,height,filter] duration-150 flex-shrink-0 group-hover:brightness-110 ${sidebarCollapsed ? 'w-10 h-10' : 'w-12 h-16'}`}
                      />
                      {!sidebarCollapsed && (
                        <>
                          <div className="flex min-w-0 flex-1 flex-col overflow-hidden animate-in fade-in duration-150">
                            <span className={`${typeClass("caption")} truncate text-gray-300 transition-colors group-hover:text-white`}>{game.title}</span>
                            <span className={`${typeClass("micro")} mt-0.5 truncate ${isRunning ? 'font-semibold text-[#98E650]' : 'text-gray-400'}`}>
                              {isRunning ? 'Running' : game.playtime || 'No playtime recorded'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleRunning(game.appId)}
                            disabled={isGameActionPending || (!isInstalled && !isRunning)}
                            title={isInstalled || isRunning ? `${isRunning ? 'Stop' : 'Launch'} ${game.title}` : `${game.title} is not installed`}
                            className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${isRunning ? 'bg-red-500/90 text-white hover:bg-red-500' : 'text-gray-400 hover:bg-white/20 group-hover:text-white'}`}
                            aria-label={`${isRunning ? 'Stop' : 'Launch'} ${game.title}`}
                          >
                            {isGameActionPending ? <LoaderCircle size={15} className="animate-spin" /> : isRunning ? <X size={15} /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className={`flex items-center text-gray-500 ${sidebarCollapsed ? 'justify-center p-3' : 'gap-3 px-3 py-2'}`}>
                <Heart size={sidebarCollapsed ? 18 : 16} />
                {!sidebarCollapsed && <span className="text-xs">Favorite a game to pin it here.</span>}
              </div>
            )}
          </div>

        </div>

        {/* Fixed Bottom Settings */}
        <div className="w-full flex flex-col mt-auto pb-2 overflow-hidden whitespace-nowrap">
          <div className="h-px bg-white/5 w-full mb-2"></div>
          <SidebarSettingsButton active={activeTab === 'settings'} collapsed={sidebarCollapsed} onClick={() => navigateToTab('settings')} />
        </div>

      </aside>

      {/* Main Content Area */}
      <main className="relative z-10 flex-1 h-full min-w-0 overflow-hidden bg-[#161616]">

        {launchError && activeTab !== 'library' && (
          <div role="alert" className="absolute right-4 top-12 z-50 flex max-w-[min(28rem,calc(100%-2rem))] items-start justify-between gap-3 rounded-md border border-red-300/20 bg-[#321f20]/95 px-4 py-3 text-sm text-red-100 shadow-xl backdrop-blur-lg">
            <span className="min-w-0 break-words">{launchError}</span>
            <button type="button" onClick={() => setLaunchError('')} aria-label="Dismiss game launch error" className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-red-200/70 transition-colors hover:text-white"><X size={15} /></button>
          </div>
        )}

        <div className="window-stage absolute inset-0 z-0">
          {mountedTabs.has('home') && (
            <div className={activeTab === 'home' ? 'absolute inset-0 z-10' : 'hidden'} aria-hidden={activeTab !== 'home'} ref={bindInert(activeTab !== 'home')}>
              <HomeView
                featuredGames={featuredGames}
                recentGames={steamRecentGames}
                steamScanStatus={steamScanStatus}
                newsItems={newsItems}
                newsStatus={newsStatus}
                runningGameIds={runningGameIds}
                installedGameIds={installedGameIds}
                directGamesMap={directGamesMap}
                executableStatus={executableStatus}
                gameActionIds={gameActionIds}
                onToggleRunning={toggleRunning}
                onBrowseGameFiles={openGameFiles}
                libraryGameIds={libraryGameIdsForUi}
                onToggleLibrary={toggleLibrary}
                backendApiUrl={backendApiUrl}
                autoRotate={autoRotate && activeTab === 'home'}
                isActive={activeTab === 'home'}
              />
            </div>
          )}
          {mountedTabs.has('search') && (
            <div className={activeTab === 'search' ? 'absolute inset-0 z-10' : 'hidden'} aria-hidden={activeTab !== 'search'} ref={bindInert(activeTab !== 'search')}>
              <SearchView
                featuredGames={featuredGames}
                libraryGameIds={libraryGameIdsForUi}
                onToggleLibrary={toggleLibrary}
                backendApiUrl={backendApiUrl}
                isActive={activeTab === 'search'}
              />
            </div>
          )}
          {mountedTabs.has('library') && (
            <div className={activeTab === 'library' ? 'absolute inset-0 z-10' : 'hidden'} aria-hidden={activeTab !== 'library'} ref={bindInert(activeTab !== 'library')}>
              <LibraryView
                featuredGames={libraryCatalogGames}
                libraryGameIds={libraryGameIdsForUi}
                favoriteGameIds={favoriteGameIds}
                installedGameIds={installedGameIds}
                directGamesMap={directGamesMap}
                executableStatus={executableStatus}
                runningGameIds={runningGameIds}
                installingGameIds={installingGameIds}
                gameActionIds={gameActionIds}
                launchError={launchError}
                onDismissLaunchError={() => setLaunchError('')}
                installError={installError}
                onDismissInstallError={() => setInstallError('')}
                onInstallGame={installGame}
                onToggleRunning={toggleRunning}
                onToggleLibrary={toggleLibrary}
                onRemoveGame={removeSteamGame}
                onBrowseGameFiles={openGameFiles}
                onCreateDesktopShortcut={createDesktopShortcut}
                onToggleFavorite={toggleFavorite}
                steamScanStatus={steamScanStatus}
                backendApiUrl={backendApiUrl}
                onNavigateToDownloads={() => navigateToTab('downloads')}
                customSteamFolder={customSteamFolder}
                onRefreshSteamLibrary={() => setSteamScanRequest?.((current) => current + 1)}
                onGameImported={onGameImported}
              />
            </div>
          )}
          {mountedTabs.has('downloads') && (
            <div className={activeTab === 'downloads' ? 'absolute inset-0 z-10' : 'hidden'} aria-hidden={activeTab !== 'downloads'} ref={bindInert(activeTab !== 'downloads')}>
              <Suspense fallback={null}>
                <DownloadsView
                  isActive={activeTab === 'downloads'}
                />
              </Suspense>
            </div>
          )}
          {mountedTabs.has('lobbies') && (
            <div className={activeTab === 'lobbies' ? 'absolute inset-0 z-10' : 'hidden'} aria-hidden={activeTab !== 'lobbies'} ref={bindInert(activeTab !== 'lobbies')}>
              <Suspense fallback={null}>
                <LobbiesView
                  isActive={activeTab === 'lobbies'}
                  installedGameIds={installedGameIds}
                  libraryCatalogGames={libraryCatalogGames}
                  directGamesMap={directGamesMap}
                  customSteamFolder={customSteamFolder}
                  steamSnapshot={steamSnapshot}
                  steamScanStatus={steamScanStatus}
                  runningGameIds={runningGameIds}
                  gameActionIds={gameActionIds}
                  onToggleRunning={toggleRunning}
                  backendApiUrl={backendApiUrl}
                />
              </Suspense>
            </div>
          )}
          {mountedTabs.has('gta6') && (
            <div className={activeTab === 'gta6' ? 'absolute inset-0 z-10' : 'hidden'} aria-hidden={activeTab !== 'gta6'} ref={bindInert(activeTab !== 'gta6')}>
              <Suspense fallback={null}>
                <Gta6View
                  isActive={activeTab === 'gta6'}
                />
              </Suspense>
            </div>
          )}
          {mountedTabs.has('settings') && (
            <div className={activeTab === 'settings' ? 'absolute inset-0 z-10' : 'hidden'} aria-hidden={activeTab !== 'settings'} ref={bindInert(activeTab !== 'settings')}>
              <Suspense fallback={null}>
                <SettingsView
                  frostedSidebar={frostedSidebar}
                  onFrostedSidebarChange={setFrostedSidebar}
                  frostedMenus={frostedMenus}
                  onFrostedMenusChange={setFrostedMenus}
                  sidebarCollapsed={isSidebarCollapsed}
                  onSidebarCollapsedChange={setIsSidebarCollapsed}
                  autoRotate={autoRotate}
                  onAutoRotateChange={setAutoRotate}
                  reduceMotion={reduceMotion}
                  onReduceMotionChange={setReduceMotion}
                  showNewsOnStartup={showNewsOnStartup}
                  onShowNewsOnStartupChange={setShowNewsOnStartup}
                  hasLatestNews={Boolean(latestNewsItem)}
                  onViewLatestNews={onOpenLatestNews}
                  startupPage={startupPage}
                  onStartupPageChange={setStartupPage}
                  closeToTray={closeToTray}
                  onCloseToTrayChange={setCloseToTray}
                  includeManifests={includeManifests}
                  onIncludeManifestsChange={setIncludeManifests}
                  steamDirectory={customSteamFolder || steamSnapshot?.steamRoot || ''}
                  onSteamDirectoryChange={handleSteamDirectoryChange}
                  onBrowseSteamDirectory={handleBrowseSteamDirectory}
                  onAutoDetectSteamDirectory={handleAutoDetectSteamDirectory}
                  onReinstallBetterSteamTools={handleReinstallBetterSteamTools}
                  onClearSteamDownloadCache={handleClearSteamDownloadCache}
                  steamDirectoryStatus={steamDirectoryStatus}
                  steamScanStatus={steamScanStatus}
                  steamGameCount={steamLibraryGames.length}
                  steamScanError={steamScanError}
                  askToInstallBypass={askToInstallBypass}
                  onAskToInstallBypassChange={onAskToInstallBypassChange}
                  showInstalledGames={showInstalledGames}
                  onShowInstalledGamesChange={setShowInstalledGames}
                  activeProfile={activeProfile}
                  profileCount={profiles.length}
                  onDeleteActiveProfile={onDeleteActiveProfile}
                  onUpdateActiveProfile={onUpdateActiveProfile}
                  onRefreshSteamLibrary={() => setSteamScanRequest((current) => current + 1)}
                  libraryCount={libraryGameIdsForUi.size}
                  onClearLibrary={clearLibrary}
                  onClearArtworkCache={clearArtworkCache}
                  onClearWebviewCache={clearWebviewCache}
                  autoUpdater={autoUpdater}
                  betterSteamToolsUpdater={betterSteamToolsUpdater}
                  discordRpcSettings={discordRpcSettings}
                  discordRpcStatus={discordRpcStatus}
                  onUpdateDiscordRpcSettings={updateDiscordRpcSettings}
                  onResetDiscordRpcSettings={resetDiscordRpcSettings}
                  onReconnectDiscordRpc={reconnectDiscordRpc}
                />
              </Suspense>
            </div>
          )}
        </div>

        {pendingSteamFolderInstall && (
          <SetSteamFolderModal
            defaultPath={customSteamFolder || steamSnapshot?.steamRoot || 'C:\\Program Files (x86)\\Steam'}
            onClose={() => setPendingSteamFolderInstall(null)}
            onSave={async (folderPath) => {
              setCustomSteamFolder(folderPath);
              const gameToInstall = pendingSteamFolderInstall;
              await executeInstall(gameToInstall, folderPath);
              setPendingSteamFolderInstall(null);
            }}
          />
        )}

        {pendingBypassGame && (
          <Suspense fallback={null}>
            <GameBypassDialog
              open={Boolean(pendingBypassGame)}
              game={pendingBypassGame.game}
              bypassType={pendingBypassGame?.bypassType || 'community'}
              onCancel={onCancelBypass}
              onApply={onApplyBypass}
              onLaunchWithoutBypass={onLaunchWithoutBypass}
              applying={applyingBypass}
              error={bypassError}
            />
          </Suspense>
        )}

        {placeholderPrompt && (
          <PlaceholderGameDialog
            open={Boolean(placeholderPrompt)}
            game={placeholderPrompt.game}
            reason={placeholderPrompt.reason}
            onCancel={cancelPlaceholderInstall}
            onConfirm={confirmPlaceholderInstall}
          />
        )}

        <UpdateDialog
          open={Boolean(autoUpdater?.showUpdateDialog)}
          updateInfo={autoUpdater?.updateInfo}
          status={autoUpdater?.status}
          downloadProgress={autoUpdater?.downloadProgress}
          errorMessage={autoUpdater?.errorMessage}
          onApplyUpdate={autoUpdater?.applyUpdate}
          onDismiss={() => autoUpdater?.setShowUpdateDialog(false)}
        />

        <BetterSteamToolsDialog
          open={Boolean(betterSteamToolsUpdater?.dialogOpen)}
          mode={betterSteamToolsUpdater?.dialogMode || 'update'}
          bstStatus={betterSteamToolsUpdater?.bstStatus}
          applying={Boolean(betterSteamToolsUpdater?.applying)}
          errorMessage={betterSteamToolsUpdater?.applyError}
          autoUpdateEnabled={Boolean(betterSteamToolsUpdater?.autoUpdateEnabled)}
          onConfirm={betterSteamToolsUpdater?.applyBstUpdate}
          onDismiss={betterSteamToolsUpdater?.dismissDialog}
        />

        <SyncConflictDialog
          conflict={pendingSyncConflict}
          context="launch"
          resolving={resolvingSyncConflict}
          resolvingAction={syncConflictAction}
          error={syncConflictError}
          onResolve={onResolveSyncConflict}
          onCancel={onCancelSyncConflict}
        />

        <LatestNewsDialog
          open={latestNewsOpen}
          item={latestNewsItem}
          backendApiUrl={backendApiUrl}
          initialDontShowAgain={latestNewsInitialDontShowAgain}
          onClose={onDismissLatestNews}
        />

        {/* In-app Window Controls */}
        <div className={`absolute top-0 right-0 z-50 flex items-center overflow-hidden rounded-bl-2xl transition-[background-color,backdrop-filter] duration-200 ${frostedSidebar ? 'bg-[#222324]/85 backdrop-blur-md' : 'bg-[#2F3030]'}`}>
          <button type="button" onClick={minimizeWindow} className="w-12 h-10 flex items-center justify-center text-gray-300 hover:text-white hover:bg-white/10 transition-colors" aria-label="Minimize">
            <Minus size={16} strokeWidth={2} />
          </button>
          <button type="button" onClick={toggleMaximize} className="w-12 h-10 flex items-center justify-center text-gray-300 hover:text-white hover:bg-white/10 transition-colors" aria-label={isMaximized ? "Restore" : "Maximize"}>
            <span className="relative h-4 w-4" aria-hidden="true">
              <Square size={14} strokeWidth={1.8} className={`absolute inset-0 transition-all duration-150 ${isMaximized ? 'scale-75 opacity-0' : 'scale-100 opacity-100'}`} />
              <Copy size={14} strokeWidth={1.8} className={`absolute inset-0 transition-all duration-150 ${isMaximized ? 'scale-100 opacity-100' : 'scale-75 opacity-0'}`} />
            </span>
          </button>
          <button type="button" onClick={closeWindow} className="w-12 h-10 flex items-center justify-center text-gray-300 hover:text-white hover:bg-red-500 transition-colors" aria-label="Close">
            <X size={16} strokeWidth={2} />
          </button>
        </div>

      </main>

      {!isMaximized && resizeHandles.map(({ direction, edge }) => (
        <div
          key={direction}
          aria-hidden="true"
          className={`window-resize-handle window-resize-${edge}`}
          onPointerDown={(event) => startWindowResize(event, direction)}
        />
      ))}

    </div>
  );
}
