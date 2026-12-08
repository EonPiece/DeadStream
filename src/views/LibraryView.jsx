import { useRef, useState, useEffect, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Play, Download, Search, Library, X, MoreHorizontal, Heart, LoaderCircle, Check, FolderOpen } from 'lucide-react';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { useSteamArtwork, SteamArtworkImage } from '../lib/gameMedia';
import { INSTALLED_NO_EXE_TOOLTIP } from '../lib/directGames';
import { bindInert } from '../lib/dom';
import { typeClass } from '../components/ui/Button';
import { FloatingTooltip } from '../components/ui/FloatingTooltip';
import { LibrarySearchBar, LibraryMenuGroup } from '../components/library/LibraryMenu';
import { ConfirmRemoveGameDialog } from '../components/modals/ConfirmRemoveGameDialog';
import { ConfirmUninstallGameDialog } from '../components/modals/ConfirmUninstallGameDialog';
import { InstallMethodDialog } from '../components/modals/InstallMethodDialog';
import { ImportGameModal } from '../components/modals/ImportGameModal';

export const LibraryView = ({
  featuredGames,
  libraryGameIds,
  favoriteGameIds,
  installedGameIds,
  directGamesMap = new Map(),
  executableStatus = {},
  runningGameIds,
  onInstallGame,
  onToggleRunning,
  onToggleLibrary,
  onRemoveGame,
  onBrowseGameFiles,
  onCreateDesktopShortcut,
  onToggleFavorite,
  steamScanStatus = 'loading',
  backendApiUrl,
  sidebarInset = false,
  installingGameIds = new Set(),
  gameActionIds = new Set(),
  installError = '',
  onDismissInstallError,
  launchError = '',
  onDismissLaunchError,
  onNavigateToDownloads,
  customSteamFolder = null,
  onRefreshSteamLibrary,
  onGameImported,
}) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const [openMenuGameId, setOpenMenuGameId] = useState(null);
  const [removingAppIds, setRemovingAppIds] = useState(() => new Set());
  const [pendingRemoveGame, setPendingRemoveGame] = useState(null);
  const [pendingUninstallGame, setPendingUninstallGame] = useState(null);
  const [pendingInstallGame, setPendingInstallGame] = useState(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [librarySearchQuery, setLibrarySearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(0);
  const libraryIds = libraryGameIds instanceof Set ? libraryGameIds : new Set(libraryGameIds || []);
  const installedIds = installedGameIds instanceof Set ? installedGameIds : new Set(installedGameIds || []);
  const runningIds = runningGameIds instanceof Set ? runningGameIds : new Set(runningGameIds || []);

  const allLibraryGames = useMemo(
    () => (featuredGames || []).filter((game) => (
      libraryIds.has(game.appId) ||
      libraryIds.has(Number(game.appId)) ||
      libraryIds.has(String(game.appId))
    )),
    [featuredGames, libraryIds]
  );
  const normalizedLibrarySearch = (librarySearchQuery || '').trim().toLocaleLowerCase();
  const libraryGames = useMemo(() => {
    return allLibraryGames
      .filter((game) => {
        if (!normalizedLibrarySearch) return true;
        const titleMatch = (game.title || '').toLocaleLowerCase().includes(normalizedLibrarySearch);
        const nameMatch = (game.name || '').toLocaleLowerCase().includes(normalizedLibrarySearch);
        const idMatch = String(game.appId || '').includes(normalizedLibrarySearch);
        return titleMatch || nameMatch || idMatch;
      })
      .sort((gameA, gameB) => {
        const gameAInstalled = installedIds.has(gameA.appId) || runningIds.has(gameA.appId) || runningIds.has(Number(gameA.appId)) || runningIds.has(String(gameA.appId));
        const gameBInstalled = installedIds.has(gameB.appId) || runningIds.has(gameB.appId) || runningIds.has(Number(gameB.appId)) || runningIds.has(String(gameB.appId));
        return Number(gameBInstalled) - Number(gameAInstalled);
      });
  }, [allLibraryGames, normalizedLibrarySearch, installedIds, runningIds]);
  const gamesPerPage = 12;
  const pageCount = Math.ceil(libraryGames.length / gamesPerPage);
  const pageGames = libraryGames.slice(currentPage * gamesPerPage, (currentPage + 1) * gamesPerPage);
  const steamArtwork = useSteamArtwork(pageGames);

  const dismissRemoveDialog = () => setPendingRemoveGame(null);

  const confirmRemoveGame = () => {
    if (!pendingRemoveGame) return;
    const game = pendingRemoveGame;
    setPendingRemoveGame(null);
    void removeGame(game);
  };

  const confirmUninstallGame = () => {
    if (!pendingUninstallGame) return;
    const game = pendingUninstallGame;
    setPendingUninstallGame(null);
    void uninstallGame(game);
  };

  useEffect(() => setCurrentPage(0), [normalizedLibrarySearch]);
  useEffect(() => setCurrentPage((page) => Math.min(page, Math.max(0, pageCount - 1))), [pageCount]);

  const removeGame = async (game) => {
    if (removingAppIds.has(game.appId)) return;
    setRemovingAppIds((current) => new Set(current).add(game.appId));
    setRemoveError('');
    try {
      if (runningGameIds.has(game.appId) && (await onToggleRunning(game.appId)) === false) return;
      await onToggleLibrary(game.appId);
    } catch (error) {
      setRemoveError(String(error?.message || error || 'Steam could not remove this game.'));
    } finally {
      setRemovingAppIds((current) => {
        const next = new Set(current);
        next.delete(game.appId);
        return next;
      });
    }
  };

  const uninstallGame = async (game) => {
    if (removingAppIds.has(game.appId)) return;
    setRemovingAppIds((current) => new Set(current).add(game.appId));
    setRemoveError('');
    try {
      if (runningGameIds.has(game.appId) && (await onToggleRunning(game.appId)) === false) return;
      await onRemoveGame(game.appId, { preserveArtwork: true, keepLua: true });
    } catch (error) {
      setRemoveError(String(error?.message || error || 'The game could not be uninstalled.'));
    } finally {
      setRemovingAppIds((current) => {
        const next = new Set(current);
        next.delete(game.appId);
        return next;
      });
    }
  };

  const handleLocalGameAction = async (action, game) => {
    setOpenMenuGameId(null);
    if (action.id === 'uninstall') {
      setPendingUninstallGame(game);
      return;
    }
    setRemoveError('');
    try {
      if (action.id === 'browse') await onBrowseGameFiles(game.appId);
      if (action.id === 'shortcut') await onCreateDesktopShortcut(game.appId, game.title);
    } catch (error) {
      setRemoveError(String(error?.message || error || 'The action could not be completed.'));
    }
  };

  const openGameManagementWindow = async (game, section = 'general') => {
    const label = `manage-${game.appId}`;
    try {
      const existingWindow = await WebviewWindow.getByLabel(label);
      if (existingWindow) {
        await existingWindow.setFocus();
        return;
      }
      const manageWindow = new WebviewWindow(label, {
        url: `/?window=manage&appId=${game.appId}&section=${section}`,
        title: `Manage · ${game.title}`,
        width: 860,
        height: 560,
        minWidth: 860,
        minHeight: 560,
        resizable: true,
        decorations: false,
        center: true,
        parent: 'main',
        transparent: false,
        shadow: true,
        backgroundColor: '#161616',
        theme: 'dark',
      });
      manageWindow.once('tauri://error', (event) => console.error('Unable to open game management window:', event.payload));
    } catch (error) {
      console.error('Unable to open game management window:', error);
    }
  };

  useEffect(() => {
    const dismissOpenMenus = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('.library-manage-menu')) setOpenMenuGameId(null);
    };
    document.addEventListener('pointerdown', dismissOpenMenus);
    return () => document.removeEventListener('pointerdown', dismissOpenMenus);
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="h-full overflow-y-auto overscroll-y-none px-4 pb-10 pt-14 sm:px-6 sm:pb-12 sm:pt-16 lg:px-12">
        <div className="mx-auto max-w-[1400px]">
          {removeError && (
            <div role="alert" className="mb-5 flex items-start justify-between gap-4 rounded-sm border border-red-400/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              <span className="min-w-0 break-words">{removeError}</span>
              <button type="button" onClick={() => setRemoveError('')} aria-label="Dismiss removal error" className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-red-200/70 hover:text-white"><X size={15} /></button>
            </div>
          )}
          {installError && (
            <div role="alert" className="mb-5 flex items-start justify-between gap-4 rounded-sm border border-red-400/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              <span className="min-w-0 break-words">{installError}</span>
              <button type="button" onClick={() => onDismissInstallError?.()} aria-label="Dismiss installation error" className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-red-200/70 hover:text-white"><X size={15} /></button>
            </div>
          )}
          {launchError && (
            <div role="alert" className="mb-5 flex items-start justify-between gap-4 rounded-sm border border-red-400/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              <span className="min-w-0 break-words">{launchError}</span>
              <button type="button" onClick={() => onDismissLaunchError?.()} aria-label="Dismiss game launch error" className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-red-200/70 hover:text-white"><X size={15} /></button>
            </div>
          )}
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-6">
            <div>
              <h1 className={`${typeClass('display')} text-white`}>Your Library</h1>
              <p className="mt-2 text-sm text-gray-400">
                {normalizedLibrarySearch
                  ? `${libraryGames.length} of ${allLibraryGames.length} games`
                  : `${allLibraryGames.length} ${allLibraryGames.length === 1 ? 'game' : 'games'} in your collection`}
              </p>
            </div>
            <LibrarySearchBar
              value={librarySearchQuery}
              onChange={setLibrarySearchQuery}
              onOpenImportModal={() => setIsImportModalOpen(true)}
            />
          </div>

          {libraryGames.length > 0 ? (
            <div className="grid grid-cols-1 gap-5 min-[760px]:grid-cols-2 min-[1100px]:grid-cols-3 sm:gap-6 xl:gap-8">
              {pageGames.map((game) => {
                const isRunning = runningIds.has(game.appId) || runningIds.has(Number(game.appId)) || runningIds.has(String(game.appId));
                const isInstalled = installedIds.has(game.appId);
                const directGame = directGamesMap?.get(Number(game.appId)) || directGamesMap?.get(String(game.appId));
                const hasExeStatus = executableStatus[game.appId] ?? executableStatus[Number(game.appId)] ?? executableStatus[String(game.appId)];
                let hasExecutable = true;
                if (directGame) {
                  if (hasExeStatus !== undefined) {
                    hasExecutable = Boolean(hasExeStatus);
                  } else if (typeof directGame.hasExecutable === 'boolean') {
                    hasExecutable = directGame.hasExecutable;
                  } else {
                    hasExecutable = false;
                  }
                } else if (hasExeStatus !== undefined) {
                  hasExecutable = Boolean(hasExeStatus);
                }
                const isGameInstalled = isInstalled || directGame?.status === 'installed';
                const showInstalledNoExe = isGameInstalled && !hasExecutable && !isRunning;
                const isAvailableToLaunch = (isGameInstalled && hasExecutable) || isRunning;
                const isInstalling = installingGameIds?.has(game.appId);
                const isGameActionPending = gameActionIds.has(game.appId);
                const isMenuOpen = openMenuGameId === game.appId;
                return (
                  <article key={game.id} className="group relative min-w-0 rounded-sm bg-[#1b1b1b] shadow-xl hover:z-20 focus-within:z-40">
                    <div className="relative aspect-video bg-[#111]">
                      <div className="absolute inset-0 z-0 overflow-hidden rounded-sm">
                        <SteamArtworkImage
                          game={game}
                          mode="header"
                          artworkById={steamArtwork}
                          apiBaseUrl={backendApiUrl}
                          alt={game.title}
                          className="relative z-0 block h-full w-full object-cover object-center"
                        />
                        <div aria-hidden="true" className="frosted-fade recent-frosted-fade" />
                        <div className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-4 p-4">
                          <div className="min-w-0">
                            <h2 className={`${typeClass('body')} truncate font-semibold ${isRunning ? 'text-[#98E650]' : 'text-white'}`} title={game.title}>{game.title}</h2>
                            <p className={`${typeClass('micro')} mt-1 truncate text-gray-200`}>Total: {game.playtime || 'Not recorded'}</p>
                          </div>
                          {isRunning ? (
                            <button
                              type="button"
                              onClick={() => onToggleRunning(game.appId)}
                              disabled={isGameActionPending}
                              aria-busy={isGameActionPending}
                              aria-label={isGameActionPending ? `Stopping ${game.title}` : `Stop ${game.title}`}
                              title={isGameActionPending ? 'Stopping game…' : 'Stop game'}
                              className="inline-flex h-8 min-w-[6.5rem] flex-shrink-0 items-center justify-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold tracking-wide text-white shadow-lg backdrop-blur-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-wait disabled:opacity-75 border-red-200/30 bg-red-500/35 hover:border-red-200/45 hover:bg-red-500/50"
                            >
                              {isGameActionPending ? <LoaderCircle size={14} className="animate-spin" /> : <X size={15} strokeWidth={2.2} />}
                              <span>{isGameActionPending ? 'STOPPING' : 'STOP'}</span>
                            </button>
                          ) : showInstalledNoExe ? (
                            <FloatingTooltip content={INSTALLED_NO_EXE_TOOLTIP}>
                              <button
                                type="button"
                                onClick={() => onBrowseGameFiles(game.appId)}
                                aria-label={`${game.title} is currently being installed or was installed via a 3rd party. Executable not found. Click to browse local files.`}
                                className="inline-flex h-8 min-w-[6.5rem] flex-shrink-0 items-center justify-center gap-1.5 rounded-md border border-green-300/45 bg-green-600/75 hover:border-green-200/65 hover:bg-green-500/85 px-2.5 text-xs font-semibold tracking-wide text-white shadow-lg backdrop-blur-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 cursor-pointer"
                              >
                                <Check size={14} strokeWidth={2.5} />
                                <span>INSTALLED</span>
                              </button>
                            </FloatingTooltip>
                          ) : isAvailableToLaunch ? (
                            <button
                              type="button"
                              onClick={() => onToggleRunning(game.appId)}
                              disabled={isGameActionPending}
                              aria-busy={isGameActionPending}
                              aria-label={isGameActionPending ? `Launching ${game.title}` : `Launch ${game.title}`}
                              title={isGameActionPending ? (isRunning ? 'Stopping game…' : 'Launching game…') : (isRunning ? 'Stop game' : 'Launch game')}
                              className="inline-flex h-8 min-w-[6.5rem] flex-shrink-0 items-center justify-center gap-1.5 rounded-md border border-green-300/45 bg-green-600/65 hover:border-green-200/65 hover:bg-green-500/75 px-2.5 text-xs font-semibold tracking-wide text-white shadow-lg backdrop-blur-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-wait disabled:opacity-75"
                            >
                              {isGameActionPending ? <LoaderCircle size={14} className="animate-spin" /> : <Play size={15} fill="currentColor" strokeWidth={0} className="ml-0.5" />}
                              <span>{isGameActionPending ? 'LAUNCHING' : 'LAUNCH'}</span>
                            </button>
                          ) : directGame?.needsRelink && !isGameInstalled ? (
                            <button
                              type="button"
                              onClick={() => openGameManagementWindow(game, 'installed_files')}
                              aria-label={`Locate folder for ${game.title}`}
                              title="Restored from backup — locate game folder"
                              className="inline-flex h-8 min-w-[6.5rem] flex-shrink-0 items-center justify-center gap-1.5 rounded-md border border-amber-300/40 bg-amber-500/20 px-2.5 text-xs font-semibold tracking-wide text-amber-100 shadow-lg backdrop-blur-lg transition-colors hover:border-amber-200/60 hover:bg-amber-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                            >
                              <FolderOpen size={14} strokeWidth={2.2} />
                              <span>RELINK</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setPendingInstallGame(game)}
                              aria-label={`Install ${game.title}`}
                              title={`Install ${game.title}`}
                              className="inline-flex h-8 min-w-[6.5rem] flex-shrink-0 items-center justify-center gap-1.5 rounded-md border border-white/20 bg-white/[0.12] px-2.5 text-xs font-semibold tracking-wide text-white shadow-lg backdrop-blur-lg transition-colors hover:border-white/30 hover:bg-white/[0.18] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                            >
                              <Download size={15} strokeWidth={2.2} />
                              <span>INSTALL</span>
                            </button>
                          )}
                        </div>
                      </div>
                      <div
                        className="library-manage-menu absolute left-2 top-2 z-40"
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            setOpenMenuGameId(null);
                            event.currentTarget.querySelector('[data-menu-trigger]')?.focus();
                          }
                        }}
                      >
                        <button
                          type="button"
                          data-menu-trigger
                          aria-expanded={isMenuOpen}
                          aria-controls={`library-menu-${game.appId}`}
                          aria-label={`More options for ${game.title}`}
                          title="More options"
                          onClick={() => setOpenMenuGameId(isMenuOpen ? null : game.appId)}
                          className={`flex h-8 w-8 cursor-pointer items-center justify-center text-gray-100 drop-shadow-md transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${isMenuOpen ? 'md:opacity-100' : 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'}`}
                        >
                          <MoreHorizontal size={20} />
                        </button>
                        <div
                          id={`library-menu-${game.appId}`}
                          data-open={isMenuOpen}
                          aria-hidden={!isMenuOpen}
                          ref={bindInert(!isMenuOpen)}
                          className="library-menu-panel absolute left-0 top-full z-50 mt-1 max-h-[min(65vh,28rem)] w-[min(17.5rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-md border border-white/[0.08] bg-[#2c2d2f] py-1 shadow-2xl shadow-black/50"
                        >
                          <LibraryMenuGroup onSelect={(action) => {
                            if (action.id === 'favorite') {
                              onToggleFavorite(game.appId);
                              setOpenMenuGameId(null);
                            } else if (action.id === 'manage') {
                              setOpenMenuGameId(null);
                              openGameManagementWindow(game);
                            } else {
                              void handleLocalGameAction(action, game);
                            }
                          }} actions={[
                            ...(isGameInstalled ? [{
                              id: 'favorite',
                              label: favoriteGameIds.has(game.appId) ? 'Remove from Favorites' : 'Add to Favorites',
                              icon: Heart,
                              filled: favoriteGameIds.has(game.appId),
                            }] : []),
                            {
                              id: 'manage',
                              label: 'Manage',
                            },
                            ...(isGameInstalled ? [{
                              id: 'browse',
                              label: 'Browse Local Files',
                            }, {
                              id: 'shortcut',
                              label: 'Create Desktop Shortcut',
                            }] : []),
                          ]} />
                          {isGameInstalled && <>
                            <div className="my-1 h-px bg-white/[0.08]" />
                            <LibraryMenuGroup onSelect={(action) => { void handleLocalGameAction(action, game); }} actions={[
                              {
                                id: 'uninstall',
                                label: 'Uninstall Game',
                                danger: true,
                              },
                            ]} />
                          </>}
                          <div className="my-1 h-px bg-white/[0.08]" />
                          <LibraryMenuGroup onSelect={(action) => {
                            if (action.id === 'properties') {
                              setOpenMenuGameId(null);
                              openGameManagementWindow(game, 'general');
                            }
                          }} actions={[
                            { id: 'properties', label: 'Properties...' },
                          ]} />
                      </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPendingRemoveGame(game)}
                        disabled={removingAppIds.has(game.appId)}
                        aria-label={`Remove ${game.title} from your library`}
                        title="Remove from library and delete game files"
                        className={`absolute right-2 top-2 z-40 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-gray-200 opacity-100 transition-colors hover:bg-black/90 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-wait disabled:opacity-70 ${isMenuOpen ? 'md:opacity-100' : 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'}`}
                      >
                        {removingAppIds.has(game.appId) ? <LoaderCircle size={15} className="animate-spin" /> : <X size={15} />}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : allLibraryGames.length > 0 ? (
            <div className="flex min-h-[320px] flex-col items-center justify-center px-6 text-center">
              <div className="mb-5 text-gray-400"><Search size={38} strokeWidth={1.6} /></div>
              <h2 className={`${typeClass('title')} text-white`}>No games found</h2>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-gray-400">No library games match “{librarySearchQuery.trim()}”.</p>
              <button type="button" onClick={() => setLibrarySearchQuery('')} className="mt-4 rounded-md px-3 py-2 text-sm text-gray-300 transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">Clear search</button>
            </div>
          ) : (
            <div className="flex min-h-[320px] flex-col items-center justify-center px-6 text-center">
              <div className="mb-5 text-gray-300">
                <Library size={44} strokeWidth={1.6} />
              </div>
              <h2 className={`${typeClass('title')} text-white`}>
                {steamScanStatus === 'loading' || steamScanStatus === 'refreshing'
                  ? 'Scanning your Steam library…'
                  : steamScanStatus === 'not-found'
                    ? 'Steam was not found on this PC'
                    : steamScanStatus === 'error'
                      ? 'Could not read your Steam library'
                      : 'No games in your library yet'}
              </h2>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-gray-400">
                {steamScanStatus === 'loading' || steamScanStatus === 'refreshing'
                    ? 'DeadStream is checking Steam’s local game files and account history.'
                  : steamScanStatus === 'not-found'
                    ? 'Install or launch Steam on this PC, then refresh the scan.'
                    : steamScanStatus === 'error'
                      ? 'Check that Steam is installed and its library folders are accessible, then refresh.'
                      : 'Games from Steam’s local files and play history appear here. You can also add games from Search.'}
              </p>
            </div>
          )}
          {pageCount > 1 && (
            <nav aria-label="Library pages" className="mt-8 flex items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => setCurrentPage((page) => Math.max(0, page - 1))}
                disabled={currentPage === 0}
                aria-label="Previous page"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-gray-300 transition-colors hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
              ><ChevronLeft size={17} /></button>
              <span className="text-xs tabular-nums text-gray-400">{currentPage + 1} / {pageCount}</span>
              <button
                type="button"
                onClick={() => setCurrentPage((page) => Math.min(pageCount - 1, page + 1))}
                disabled={currentPage >= pageCount - 1}
                aria-label="Next page"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-gray-300 transition-colors hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
              ><ChevronRight size={17} /></button>
            </nav>
          )}
        </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
      <ConfirmRemoveGameDialog game={pendingRemoveGame} onCancel={dismissRemoveDialog} onConfirm={confirmRemoveGame} />
      <ConfirmUninstallGameDialog game={pendingUninstallGame} onCancel={() => setPendingUninstallGame(null)} onConfirm={confirmUninstallGame} />
      <InstallMethodDialog game={pendingInstallGame} backendApiUrl={backendApiUrl} onNavigateToDownloads={onNavigateToDownloads} onCancel={() => setPendingInstallGame(null)} />
      <ImportGameModal
        open={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        steamFolder={customSteamFolder}
        onGameImported={(result) => {
          if (onGameImported) {
            onGameImported(result);
          } else {
            onRefreshSteamLibrary?.();
          }
        }}
      />
    </div>
  );
};
