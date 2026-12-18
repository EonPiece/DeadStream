import { useRef, useState, useEffect, useMemo } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { isValidGameId } from './gameIds';

export const uniqueArtworkSources = (...sources) => [...new Set(sources.flat().filter((source) => typeof source === 'string' && source))];

export const withMediaCacheVersion = (value) => {
  if (typeof value !== 'string' || !value.includes('/api/media/')) return value;
  try {
    const isAbsolute = /^https?:\/\//i.test(value);
    const parsed = new URL(value, 'http://deadstream.local');
    parsed.searchParams.set('v', '6');
    return isAbsolute ? parsed.href : `${parsed.pathname}${parsed.search}`;
  } catch {
    return value;
  }
};

export const mediaRouteFor = (type, appId) => `/api/media/${type}/${appId}?v=6`;

 const resolveMediaUrl = (value, apiBaseUrl) => {
  const url = withMediaCacheVersion(value);
  if (typeof url !== 'string' || !url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (!url.startsWith('/api/')) return url.startsWith('/') ? url : `/${url}`;
  const base = String(apiBaseUrl || 'https://deadstream-backend.unt1tletalks.workers.dev').trim().replace(/\/$/, '');
  return `${base}${url.startsWith('/') ? url : `/${url}`}`;
};

export const gameMediaUrl = (game, type, apiBaseUrl) => {
  const key = type === 'poster' || type === 'steam-poster' ? 'steamCapsuleUrl' : `${type}Url`;
  const routeType = type === 'poster' || type === 'steam-poster' ? 'steam-capsule' : type;
  return resolveMediaUrl(game.media?.[key] || mediaRouteFor(routeType, game.appId), apiBaseUrl);
};

 const STEAM_ARTWORK_CACHE_KEY = 'deadstream:steam-artwork-links:v3';

 const STEAM_ARTWORK_CACHE_TTL = 24 * 60 * 60 * 1000;

 const STEAM_ARTWORK_CACHE_LIMIT = 500;

 let steamArtworkCache;

 const steamArtworkRequests = new Map();

 const readSteamArtworkCache = () => {
  try {
    window.localStorage.removeItem('deadstream:steam-artwork-links:v1');
    window.localStorage.removeItem('deadstream:steam-artwork-links:v2');
    const value = JSON.parse(window.localStorage.getItem(STEAM_ARTWORK_CACHE_KEY) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value)
      .filter(([, entry]) => isFreshSteamArtwork(entry))
      .sort(([, left], [, right]) => Number(right?.cachedAt) - Number(left?.cachedAt))
      .slice(0, STEAM_ARTWORK_CACHE_LIMIT));
  } catch {
    return {};
  }
};

 const getSteamArtworkCache = () => {
  if (!steamArtworkCache) steamArtworkCache = readSteamArtworkCache();
  return steamArtworkCache;
};

 let steamArtworkSaveTimer = null;
 const saveSteamArtworkCache = () => {
  if (steamArtworkSaveTimer) return;
  steamArtworkSaveTimer = setTimeout(() => {
    steamArtworkSaveTimer = null;
    try {
      const recent = Object.entries(getSteamArtworkCache())
        .sort(([, left], [, right]) => Number(right?.cachedAt) - Number(left?.cachedAt))
        .slice(0, STEAM_ARTWORK_CACHE_LIMIT);
      steamArtworkCache = Object.fromEntries(recent);
      window.localStorage.setItem(STEAM_ARTWORK_CACHE_KEY, JSON.stringify(steamArtworkCache));
    } catch {
      // The direct Steam image URLs and WebView cache still work if storage is unavailable.
    }
  }, 300);
};

 const isFreshSteamArtwork = (entry) => Number(entry?.expiresAt) > Date.now();

 const normalizeSteamArtworkEntry = (appId, result, ttlMs = STEAM_ARTWORK_CACHE_TTL) => {
  const id = Number(appId);
  const now = Date.now();
  const cleanName = typeof result?.name === 'string' && result.name.trim() ? result.name.trim() : null;
  const headerUrl = typeof result?.headerUrl === 'string' && result.headerUrl.trim() ? result.headerUrl.trim() : null;
  const coverUrl = typeof result?.coverUrl === 'string' && result.coverUrl.trim() ? result.coverUrl.trim() : null;
  if (cleanName && !cleanName.startsWith('Steam game ') && !cleanName.startsWith('Game ') && !cleanName.startsWith('Juego ')) {
    window.dispatchEvent(new CustomEvent('deadstream:app-title-resolved', {
      detail: { appId: id, name: cleanName }
    }));
  }
  return {
    appId: id,
    name: cleanName,
    headerUrl,
    coverUrl,
    cachedAt: now,
    expiresAt: now + ttlMs,
  };
 };

