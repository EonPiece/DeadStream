import { useRef, useState, useEffect, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { normalizeApiGameItems, toGame } from '../data/gameCatalog';
import { isValidGameId } from '../lib/gameIds';
import { SteamArtworkImage, seedSteamArtworkCache, useSteamArtwork } from '../lib/gameMedia';
import { LibraryActionButton } from '../components/library/LibraryActionButton';
import { typeClass } from '../components/ui/Button';

const SEARCH_CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const searchCatalogMemoryCache = new Map();

export const SearchView = ({ featuredGames, libraryGameIds, onToggleLibrary, backendApiUrl, sidebarInset = false, isActive = true }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const catalogApiUrlRef = useRef(backendApiUrl);
  const [searchQuery, setSearchQuery] = useState("");
  const [remoteGames, setRemoteGames] = useState([]);
  const [apiCatalogItems, setApiCatalogItems] = useState(() => {
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
    const cached = searchCatalogMemoryCache.get(baseUrl);
    return cached && Date.now() - cached.cachedAt < SEARCH_CATALOG_CACHE_TTL_MS ? cached.results : null;
  });
  const [catalogLoadStatus, setCatalogLoadStatus] = useState(() => (apiCatalogItems ? 'ready' : 'loading'));
  const [catalogStatus, setCatalogStatus] = useState('idle');
  const searchRequestId = useRef(0);
  const apiCatalogItemsRef = useRef(apiCatalogItems);
  apiCatalogItemsRef.current = apiCatalogItems;

  useEffect(() => {
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
    if (catalogApiUrlRef.current !== backendApiUrl) {
      catalogApiUrlRef.current = backendApiUrl;
      setApiCatalogItems(null);
      setCatalogLoadStatus('loading');
    }
    let requestController = null;
    const loadCatalog = () => {
      const existingCache = searchCatalogMemoryCache.get(baseUrl);
      if (existingCache && Date.now() - existingCache.cachedAt < SEARCH_CATALOG_CACHE_TTL_MS) {
        setApiCatalogItems(existingCache.results);
        setCatalogLoadStatus('ready');
        return;
      }
      requestController?.abort();
      const controller = new AbortController();
      requestController = controller;
      fetch(`${baseUrl}/api/search`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      })
        .then((response) => {
          if (!response.ok) throw new Error(`Game catalog returned ${response.status}`);
          return response.json();
        })
        .then((payload) => {
          if (payload?.success !== true || !Array.isArray(payload.results)) throw new Error('Game catalog returned an invalid response');
          if (!controller.signal.aborted) {
            searchCatalogMemoryCache.set(baseUrl, { results: payload.results, cachedAt: Date.now() });
            setApiCatalogItems(payload.results);
            setCatalogLoadStatus('ready');
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setCatalogLoadStatus((current) => current === 'ready' ? 'ready' : 'offline');
          }
        });
    };
    const refreshWhenVisible = () => {
      if (isActiveRef.current && document.visibilityState !== 'hidden') {
        if (!apiCatalogItemsRef.current || apiCatalogItemsRef.current.length === 0) {
          loadCatalog();
        }
      }
    };
    if (isActive) loadCatalog();
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      requestController?.abort();
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [backendApiUrl, isActive]);

  const apiCatalogGames = useMemo(
    () => Array.isArray(apiCatalogItems) ? normalizeApiGameItems(apiCatalogItems, featuredGames) : [],
    [apiCatalogItems, featuredGames],
  );

  useEffect(() => {
    const query = searchQuery.trim();
    const requestId = ++searchRequestId.current;
    if (!isActive) return undefined;
    if (query.length < 2) {
      setRemoteGames([]);
      setCatalogStatus('idle');
      return undefined;
    }

    let active = true;
    setCatalogStatus('loading');
    const timer = window.setTimeout(async () => {
      try {
        if (!window.__TAURI_INTERNALS__) throw new Error('Steam search is available in the desktop app.');
        const items = await invoke('search_steam_games', { query });
        if (!Array.isArray(items)) throw new Error('Steam search returned an invalid response.');

        seedSteamArtworkCache(items);

        const normalizedGames = items.flatMap((item) => {
          const appId = Number(item?.appId ?? item?.appid ?? item?.id);
          const name = typeof item?.name === 'string' ? item.name.trim() : '';
          if (!isValidGameId(appId) || !name) return [];
          return [toGame({
            appId,
            name: name.slice(0, 120),
          })];
        });
        if (active && requestId === searchRequestId.current) {
          setRemoteGames(normalizedGames);
          setCatalogStatus('ready');
        }
      } catch {
        if (active && requestId === searchRequestId.current) {
          setRemoteGames([]);
          setCatalogStatus('offline');
        }
      }
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isActive, searchQuery]);

  // The API supplies only the default catalogue. Entered queries use Steam's
  // store search command and do not query the DeadStream API.
  const results = useMemo(() => {
    const hasQuery = Boolean(searchQuery.trim());
    if (!hasQuery) return apiCatalogGames;
    return searchQuery.trim().length >= 2 ? remoteGames : [];
  }, [apiCatalogGames, remoteGames, searchQuery]);

  const steamArtwork = useSteamArtwork(results);

  return (
    <div className="relative w-full h-full overflow-hidden">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="w-full h-full flex flex-col overflow-y-auto overscroll-y-none px-4 pt-14 pb-8 sm:px-6 sm:pt-16 sm:pb-10 lg:px-12">
      <div className="w-full max-w-[1400px] mx-auto flex flex-col">

        {/* Refined Search Header & Input */}
        <div className="flex flex-col w-full mb-12 relative z-20">
            <div className="flex items-center gap-2 relative border-b border-white/15 pb-3 transition-colors duration-200 focus-within:border-white/40 sm:gap-4">
            <input
              type="text"
              className="min-w-0 flex-1 bg-transparent text-2xl font-bold tracking-tight text-white placeholder-white/20 focus:outline-none transition-colors duration-150 sm:text-3xl md:text-5xl"
              placeholder="Search games..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              autoFocus
            />

          </div>
        </div>

        {/* Results Area */}
        <div className="w-full">
          {results.length > 0 && (
            <div className="grid grid-cols-2 gap-4 sm:gap-6 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 xl:gap-8">
              {results.map((game, index) => {
                const isInLibrary = libraryGameIds.has(game.appId);
                return (
                <article
                  key={game.id}
                  className="flex flex-col group text-left"
                >
                  <div className="relative mb-3 aspect-[2/3] overflow-hidden rounded-sm bg-[#111] shadow-xl">
                    <SteamArtworkImage
                      game={game}
                      mode="cover"
                      artworkById={steamArtwork}
                      apiBaseUrl={backendApiUrl}
                      alt={game.title}
                      loading={index < 15 ? 'eager' : 'lazy'}
                      cacheToDisk={false}
                      className="h-full w-full object-cover"
                      fallbackClassName="absolute inset-0"
                    />
                    <LibraryActionButton
                      game={game}
                      isInLibrary={isInLibrary}
                      onToggle={() => onToggleLibrary(game)}
                      compact
                    />
                  </div>
                  <div className="flex items-start gap-3">
                    <span className={`${typeClass('body')} font-medium text-gray-300 group-hover:text-white transition-colors leading-snug truncate`}>
                      {game.title}
                    </span>
                  </div>
                </article>
                );
              })}
            </div>
          )}

          {results.length === 0 && !searchQuery.trim() && catalogLoadStatus === 'loading' && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>Loading game catalog…</p>
            </div>
          )}

          {results.length === 0 && !searchQuery.trim() && catalogLoadStatus === 'offline' && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>Catalog unavailable</p>
              <p className="mt-2 text-gray-600">Reconnect to the DeadStream API to load the curated game list.</p>
            </div>
          )}

          {results.length === 0 && searchQuery.trim() && searchQuery.trim().length >= 2 && catalogStatus === 'loading' && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>Searching…</p>
            </div>
          )}

          {results.length === 0 && searchQuery.trim().length === 1 && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>Keep typing to search Steam</p>
            </div>
          )}

          {results.length === 0 && searchQuery.trim().length >= 2 && catalogStatus === 'offline' && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>Steam search is unavailable</p>
              <p className="mt-2 text-gray-600">Check your connection and try again.</p>
            </div>
          )}

          {results.length === 0 && searchQuery.trim().length >= 2 && catalogStatus === 'ready' && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>No results found</p>
              <p className="mt-2 text-gray-600">Try a different game title or check your spelling.</p>
            </div>
          )}
        </div>

      </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};
