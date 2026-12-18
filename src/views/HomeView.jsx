import { useRef, useState, useEffect, useMemo } from 'react';
import { ChevronLeft, ChevronRight, ChevronDown, LoaderCircle, Play, X, Check } from 'lucide-react';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { useSteamArtwork, gameMediaUrl, handleGameImageError, SteamArtworkImage } from '../lib/gameMedia';
import { toGame } from '../data/gameCatalog';
import { sanitizeBackendUrl } from '../lib/preferences';
import { isValidGameId } from '../lib/gameIds';
import { bindInert } from '../lib/dom';
import { INSTALLED_NO_EXE_TOOLTIP } from '../lib/directGames';
import { typeClass } from '../components/ui/Button';
import { FloatingTooltip } from '../components/ui/FloatingTooltip';
import { LibraryActionButton } from '../components/library/LibraryActionButton';

const HeroBannerLogo = ({ game, priority }) => {
  const rawLogoUrl =
    (typeof game.logoUrl === 'string' && game.logoUrl.trim()) ||
    (typeof game.media?.logoUrl === 'string' && game.media.logoUrl.trim()) ||
    '';
  const [failedUrl, setFailedUrl] = useState('');

  if (!rawLogoUrl || failedUrl === rawLogoUrl) {
    return (
      <h1 className={`${typeClass('display')} text-white drop-shadow-lg tracking-tight`}>
        {game.title}
      </h1>
    );
  }

  return (
    <img
      src={rawLogoUrl}
      alt={game.title}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={priority ? 'high' : 'auto'}
      draggable={false}
      onError={() => setFailedUrl(rawLogoUrl)}
      className="self-start max-h-24 sm:max-h-32 w-auto max-w-[min(380px,75vw)] object-contain object-left drop-shadow-[0_6px_18px_rgba(0,0,0,0.75)] select-none"
    />
  );
};