export const seedSteamArtworkCache = (items = []) => {
  if (!Array.isArray(items) || items.length === 0) return {};
  const cache = getSteamArtworkCache();
  const seeded = {};
  for (const item of items) {
    const id = Number(item?.appId ?? item?.appid ?? item?.id);
    if (!isValidGameId(id)) continue;
    const hasArt = Boolean(item?.headerUrl || item?.coverUrl);
    if (!hasArt && isFreshSteamArtwork(cache[id])) continue;
    const entry = normalizeSteamArtworkEntry(id, item, hasArt ? STEAM_ARTWORK_CACHE_TTL : 5 * 60 * 1000);
    cache[id] = entry;
    seeded[id] = entry;
  }
  if (Object.keys(seeded).length > 0) {
    saveSteamArtworkCache();
  }
  return seeded;
};

 const fetchSteamArtworkLinks = (appId) => {
  const id = Number(appId);
  const cache = getSteamArtworkCache();
  if (isFreshSteamArtwork(cache[id])) return Promise.resolve(cache[id]);
  if (steamArtworkRequests.has(id)) return steamArtworkRequests.get(id);

  if (!window.__TAURI_INTERNALS__) return Promise.resolve(null);
  const request = invoke('fetch_steam_artwork_links', { appId: id })
    .then((result) => {
      const entry = normalizeSteamArtworkEntry(id, result);
      cache[id] = entry;
      saveSteamArtworkCache();
      return entry;
    })
    .catch(() => {
      const entry = normalizeSteamArtworkEntry(id, null, 5 * 60 * 1000);
      cache[id] = entry;
      saveSteamArtworkCache();
      return entry;
    })
    .finally(() => steamArtworkRequests.delete(id));
  steamArtworkRequests.set(id, request);
  return request;
 };

export const useSteamArtwork = (games) => {
  const appIdKey = [...new Set((games || []).map((game) => Number(game?.appId)).filter(isValidGameId))]
    .sort((left, right) => left - right)
    .join(',');
  const [artworkById, setArtworkById] = useState(getSteamArtworkCache);

  const mergedArtworkById = useMemo(() => {
    const cache = getSteamArtworkCache();
    if (!appIdKey) return artworkById;
    let changed = false;
    const next = { ...artworkById };
    for (const rawId of appIdKey.split(',')) {
      const appId = Number(rawId);
      const cached = cache[appId];
      if (isFreshSteamArtwork(cached) && cached !== next[appId]) {
        next[appId] = cached;
        changed = true;
      }
    }
    return changed ? next : artworkById;
  }, [artworkById, appIdKey]);

  useEffect(() => {
    const appIds = appIdKey ? appIdKey.split(',').map(Number) : [];
    const missing = appIds.filter((appId) => !isFreshSteamArtwork(getSteamArtworkCache()[appId]));
    if (!missing.length || !window.__TAURI_INTERNALS__) return undefined;

    let active = true;

    const commitBatchEntries = (entriesMap) => {
      if (!active || Object.keys(entriesMap).length === 0) return;
      setArtworkById((current) => ({ ...current, ...entriesMap }));
    };

    const runBatchLookup = async () => {
      const batchSize = 50;
      for (let offset = 0; offset < missing.length && active; offset += batchSize) {
        const chunk = missing.slice(offset, offset + batchSize);
        try {
          const results = await invoke('fetch_steam_artwork_links_batch', { appIds: chunk });
          const cache = getSteamArtworkCache();
          const byId = new Map((Array.isArray(results) ? results : []).map((item) => [Number(item?.appId), item]));
          const chunkUpdates = {};
          for (const appId of chunk) {
            const raw = byId.get(appId) || null;
            const hasLinks = Boolean(raw?.headerUrl || raw?.coverUrl);
            const entry = normalizeSteamArtworkEntry(appId, raw, hasLinks ? STEAM_ARTWORK_CACHE_TTL : 5 * 60 * 1000);
            cache[appId] = entry;
            chunkUpdates[appId] = entry;
          }
          saveSteamArtworkCache();
          commitBatchEntries(chunkUpdates);
        } catch {
          // Fall back to per-item appdetails resolution if batch lookup fails
          let nextIndex = 0;
          const worker = async () => {
            while (active && nextIndex < chunk.length) {
              const appId = chunk[nextIndex++];
              const entry = await fetchSteamArtworkLinks(appId);
              if (active && entry) {
                commitBatchEntries({ [appId]: entry });
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, chunk.length) }, worker));
        }
      }
    };

    runBatchLookup();
    return () => {
      active = false;
    };
  }, [appIdKey]);

  return mergedArtworkById;
};

 const steamStaticAssetUrl = (appId, filename) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${Number(appId)}/${filename}`;

 const steamArtworkCandidates = (game, mode, artworkById = {}) => {
  const appId = Number(game?.appId);
  const entry = artworkById[appId];
  if (mode === 'hero') {
    return uniqueArtworkSources([
      steamStaticAssetUrl(appId, 'library_hero.jpg'),
      entry?.headerUrl,
      steamStaticAssetUrl(appId, 'header.jpg'),
      steamStaticAssetUrl(appId, 'library_header.jpg'),
    ]);
  }
  return uniqueArtworkSources(mode === 'header'
    ? [entry?.headerUrl, steamStaticAssetUrl(appId, 'header.jpg'), steamStaticAssetUrl(appId, 'library_header.jpg')]
    : [entry?.coverUrl, steamStaticAssetUrl(appId, 'library_600x900.jpg')]);
};

 const steamArtworkUrl = (game, mode, artworkById = {}) => steamArtworkCandidates(game, mode, artworkById)[0] || '';

 const handleSteamArtworkLoad = (event) => {
  event.currentTarget.style.visibility = '';
  event.currentTarget.dataset.failedSources = '[]';
};

 const safeHref = (source) => {
  try {
    return new URL(source, document.baseURI).href;
  } catch {
    return String(source || '');
  }
};

 const handleSteamArtworkError = (event, game, mode, artworkById = {}) => {
  const image = event.currentTarget;
  let failed = [];
  try { failed = JSON.parse(image.dataset.failedSources || '[]'); } catch { failed = []; }
  const failedSources = new Set(failed);
  failedSources.add(safeHref(image.currentSrc || image.src));
  image.dataset.failedSources = JSON.stringify([...failedSources]);
  const fallback = steamArtworkCandidates(game, mode, artworkById)
    .find((source) => !failedSources.has(safeHref(source)));
  if (fallback) {
    image.src = fallback;
    return true;
  }
  image.style.visibility = 'hidden';
  return false;
};

 const ARTWORK_IMAGE_SRC_CACHE_KEY = 'deadstream:artwork-image-paths:v1';

 const ARTWORK_IMAGE_CACHE_TTL = 24 * 60 * 60 * 1000;

 const readArtworkImageSrcCache = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(ARTWORK_IMAGE_SRC_CACHE_KEY) || '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return new Map();
    const recent = Object.entries(saved)
      .filter(([, entry]) => entry?.src && Date.now() - Number(entry.cachedAt) < ARTWORK_IMAGE_CACHE_TTL)
      .sort(([, left], [, right]) => Number(right?.cachedAt) - Number(left?.cachedAt))
      .slice(0, 750);
    return new Map(recent);
  } catch {
    return new Map();
  }
};

 const artworkImageRequests = new Map();

 const artworkImageSrcCache = readArtworkImageSrcCache();

 let artworkImageCacheSaveTimer = null;

 let artworkCacheClearing = false;

 const flushArtworkImageSrcCache = () => {
  if (artworkImageCacheSaveTimer !== null) {
    window.clearTimeout(artworkImageCacheSaveTimer);
    artworkImageCacheSaveTimer = null;
  }
  try {
    const recent = [...artworkImageSrcCache.entries()]
      .sort(([, left], [, right]) => Number(right?.cachedAt) - Number(left?.cachedAt))
      .slice(0, 750);
    artworkImageSrcCache.clear();
    recent.forEach(([key, value]) => artworkImageSrcCache.set(key, value));
    window.localStorage.setItem(ARTWORK_IMAGE_SRC_CACHE_KEY, JSON.stringify(Object.fromEntries(artworkImageSrcCache)));
  } catch {
    // Disk artwork remains available even if browser storage is full.
  }
};

 const saveArtworkImageSrcCache = () => {
  if (artworkImageCacheSaveTimer !== null) return;
  artworkImageCacheSaveTimer = window.setTimeout(flushArtworkImageSrcCache, 180);
};

 const dropArtworkImageSrcCacheForGame = (appId) => {
  const prefix = `${Number(appId)}:`;
  for (const key of artworkImageSrcCache.keys()) {
    if (key.startsWith(prefix)) artworkImageSrcCache.delete(key);
  }
  for (const key of artworkImageRequests.keys()) {
    if (key.startsWith(prefix)) artworkImageRequests.delete(key);
  }
  flushArtworkImageSrcCache();
};

 const forgetArtworkImageSrcCache = (key) => {
  artworkImageSrcCache.delete(key);
  flushArtworkImageSrcCache();
};

export const removeCachedArtworkForGame = async (appId) => {
  const prefix = `${Number(appId)}:`;
  const pendingRequests = [...artworkImageRequests.entries()]
    .filter(([key]) => key.startsWith(prefix))
    .map(([, request]) => request);
  await Promise.allSettled(pendingRequests);
  const removed = await invoke('remove_artwork_cache_for_game', { appId: Number(appId) });
  dropArtworkImageSrcCacheForGame(appId);
  return removed;
};

export const clearArtworkCache = async () => {
  artworkCacheClearing = true;
  try {
    await Promise.allSettled([...artworkImageRequests.values()]);
    const removed = await invoke('clear_artwork_cache');
    steamArtworkCache = {};
    steamArtworkRequests.clear();
    artworkImageRequests.clear();
    artworkImageSrcCache.clear();
    if (artworkImageCacheSaveTimer !== null) {
      window.clearTimeout(artworkImageCacheSaveTimer);
      artworkImageCacheSaveTimer = null;
    }
    try { window.localStorage.removeItem(ARTWORK_IMAGE_SRC_CACHE_KEY); } catch { /* The disk cache is still cleared. */ }
    try { window.localStorage.removeItem(STEAM_ARTWORK_CACHE_KEY); } catch { /* The disk cache is still cleared. */ }
    return Number(removed) || 0;
  } finally {
    artworkCacheClearing = false;
  }
};

 const fetchCachedArtworkImage = (appId, kind, sourceUrl) => {
  if (artworkCacheClearing) return Promise.resolve(sourceUrl);
  const key = `${appId}:${kind}:${sourceUrl}`;
  const cached = artworkImageSrcCache.get(key);
  if (cached?.src && Date.now() - Number(cached.cachedAt) < ARTWORK_IMAGE_CACHE_TTL) return Promise.resolve(cached.src);
  if (artworkImageRequests.has(key)) return artworkImageRequests.get(key);
  const request = invoke('cache_artwork_image', {
    appId: Number(appId),
    kind,
    sourceUrl,
  })
    .then((path) => {
      const cachedUrl = `${convertFileSrc(path)}?v=${Date.now()}`;
      artworkImageSrcCache.set(key, { src: cachedUrl, cachedAt: Date.now() });
      saveArtworkImageSrcCache();
      return cachedUrl;
    })
    .finally(() => artworkImageRequests.delete(key));
  artworkImageRequests.set(key, request);
  return request;
};

 const CachedArtworkImage = ({ appId, kind, sourceUrl, cacheToDisk = true, onLoad, ...imageProps }) => {
  const imageRef = useRef(null);
  const [shouldLoad, setShouldLoad] = useState(imageProps.loading === 'eager');
  const requestKey = `${appId}:${kind}:${sourceUrl}`;
  const cachedEntry = cacheToDisk ? artworkImageSrcCache.get(requestKey) : null;
  const cachedSrc = cachedEntry?.src && Date.now() - Number(cachedEntry.cachedAt) < ARTWORK_IMAGE_CACHE_TTL
    ? cachedEntry.src
    : '';
  const loading = imageProps.loading || 'lazy';

  useEffect(() => {
    if (!sourceUrl) return undefined;
    if (loading !== 'lazy' || !('IntersectionObserver' in window)) {
      setShouldLoad(true);
      return undefined;
    }

    setShouldLoad(false);
    const image = imageRef.current;
    if (!image) {
      setShouldLoad(true);
      return undefined;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setShouldLoad(true);
        observer.disconnect();
      }
    }, { rootMargin: '600px 0px' });
    observer.observe(image);
    return () => observer.disconnect();
  }, [requestKey, sourceUrl, loading]);

  const { style, onError, ...props } = imageProps;
  const src = shouldLoad ? (cachedSrc || sourceUrl || '') : '';
  return (
    <img
      {...props}
      ref={imageRef}
      src={src || undefined}
      style={style}
      loading={loading}
      onLoad={(event) => {
        onLoad?.(event);
        const loadedSrc = event.currentTarget.currentSrc || event.currentTarget.src;
        if (
          cacheToDisk &&
          window.__TAURI_INTERNALS__ &&
          loadedSrc &&
          /^https?:\/\//i.test(loadedSrc)
        ) {
          fetchCachedArtworkImage(appId, kind, loadedSrc).catch(() => {});
        }
      }}
      onError={(event) => {
        if (cacheToDisk) forgetArtworkImageSrcCache(requestKey);
        onError?.(event);
      }}
    />
  );
};

export const SteamArtworkImage = ({ game, mode, artworkById, apiBaseUrl, className, fallbackClassName, alt, loading = 'lazy', decoding = 'async', cacheToDisk = true }) => {
  const [imageState, setImageState] = useState({ key: '', stage: 'steam' });
  const imageUrl = steamArtworkUrl(game, mode, artworkById);
  const headerUrl = steamArtworkUrl(game, 'header', artworkById);
  const apiAssetType = mode === 'cover' ? 'capsule' : mode === 'hero' ? 'hero' : 'header';
  const apiUrl = resolveMediaUrl(mediaRouteFor(apiAssetType, game.appId), apiBaseUrl);
  const apiHeaderUrl = resolveMediaUrl(mediaRouteFor('header', game.appId), apiBaseUrl);
  const imageKey = `${game.appId}:${mode}:${imageUrl}:${apiUrl}`;
  const stage = imageState.key === imageKey ? imageState.stage : 'steam';
  const setStage = (nextStage) => setImageState({ key: imageKey, stage: nextStage });

  const handleError = (event) => {
    if (stage === 'steam' && handleSteamArtworkError(event, game, mode, artworkById)) return;
    if (stage === 'steam') setStage('api');
    else if (mode === 'cover' && stage === 'api') setStage('steam-header');
    else if (mode === 'cover' && stage === 'steam-header') setStage('api-header');
    else if (mode === 'hero' && stage === 'api') setStage('api-header');
    else setStage('unavailable');
  };

  const isHeaderFallback = mode === 'cover' && (stage === 'steam-header' || stage === 'api-header');
  if (stage === 'unavailable') return <div aria-hidden="true" className={`${fallbackClassName || ''} bg-[#111]`} />;
  const isBlurredCoverFallback = mode === 'cover' && (stage === 'api' || isHeaderFallback);
  if (isBlurredCoverFallback) {
    const fallbackUrl = stage === 'api' ? apiUrl : stage === 'steam-header' ? headerUrl : apiHeaderUrl;
    const handleHeaderFallbackError = (event) => {
      event.currentTarget.style.visibility = 'hidden';
      setStage(stage === 'api' || stage === 'steam-header' ? 'api-header' : 'unavailable');
    };
    return (
      <div aria-label={alt} role="img" className={`pointer-events-none overflow-hidden bg-[#101112] ${fallbackClassName || ''}`}>
        <CachedArtworkImage key={`backdrop:${fallbackUrl}`} appId={game.appId} kind="header" sourceUrl={fallbackUrl} cacheToDisk={cacheToDisk} alt="" aria-hidden="true" loading={loading} decoding={decoding} onLoad={handleSteamArtworkLoad} onError={handleHeaderFallbackError} className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-2xl" />
        <CachedArtworkImage key={`cover:${fallbackUrl}`} appId={game.appId} kind="header" sourceUrl={fallbackUrl} cacheToDisk={cacheToDisk} alt="" aria-hidden="true" loading={loading} decoding={decoding} onLoad={handleSteamArtworkLoad} onError={handleHeaderFallbackError} className="absolute inset-0 z-[1] h-full w-full object-contain" />
      </div>
    );
  }

  const src = stage === 'api' ? apiUrl : stage === 'api-header' ? apiHeaderUrl : imageUrl;
  return <CachedArtworkImage key={`${stage}:${src}`} appId={game.appId} kind={mode} sourceUrl={src} cacheToDisk={cacheToDisk} onLoad={handleSteamArtworkLoad} onError={handleError} alt={alt} loading={loading} decoding={decoding} className={className} />;
};

export const handleGameImageError = (event, game, assetType = 'any', apiBaseUrl) => {
  const image = event.currentTarget;
  const failed = new Set((image.dataset.failedSources || "").split("|").filter(Boolean));
  failed.add(image.currentSrc || image.src);
  image.dataset.failedSources = Array.from(failed).join("|");
  const candidates = game.artworkFallbacks?.[assetType] || game.artworkFallbacks?.any || [game.fallbackPoster, game.localHeader, game.localBackground, game.localPoster, game.headerImage];
  const fallback = candidates
    .filter(Boolean)
    .map((source) => resolveMediaUrl(source, apiBaseUrl) || source)
    .find((source) => !failed.has(safeHref(source)));
  if (fallback) {
    image.src = fallback;
    return true;
  }
  image.style.visibility = "hidden";
  return false;
};