export const HomeView = ({ featuredGames, recentGames: steamRecentGames = [], steamScanStatus = 'loading', newsItems = [], newsStatus = 'ready', runningGameIds, installedGameIds, directGamesMap = new Map(), executableStatus = {}, gameActionIds, onToggleRunning, onBrowseGameFiles, libraryGameIds, onToggleLibrary, backendApiUrl, sidebarInset = false, autoRotate = true, isActive = true }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isRecentOpen, setIsRecentOpen] = useState(true);
  const [isNewsOpen, setIsNewsOpen] = useState(true);
  const [failedNewsImageIds, setFailedNewsImageIds] = useState(() => new Set());

  useEffect(() => {
    setFailedNewsImageIds(new Set());
  }, [newsItems, backendApiUrl]);
  const [selectedRecentGameId, setSelectedRecentGameId] = useState(null);
  const [heroManifest, setHeroManifest] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('deadstream:home-hero-manifest') || 'null');
      if (Array.isArray(saved) && saved.length > 0) return saved;
    } catch {}
    return [];
  });
  const pageScrollRef = useRef(null);
  const carouselRef = useRef(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const heroManifestRef = useRef(heroManifest);
  heroManifestRef.current = heroManifest;
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const recentGames = steamRecentGames.slice(0, 6);
  const topRecentGameId = recentGames[0]?.id ?? null;
  const previousTopRecentIdRef = useRef(topRecentGameId);
  const activeRecentGame = (selectedRecentGameId != null && recentGames.some((game) => game.id === selectedRecentGameId))
    ? selectedRecentGameId
    : topRecentGameId;
  const runningIds = runningGameIds instanceof Set ? runningGameIds : new Set(runningGameIds || []);
  const installedIds = installedGameIds instanceof Set ? installedGameIds : new Set(installedGameIds || []);
  const actionIds = gameActionIds instanceof Set ? gameActionIds : new Set(gameActionIds || []);
  const steamArtwork = useSteamArtwork(recentGames);
  const bannerGames = useMemo(() => heroManifest.map((hero) => {
    const appId = Number(hero.appId);
    const localGame = featuredGames.find((game) => game.appId === appId);
    const game = toGame({ ...(localGame || {}), ...hero, appId, media: hero.media || localGame?.media });
    return { ...localGame, ...game, id: appId, appId, title: hero.name, name: hero.name, description: hero.description };
  }), [featuredGames, heroManifest]);

  const handleScroll = (direction) => {
    if (carouselRef.current) {
      const scrollAmount = direction === 'left' ? -400 : 400;
      carouselRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  useEffect(() => {
    if (!autoRotate || !isActive || bannerGames.length < 2) return undefined;
    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % bannerGames.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRotate, isActive, bannerGames.length]);

  useEffect(() => {
    const baseUrl = sanitizeBackendUrl(backendApiUrl);
    let requestController = null;
    const loadHeroes = () => {
      requestController?.abort();
      const controller = new AbortController();
      requestController = controller;
      fetch(`${baseUrl}/api/media/hero`, {
        signal: controller.signal,
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
        .then((response) => {
          if (!response.ok) throw new Error(`Artwork service returned ${response.status}`);
          return response.json();
        })
        .then((payload) => {
          if (payload?.success !== true || !Array.isArray(payload.results)) throw new Error('Artwork service returned an invalid response');
          const heroes = payload.results.filter((item) => isValidGameId(item?.appId) && typeof item.name === 'string' && typeof item.description === 'string' && typeof item.media?.heroUrl === 'string');
          if (!heroes.length) throw new Error('Hero endpoint did not return usable games');
          if (!controller.signal.aborted) {
            setHeroManifest(heroes);
            try {
              window.localStorage.setItem('deadstream:home-hero-manifest', JSON.stringify(heroes));
            } catch {}
          }
        })
        .catch(() => {});
    };
    const refreshWhenVisible = () => {
      if (isActiveRef.current && document.visibilityState !== 'hidden') {
        if (!heroManifestRef.current || heroManifestRef.current.length === 0) {
          loadHeroes();
        }
      }
    };
    if (isActive) loadHeroes();
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      requestController?.abort();
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [backendApiUrl, isActive]);

  useEffect(() => {
    const topChanged = previousTopRecentIdRef.current !== topRecentGameId;
    if (topChanged) {
      previousTopRecentIdRef.current = topRecentGameId;
    }
    if (topChanged || (selectedRecentGameId != null && !recentGames.some((game) => game.id === selectedRecentGameId))) {
      setSelectedRecentGameId(null);
    }
    if (currentIndex >= bannerGames.length) setCurrentIndex(0);
  }, [recentGames, topRecentGameId, selectedRecentGameId, currentIndex, bannerGames.length]);


  return (
    <div className="relative w-full h-full overflow-hidden">
      <div ref={pageScrollRef} className="w-full h-full flex flex-col overflow-y-auto overscroll-y-none pb-10">
      {/* Featured Games Banner */}
      <div className="relative w-full h-[clamp(360px,75vh,760px)] flex-shrink-0 overflow-hidden">
        {bannerGames.map((game, index) => {
          const isCurrent = index === currentIndex;
          return (
          <div
            key={game.id}
            aria-hidden={!isCurrent}
            ref={bindInert(!isCurrent)}
            className={`absolute inset-0 transition-opacity duration-300 ${
              isCurrent ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            {/* Background Image */}
            <img
              src={gameMediaUrl(game, 'hero', backendApiUrl)}
              onError={(event) => handleGameImageError(event, game, 'hero', backendApiUrl)}
              alt={game.title}
              loading={index === currentIndex ? "eager" : "lazy"}
              decoding="async"
              fetchPriority={index === currentIndex ? "high" : "auto"}
              className="w-full h-full object-cover"
            />

            <div aria-hidden="true" className="frosted-fade hero-frosted-fade" />

            {/* Banner Content */}
            <div style={sidebarInset ? { left: 'var(--sidebar-width)' } : undefined} className="absolute bottom-0 left-0 max-w-2xl pl-4 pr-4 pt-10 pb-6 flex flex-col gap-3 z-10 sm:pl-6 sm:pr-10 sm:pb-8 lg:pl-8 lg:pr-12">
              <HeroBannerLogo game={game} priority={index === currentIndex} />
              <p className={`${typeClass('body')} text-gray-300 drop-shadow-md mb-2`}>
                {game.description}
              </p>

              <div className="flex items-center gap-4 mt-2">
                <LibraryActionButton
                  game={game}
                  isInLibrary={libraryGameIds.has(game.appId)}
                  onToggle={() => onToggleLibrary(game)}
                />
              </div>
            </div>
          </div>
          );
        })}

        {/* Carousel Indicators */}
        <div className="absolute bottom-6 right-4 flex gap-2 z-20 sm:bottom-10 sm:right-10">
          {bannerGames.map((_, index) => (
            <button
              key={index}
              onClick={() => setCurrentIndex(index)}
              className={`h-1.5 rounded-full transition-[width,background-color] duration-200 ${
                index === currentIndex ? 'w-8 bg-white' : 'w-2 bg-white/40 hover:bg-white/80'
              }`}
              aria-label={`Go to slide ${index + 1}`}
            />
          ))}
        </div>
      </div>

      {/* Recent Games Shelf */}
      {recentGames.length > 0 && (
      <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', paddingLeft: '1rem' } : undefined} className="px-4 mt-8 sm:px-6 sm:mt-10 lg:px-10">
        {/* Header Row */}
        <div className="flex items-center gap-2 mb-2">
          <h2>
            <button
              type="button"
              aria-expanded={isRecentOpen}
              onClick={() => setIsRecentOpen(!isRecentOpen)}
              className={`${typeClass('title')} text-white flex items-center gap-1 cursor-pointer hover:text-gray-200 transition-colors select-none`}
            >
              Recent Games <ChevronDown size={20} className={`text-gray-400 mt-1 transition-transform duration-200 ease-out ${!isRecentOpen ? '-rotate-90' : ''}`} />
            </button>
          </h2>
          <div className="flex-1 h-px bg-white/10 mx-2"></div>
          <div className="flex items-center gap-1">
            <button type="button" aria-label="Scroll recent games left" onClick={() => handleScroll('left')} className="p-1 text-gray-500 hover:text-white hover:bg-white/10 rounded transition-colors">
              <ChevronLeft size={20} />
            </button>
            <button type="button" aria-label="Scroll recent games right" onClick={() => handleScroll('right')} className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors">
              <ChevronRight size={20} />
            </button>
          </div>
        </div>

        {/* Collapsible Content */}
        <div
          aria-hidden={!isRecentOpen}
          ref={bindInert(!isRecentOpen)}
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${isRecentOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
        >
          <div className="overflow-hidden">
            {/* Horizontal Games Row */}
            <div
              ref={carouselRef}
              className="flex gap-4 overflow-x-auto pb-6 pt-4 px-10 -mx-10 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden after:content-[''] after:w-px after:flex-shrink-0"
            >
              {recentGames.map((game) => {
                const isActive = game.id === activeRecentGame;
                const isRunning = runningIds.has(game.appId) || runningIds.has(Number(game.appId)) || runningIds.has(String(game.appId));
                const isInstalled = installedIds.has(game.appId);
                const isGameActionPending = actionIds.has(game.appId);

                return (
                  <div
                    key={game.id}
                    onClick={() => {
                      if (!isActive) {
                        setSelectedRecentGameId(game.id === topRecentGameId ? null : game.id);
                      }
                    }}
              className={`flex-shrink-0 h-[225px] flex flex-col group cursor-pointer rounded-sm overflow-hidden bg-[#111] relative shadow-lg transition-[width,transform,box-shadow] duration-200 ease-out ${isActive ? 'w-[min(360px,calc(100vw-120px))]' : 'w-[150px]'}`}
                  >
                    {/* Background Image */}
                    <SteamArtworkImage
                      game={game}
                      mode={isActive ? 'header' : 'cover'}
                      artworkById={steamArtwork}
                      apiBaseUrl={backendApiUrl}
                      alt={game.title}
                      className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-200 ease-out"
                      fallbackClassName="absolute inset-0 z-0"
                    />

                    <div aria-hidden="true" className="frosted-fade recent-frosted-fade" />

                    {/* Active State Overlay (Frosted Glass & Controls) */}
                    <div aria-hidden={!isActive} ref={bindInert(!isActive)} className={`absolute inset-0 flex flex-col justify-end transition-opacity duration-200 ${isActive ? 'opacity-100 z-20' : 'opacity-0 z-0 pointer-events-none'}`}>
                      <div className="relative z-10 p-4 flex items-center justify-between gap-3">
                        <div className="flex flex-col overflow-hidden">
                          <span className={`${typeClass('caption')} text-white font-medium truncate mb-0.5 drop-shadow-md`}>{game.title}</span>
                          {isRunning ? (
                            <span className={`${typeClass('micro')} text-[#98E650] font-semibold drop-shadow-md`}>Running</span>
                          ) : (
                            <span className={`${typeClass('micro')} text-gray-300 drop-shadow-md`}>Total: {game.playtime}</span>
                          )}
                        </div>
                        {(() => {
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

                          return (
                            <FloatingTooltip content={INSTALLED_NO_EXE_TOOLTIP} enabled={showInstalledNoExe} className="inline-flex flex-shrink-0">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (showInstalledNoExe) {
                                    if (typeof onBrowseGameFiles === 'function') {
                                      onBrowseGameFiles(game.appId);
                                    }
                                  } else {
                                    onToggleRunning(game.appId);
                                  }
                                }}
                                disabled={isGameActionPending || (!isGameInstalled && !isRunning)}
                                title={
                                  isRunning
                                    ? `Stop ${game.title}`
                                    : showInstalledNoExe
                                    ? undefined
                                    : isGameInstalled
                                    ? `Launch ${game.title}`
                                    : `${game.title} is not installed`
                                }
                                aria-label={
                                  isRunning
                                    ? `Stop ${game.title}`
                                    : showInstalledNoExe
                                    ? `${game.title} is currently being installed or was installed via a 3rd party. Executable not found.`
                                    : `Launch ${game.title}`
                                }
                                className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 transition-[color,background-color,transform] duration-150 shadow-md disabled:cursor-not-allowed disabled:opacity-40 ${
                                  isRunning
                                    ? 'bg-red-500/90 hover:bg-red-500 hover:scale-105 text-white'
                                    : showInstalledNoExe
                                    ? 'bg-green-600/80 hover:bg-green-600 text-white cursor-pointer'
                                    : 'bg-white/10 hover:bg-white/10 hover:scale-105 text-white'
                                }`}
                              >
                                {isGameActionPending ? (
                                  <LoaderCircle size={16} className="animate-spin" />
                                ) : isRunning ? (
                                  <X size={16} />
                                ) : showInstalledNoExe ? (
                                  <Check size={16} strokeWidth={2.5} />
                                ) : (
                                  <Play size={16} fill="currentColor" className="ml-0.5" />
                                )}
                              </button>
                            </FloatingTooltip>
                          );
                        })()}
                      </div>
                    </div>

                    {/* Portrait State Overlay (Always-Visible Title) */}
                    <div className={`absolute inset-0 flex items-end p-4 pointer-events-none transition-opacity duration-200 ${isActive ? 'opacity-0' : 'opacity-100 z-10'}`}>
                      <span title={game.title} className={`recent-game-title relative z-10 w-full ${typeClass('caption')} text-white font-medium drop-shadow-md`}>{game.title}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      )}

      {/* DeadStream News Section */}
      <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', paddingLeft: '1rem' } : undefined} className="px-4 mt-10 pb-8 sm:px-6 sm:mt-12 sm:pb-10 lg:px-10">
        {/* Header Row */}
        <div className="flex items-center gap-2 mb-2">
          <h2>
            <button
              type="button"
              aria-expanded={isNewsOpen}
              onClick={() => setIsNewsOpen(!isNewsOpen)}
              className={`${typeClass('title')} text-white flex items-center gap-1 cursor-pointer hover:text-gray-200 transition-colors select-none`}
            >
              DeadStream News
              <ChevronDown size={20} className={`text-gray-400 mt-1 transition-transform duration-200 ease-out ${!isNewsOpen ? '-rotate-90' : ''}`} />
            </button>
          </h2>
          <div className="flex-1 h-px bg-white/10 mx-2"></div>
        </div>

        {/* Collapsible Content */}
        <div
          aria-hidden={!isNewsOpen}
          ref={bindInert(!isNewsOpen)}
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${isNewsOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
        >
          <div className="overflow-hidden">
            {/* Subheader */}
            <div className={`${typeClass('caption')} text-gray-500 mb-4 mt-2`}>Announcements and updates</div>

            {/* App News Grid */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 xl:gap-6">
              {newsItems.map((item) => {
                const showNewsImage = Boolean(item.imageUrl || item.appId) && !failedNewsImageIds.has(item.id);
                return (
                <div key={item.id} className="flex flex-col group bg-[#111] rounded-sm overflow-hidden shadow-lg">
                  {/* News Image Thumbnail */}
                  <div className="relative aspect-[16/9] overflow-hidden bg-black">
                    {!showNewsImage && (
                      <div aria-hidden="true" className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_rgba(90,120,100,0.2),_transparent_55%),linear-gradient(135deg,_#242827,_#111)]" />
                    )}
                    {showNewsImage && (
                      <img
                        src={item.imageUrl || gameMediaUrl(item, 'header', backendApiUrl)}
                        onError={(event) => {
                          const markFailed = () => {
                            setFailedNewsImageIds((prev) => {
                              if (prev.has(item.id)) return prev;
                              const next = new Set(prev);
                              next.add(item.id);
                              return next;
                            });
                          };
                          if (item.appId && !item.imageUrl) {
                            const applied = handleGameImageError(event, item, 'header', backendApiUrl);
                            if (!applied) markFailed();
                          } else {
                            markFailed();
                          }
                        }}
                        loading="lazy"
                        decoding="async"
                        alt={item.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-[transform,opacity] duration-200 ease-out opacity-90 group-hover:opacity-100"
                      />
                    )}

                    {/* Category Badge */}
                    <div className="absolute top-3 left-3 px-2.5 py-1 bg-black/70 rounded-sm">
                      <span className={`${typeClass('micro')} text-white font-medium tracking-wide`}>
                        {item.category}
                      </span>
                    </div>
                  </div>

                  {/* Text Content */}
                  <div className="p-4 flex flex-col gap-1 border-t border-white/5 relative">
                    {item.game && <span className={`${typeClass('caption')} text-white font-semibold uppercase tracking-wider`}>{item.game}</span>}
                    <span className={`${typeClass('body')} text-gray-200 font-medium group-hover:text-white transition-colors leading-snug line-clamp-2`}>
                      {item.title}
                    </span>
                    {item.summary && <span className="mt-1 text-sm leading-relaxed text-gray-400 line-clamp-3">{item.summary}</span>}
                  </div>
                </div>
                );
              })}
              {newsItems.length === 0 && (
                <p className="text-sm text-gray-500">
                  {newsStatus === 'loading' ? 'Loading DeadStream News…' : newsStatus === 'offline' ? 'DeadStream News is unavailable right now.' : 'No DeadStream News has been published yet.'}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};
