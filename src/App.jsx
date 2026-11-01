import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Sidebar, ChevronUp, ChevronDown, Settings, Play, Square, Download, Plus, Home, Search, Library, Check, X, Minus, Copy, MoreHorizontal, Clock3, Tags, Heart, LoaderCircle } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import steamGridDbArt from './steamgriddb-art.json';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from './fluidHover.jsx';

// --- Fluid Functionalism Typography Simulation ---
// Simulating the `@/lib/type-scale` module for this single-file environment.
const typeScale = {
  default: {
    display: "text-4xl leading-tight font-bold",
    title: "text-2xl leading-snug font-bold",
    subtitle: "text-[16px] leading-snug font-bold",
    body: "text-base leading-normal font-normal",
    caption: "text-[14px] leading-tight font-medium",
    micro: "text-[12px] leading-tight font-normal",
  },
  compact: {
    display: "text-3xl leading-tight font-bold",
    title: "text-xl leading-snug font-bold",
    subtitle: "text-[15px] leading-snug font-semibold",
    body: "text-[14px] leading-normal font-normal",
    caption: "text-[13px] leading-tight font-medium",
    micro: "text-[11px] leading-tight font-normal",
  }
};

export function typeClass(role, variant = "default") {
  return typeScale[variant]?.[role] || typeScale.default[role];
}
// -------------------------------------------------

// --- Fluid Functionalism Button Simulation ---
export const Button = React.forwardRef(({
  className = "",
  variant = "primary",
  size = "default",
  loading = false,
  active = false,
  leadingIcon: LeadingIcon,
  trailingIcon: TrailingIcon,
  asChild = false,
  disabled,
  children,
  ...props
}, ref) => {
  const baseStyles = "inline-flex items-center justify-center transition-[color,background-color,border-color,transform,opacity] duration-150 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap";
  
  const variants = {
    primary: "bg-white text-black hover:bg-gray-200 active:scale-95",
    secondary: "bg-white/10 text-white hover:bg-white/20 active:scale-95",
    tertiary: "bg-transparent text-white hover:bg-white/10 active:scale-95",
    ghost: "bg-transparent text-white hover:bg-white/5 active:scale-95",
  };
  
  const sizes = {
    default: "h-9 px-4 rounded-md text-[14px] font-medium",
    compact: "h-7 px-3 rounded-md text-[13px] font-medium",
    icon: "h-9 w-9 rounded-md",
    "icon-compact": "h-7 w-7 rounded-md",
  };

  const variantClass = variants[variant] || variants.primary;
  const sizeClass = sizes[size] || sizes.default;
  const activeClass = active ? "brightness-90 scale-95" : "";

  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={`${baseStyles} ${variantClass} ${sizeClass} ${activeClass} ${className}`}
      {...props}
    >
      {loading && (
        <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-current" fill="none" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
      )}
      {!loading && LeadingIcon && <LeadingIcon size={16} strokeWidth={2.5} className="mr-2" />}
      {children}
      {!loading && TrailingIcon && <TrailingIcon size={16} strokeWidth={2.5} className="ml-2" />}
    </button>
  );
});
Button.displayName = "Button";
// ----------------------------------------------

const LibraryActionButton = ({ game, isInLibrary, onToggle, compact = false }) => {
  const [actionState, setActionState] = useState('idle');
  const timersRef = useRef({ action: null, reset: null });
  const isBusy = actionState === 'adding' || actionState === 'removing';
  const visibleState = actionState === 'idle' ? (isInLibrary ? 'in-library' : 'idle') : actionState;
  const isChecked = visibleState === 'added' || visibleState === 'in-library';

  useEffect(() => () => {
    window.clearTimeout(timersRef.current.action);
    window.clearTimeout(timersRef.current.reset);
  }, []);

  const handleClick = () => {
    if (isBusy) return;
    window.clearTimeout(timersRef.current.action);
    window.clearTimeout(timersRef.current.reset);
    const adding = !isInLibrary;
    setActionState(adding ? 'adding' : 'removing');
    timersRef.current.action = window.setTimeout(() => {
      onToggle();
      setActionState(adding ? 'added' : 'removed');
      timersRef.current.reset = window.setTimeout(() => setActionState('idle'), 1100);
    }, adding ? 380 : 300);
  };

  const accessibleLabel = visibleState === 'adding'
    ? `Adding ${game.title} to your library`
    : visibleState === 'added'
      ? `${game.title} added to your library`
      : visibleState === 'removing'
        ? `Removing ${game.title} from your library`
        : visibleState === 'removed'
          ? `${game.title} removed from your library`
          : isInLibrary
            ? `Remove ${game.title} from your library`
            : `Add ${game.title} to your library`;

  const icon = (
    <span className="library-action-icon-wrap" aria-hidden="true">
      <Plus size={17} strokeWidth={2.3} className={`library-action-icon ${visibleState === 'idle' ? 'is-visible' : ''}`} />
      <LoaderCircle size={17} strokeWidth={2.1} className={`library-action-icon ${isBusy ? 'is-visible animate-spin' : ''}`} />
      <Check size={17} strokeWidth={2.4} className={`library-action-icon ${isChecked ? 'is-visible' : ''}`} />
      <Minus size={16} strokeWidth={2.5} className={`library-action-icon ${visibleState === 'removed' ? 'is-visible' : ''}`} />
    </span>
  );

  if (compact) {
    const compactStateClass = visibleState === 'adding' || visibleState === 'removing'
      ? 'bg-[#343638]/95 text-white'
      : visibleState === 'added'
        ? 'bg-[#5c9145] text-white'
        : visibleState === 'in-library'
          ? 'bg-[#3a3c3e] text-gray-100 hover:bg-[#454749]'
          : visibleState === 'removed'
            ? 'bg-[#a94242]/95 text-white'
            : 'bg-[#242628]/85 text-gray-200 hover:bg-[#343638]/95';
    return (
      <button
        type="button"
        onClick={handleClick}
        disabled={isBusy}
        aria-label={accessibleLabel}
        aria-busy={isBusy}
        title={accessibleLabel}
        className={`absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-sm shadow-md transition-[background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-wait ${compactStateClass}`}
      >
        {icon}
        <span className="sr-only" aria-live="polite">{accessibleLabel}</span>
      </button>
    );
  }

  const bannerStateClass = visibleState === 'adding' || visibleState === 'removing'
    ? '!bg-[#343638] !text-white'
    : visibleState === 'added'
      ? '!bg-[#5c9145] !text-white'
      : visibleState === 'in-library'
        ? '!bg-[#3a3c3e] !text-white hover:!bg-[#454749]'
        : visibleState === 'removed'
          ? '!bg-[#a94242] !text-white'
          : '!bg-white !text-black hover:!bg-gray-200';
  const bannerLabel = visibleState === 'adding' ? 'Adding…'
    : visibleState === 'added' ? 'Added to Library'
      : visibleState === 'in-library' ? 'In Library'
        : visibleState === 'removing' ? 'Removing…'
          : visibleState === 'removed' ? 'Removed'
            : 'Add to Library';

  return (
    <Button
      variant="primary"
      disabled={isBusy}
      aria-label={accessibleLabel}
      aria-busy={isBusy}
      onClick={handleClick}
      className={`shadow-lg pointer-events-auto gap-2 ${bannerStateClass}`}
    >
      {icon}
      {bannerLabel}
      <span className="sr-only" aria-live="polite">{accessibleLabel}</span>
    </Button>
  );
};

const bundledGameArt = {
  1172710: { background: "/steam-games/1172710-background.webp", header: "/steam-games/1172710-header.webp", poster: "/steam-games/1172710-poster.webp", recent: "/steam-games/1172710-recent.webp" },
  1144200: { background: "/steam-games/1144200-background.webp", header: "/steam-games/1144200-header.webp", poster: "/steam-games/1144200-poster.webp", recent: "/steam-games/1144200-recent.webp" },
  4115450: { background: "/steam-games/4115450-sgdb-hero.webp", header: "/steam-games/4115450-header.webp", poster: "/steam-games/4115450-sgdb-grid.webp", recent: "/steam-games/4115450-recent.webp" },
  2417610: { background: "/steam-games/2417610-background.webp", header: "/steam-games/2417610-header.webp", poster: "/steam-games/2417610-poster.webp", recent: "/steam-games/2417610-recent.webp" },
  287700: { background: "/steam-games/287700-background.webp", header: "/steam-games/287700-header.webp", poster: "/steam-games/287700-poster.webp", recent: "/steam-games/287700-recent.webp" },
  4435490: { background: "/steam-games/4435490-background.webp", header: "/steam-games/4435490-header.webp", recent: "/steam-games/4435490-recent.webp" },
  1091500: { background: "/steam-games/1091500-background.webp", header: "/steam-games/1091500-header.webp", poster: "/steam-games/1091500-poster.webp", recent: "/steam-games/1091500-recent.webp" },
  1245620: { background: "/steam-games/1245620-background.webp", header: "/steam-games/1245620-header.webp", poster: "/steam-games/1245620-poster.webp", recent: "/steam-games/1245620-recent.webp" },
  1086940: { background: "/steam-games/1086940-background.webp", header: "/steam-games/1086940-header.webp", poster: "/steam-games/1086940-poster.webp", recent: "/steam-games/1086940-recent.webp" },
  553850: { background: "/steam-games/553850-background.webp", header: "/steam-games/553850-header.webp", poster: "/steam-games/553850-poster.webp", recent: "/steam-games/553850-recent.webp" },
  2358720: { background: "/steam-games/2358720-background.webp", header: "/steam-games/2358720-header.webp", poster: "/steam-games/2358720-poster.webp", recent: "/steam-games/2358720-recent.webp" },
  1174180: { background: "/steam-games/1174180-background.webp", header: "/steam-games/1174180-header.webp", poster: "/steam-games/1174180-poster.webp", recent: "/steam-games/1174180-recent.webp" },
};

const uniqueArtworkSources = (...sources) => [...new Set(sources.flat().filter((source) => typeof source === 'string' && source))];
const normalizeGameSearchText = (value) => String(value ?? '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

const withMediaCacheVersion = (value) => {
  if (typeof value !== 'string' || !value.includes('/api/media/')) return value;
  try {
    const isAbsolute = /^https?:\/\//i.test(value);
    const parsed = new URL(value, 'http://deadsteam.local');
    parsed.searchParams.set('v', '4');
    return isAbsolute ? parsed.href : `${parsed.pathname}${parsed.search}`;
  } catch {
    return value;
  }
};
const mediaRouteFor = (type, appId) => `/api/media/${type}/${appId}?v=4`;
const resolveMediaUrl = (value, apiBaseUrl) => {
  const url = withMediaCacheVersion(value);
  if (typeof url !== 'string' || !url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (!url.startsWith('/api/')) return url.startsWith('/') ? url : `/${url}`;
  const base = String(apiBaseUrl || 'http://127.0.0.1:3000').trim().replace(/\/$/, '');
  return `${base}${url.startsWith('/') ? url : `/${url}`}`;
};
const gameMediaUrl = (game, type, apiBaseUrl) => {
  const key = type === 'poster' ? 'capsuleUrl' : type === 'steam-poster' ? 'steamCapsuleUrl' : `${type}Url`;
  const routeType = type === 'poster' ? 'capsule' : type === 'steam-poster' ? 'steam-capsule' : type;
  return resolveMediaUrl(game.media?.[key] || mediaRouteFor(routeType, game.appId), apiBaseUrl);
};

const FALLBACK_GAMES = [
  { appId: 1144200, name: "Ready or Not", developer: "VOID Interactive", publisher: "VOID Interactive", releaseDate: "Dec 13, 2023", genres: ["Action"], playtime: "124.6 hrs", players: ["Single player", "Multiplayer", "Cooperative"], playState: ["Installed locally", "Played", "Ready to play"], features: ["Achievements", "Trading cards"], hardware: ["Full Controller Support"], description: "Lead your team through high-stakes tactical operations." },
  { appId: 4115450, name: "Phantom Blade Zero", genres: ["Action", "RPG"], playtime: "18.2 hrs", players: ["Single player"], playState: ["Installed locally", "Played"], features: ["Achievements"], hardware: ["Controller Preferred"], description: "A fast, cinematic action RPG set in a world of martial arts and mystery." },
  { appId: 2417610, name: "METAL GEAR SOLID Δ: SNAKE EATER", genres: ["Action", "Adventure"], playtime: "36.8 hrs", players: ["Single player"], playState: ["Ready to play", "Unplayed"], features: ["Achievements"], hardware: ["Full Controller Support"], description: "A remake of the origin story of Big Boss, set in a jungle survival mission." },
  { appId: 287700, name: "METAL GEAR SOLID V: THE PHANTOM PAIN", genres: ["Action", "Adventure"], playtime: "91.4 hrs", players: ["Single player", "Multiplayer"], playState: ["Installed locally", "Played", "Ready to play"], features: ["Achievements", "Trading cards"], hardware: ["Full Controller Support"], description: "A sprawling open-world stealth action game from Hideo Kojima." },
  { appId: 4435490, name: "Call of Duty®: Modern Warfare® 4", genres: ["Action"], playtime: "56.3 hrs", players: ["Single player", "Multiplayer"], playState: ["Installed locally", "Played"], features: ["Achievements"], hardware: ["Controller Preferred"], description: "A cinematic first-person shooter campaign and competitive multiplayer." },
  { appId: 1091500, name: "Cyberpunk 2077", genres: ["Action", "RPG"], playtime: "86.5 hrs", players: ["Single player"], playState: ["Installed locally", "Played", "Ready to play"], features: ["Achievements", "Trading cards"], hardware: ["Full Controller Support"], description: "An open-world action RPG set in the streets of Night City." },
  { appId: 1245620, name: "ELDEN RING", genres: ["Action", "RPG"], playtime: "130.1 hrs", players: ["Single player", "Multiplayer", "Cooperative"], playState: ["Installed locally", "Played"], features: ["Achievements", "Trading cards"], hardware: ["Controller Preferred"], description: "Explore the Lands Between in a vast dark-fantasy action RPG." },
  { appId: 1086940, name: "Baldur's Gate 3", genres: ["RPG", "Strategy"], playtime: "72.8 hrs", players: ["Single player", "Multiplayer", "Cooperative"], playState: ["Installed locally", "Played"], features: ["Achievements", "Trading cards"], hardware: ["Full Controller Support"], description: "Gather your party for a story-rich adventure in the world of Dungeons & Dragons." },
  { appId: 1172710, name: "Dune: Awakening", genres: ["Action", "Adventure", "Massively Multiplayer", "RPG"], playtime: "42.5 hrs", players: ["Multiplayer", "Cooperative"], playState: ["Installed locally", "Played", "Ready to play"], features: ["Achievements", "Trading cards"], hardware: ["Full Controller Support"], description: "Survive the vast desert world of Arrakis and shape your own path." },
  { appId: 553850, name: "HELLDIVERS 2", genres: ["Action"], playtime: "103.2 hrs", players: ["Multiplayer", "Cooperative"], playState: ["Installed locally", "Played"], features: ["Achievements", "Trading cards"], hardware: ["Controller Preferred"], description: "Join the fight for Super Earth in a cooperative third-person shooter." },
  { appId: 2358720, name: "Black Myth: Wukong", genres: ["Action", "RPG"], playtime: "38.7 hrs", players: ["Single player"], playState: ["Installed locally", "Played"], features: ["Achievements", "Trading cards"], hardware: ["Controller Preferred"], description: "An action RPG inspired by the classic Journey to the West." },
  { appId: 1174180, name: "Red Dead Redemption 2", genres: ["Action", "Adventure"], playtime: "98.7 hrs", players: ["Single player", "Multiplayer"], playState: ["Installed locally", "Played"], features: ["Achievements", "Trading cards"], hardware: ["Full Controller Support"], description: "An epic tale of life in America at the end of the Wild West era." },
];

const toGame = (game) => {
  const appId = Number(game.appId ?? game.id);
  const title = game.name ?? game.title ?? "Steam game";
  const bundledArt = bundledGameArt[appId] || {};
  const sgdbArt = steamGridDbArt[appId] || {};
  const sgdbHero = sgdbArt.hero?.path;
  const sgdbGrid = sgdbArt.grid?.path;
  const media = {
    capsuleUrl: withMediaCacheVersion(game.media?.capsuleUrl || mediaRouteFor('capsule', appId)),
    steamCapsuleUrl: withMediaCacheVersion(game.media?.steamCapsuleUrl || mediaRouteFor('steam-capsule', appId)),
    headerUrl: withMediaCacheVersion(game.media?.headerUrl || mediaRouteFor('header', appId)),
    heroUrl: withMediaCacheVersion(game.media?.heroUrl || mediaRouteFor('hero', appId)),
  };
  const bundledPosterSources = [bundledArt.poster, bundledArt.header, bundledArt.background];
  const bundledHeroSources = [bundledArt.background, bundledArt.recent, bundledArt.header];
  return {
    ...game,
    id: appId,
    appId,
    name: title,
    title,
    description: game.description || `Explore ${title}.`,
    media,
    image: media.heroUrl,
    poster: media.capsuleUrl,
    steamPoster: media.steamCapsuleUrl,
    fallbackPoster: bundledArt.poster || sgdbGrid,
    headerImage: media.headerUrl,
    libraryHeaderImage: media.headerUrl,
    libraryHeroImage: media.heroUrl,
    localBackground: media.heroUrl,
    localHeader: media.headerUrl,
    localPoster: media.capsuleUrl,
    localRecent: media.headerUrl,
    steamGridDbHero: sgdbHero,
    steamGridDbGrid: sgdbGrid,
    artworkFallbacks: {
      poster: uniqueArtworkSources(
        media.capsuleUrl,
        media.steamCapsuleUrl,
        media.headerUrl,
        media.heroUrl,
        bundledPosterSources,
        sgdbGrid,
      ),
      'steam-poster': uniqueArtworkSources(
        media.steamCapsuleUrl,
        media.headerUrl,
        media.heroUrl,
        bundledPosterSources,
        sgdbGrid,
      ),
      header: uniqueArtworkSources(
        media.headerUrl,
        media.heroUrl,
        media.capsuleUrl,
        bundledArt.header,
        bundledArt.recent,
        bundledArt.background,
        sgdbHero,
      ),
      hero: uniqueArtworkSources(
        media.heroUrl,
        media.headerUrl,
        media.capsuleUrl,
        media.steamCapsuleUrl,
        sgdbHero,
        bundledHeroSources,
      ),
      any: uniqueArtworkSources(
        media.heroUrl,
        media.headerUrl,
        media.capsuleUrl,
        media.steamCapsuleUrl,
        sgdbHero,
        sgdbGrid,
        bundledHeroSources,
        bundledPosterSources,
      ),
    },
    genres: game.genres || [],
  };
};

const handleGameImageError = (event, game, assetType = 'any', apiBaseUrl) => {
  const image = event.currentTarget;
  const failed = new Set((image.dataset.failedSources || "").split("|").filter(Boolean));
  failed.add(image.currentSrc || image.src);
  image.dataset.failedSources = Array.from(failed).join("|");
  const candidates = game.artworkFallbacks?.[assetType] || game.artworkFallbacks?.any || [game.fallbackPoster, game.localHeader, game.localBackground, game.localPoster, game.headerImage];
  const fallback = candidates
    .filter(Boolean)
    .map((source) => resolveMediaUrl(source, apiBaseUrl) || source)
    .find((source) => !failed.has(new URL(source, document.baseURI).href));
  if (fallback) {
    image.src = fallback;
    return;
  }
  image.style.visibility = "hidden";
};

const REAL_GAME_FALLBACK = FALLBACK_GAMES.map(toGame);
const DEADSTEAM_NEWS_ITEMS = [
  { ...REAL_GAME_FALLBACK.find((game) => game.appId === 1172710), id: "dune-added", game: "Dune: Awakening", title: "Added to your library", category: "COLLECTION UPDATE" },
  { ...REAL_GAME_FALLBACK.find((game) => game.appId === 1144200), id: "ready-added", game: "Ready or Not", title: "Ready to launch from your collection", category: "LIBRARY UPDATE" },
  { ...REAL_GAME_FALLBACK.find((game) => game.appId === 287700), id: "metal-gear-added", game: "METAL GEAR SOLID V: THE PHANTOM PAIN", title: "Added to your library", category: "NEW ARRIVAL" },
];
const KNOWN_GAME_IDS = new Set(FALLBACK_GAMES.map((game) => game.appId));
const isValidGameId = (appId) => Number.isSafeInteger(Number(appId)) && Number(appId) > 0;
const loadAdditionalGames = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadsteam:additional-games') || '[]');
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((game) => isValidGameId(game?.appId) && !KNOWN_GAME_IDS.has(Number(game.appId)) && typeof game.name === 'string' && game.name.trim())
      .slice(0, 250)
      .map((game) => toGame({ appId: Number(game.appId), name: game.name.trim().slice(0, 120) }));
  } catch {
    return [];
  }
};
const loadBackendApiUrl = () => {
  try {
    const stored = window.localStorage.getItem('deadsteam:backend-api-url')?.trim().replace(/\/$/, '');
    if (stored && /^https?:\/\//i.test(stored)) return stored;
  } catch {
    // Use the local backend default if preferences are unavailable.
  }
  return 'http://127.0.0.1:3000';
};
const HOME_HERO_CACHE_KEY = 'deadsteam:home-hero-manifest';
const loadCachedHomeHeroes = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(HOME_HERO_CACHE_KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter((game) => isValidGameId(game?.appId) && typeof game.name === 'string' && typeof game.description === 'string');
  } catch {
    return [];
  }
};
const loadBooleanPreference = (key, fallback = false) => {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : stored === 'true';
  } catch {
    return fallback;
  }
};
const loadStartupPage = () => {
  try {
    const stored = window.localStorage.getItem('deadsteam:startup-page');
    return ['home', 'search', 'library'].includes(stored) ? stored : 'home';
  } catch {
    return 'home';
  }
};
const loadLibraryGameIds = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadsteam:library') || 'null');
    if (Array.isArray(saved)) {
      return new Set(saved.map(Number).filter(isValidGameId));
    }
  } catch {
    // Keep the default collection available if local storage is unavailable or malformed.
  }
  return new Set([1144200]);
};

const loadFavoriteGameIds = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadsteam:favorites') || 'null');
    if (Array.isArray(saved)) {
      return new Set(saved.map(Number).filter(isValidGameId));
    }
  } catch {
    // Keep the default favorite available if local storage is unavailable or malformed.
  }
  return new Set([1144200]);
};

const loadInstalledGameIds = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadsteam:installed-games') || '[]');
    return Array.isArray(saved) ? new Set(saved.map(Number).filter(isValidGameId)) : new Set();
  } catch {
    return new Set();
  }
};

const loadLastPlayedAt = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadsteam:last-played') || '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      return Object.fromEntries(
        Object.entries(saved).filter(([appId, timestamp]) => isValidGameId(appId) && Number.isFinite(Number(timestamp))),
      );
    }
  } catch {
    // Last-played labels are optional; empty state is used if storage is unavailable.
  }
  return {};
};

const formatLastPlayed = (timestamp) => {
  if (!timestamp) return 'Not recorded';
  const playedOn = new Date(Number(timestamp));
  if (Number.isNaN(playedOn.getTime())) return 'Not recorded';
  const today = new Date();
  if (playedOn.toDateString() === today.toDateString()) return 'Today';
  return playedOn.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const useOverlayScrollbar = (scrollRef) => {
  const trackRef = useRef(null);
  const thumbRef = useRef(null);
  const metricsRef = useRef({ hasOverflow: false, thumbHeight: 0 });

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;

    let hideTimer;
    let measureFrame = 0;
    let resizeMeasureTimer;
    let isScrolling = false;
    const updateVisibility = () => {
      if (!trackRef.current || !thumbRef.current) return;
      const visible = isScrolling && metricsRef.current.hasOverflow;
      trackRef.current.style.opacity = visible ? '1' : '0';
      thumbRef.current.style.pointerEvents = visible ? 'auto' : 'none';
    };
    const measure = () => {
      const viewportHeight = element.clientHeight;
      const maxScroll = Math.max(0, element.scrollHeight - viewportHeight);
      const thumbHeight = maxScroll > 0
        ? Math.min(viewportHeight, Math.max(28, (viewportHeight * viewportHeight) / element.scrollHeight))
        : viewportHeight;
      const travel = Math.max(0, viewportHeight - thumbHeight);
      const thumbTop = maxScroll > 0 ? (element.scrollTop / maxScroll) * travel : 0;
      metricsRef.current = { hasOverflow: maxScroll > 1, thumbHeight };
      if (thumbRef.current) {
        thumbRef.current.style.height = `${thumbHeight}px`;
        thumbRef.current.style.transform = `translateY(${thumbTop}px)`;
      }
      updateVisibility();
    };
    const scheduleMeasure = () => {
      if (measureFrame) return;
      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = 0;
        measure();
      });
    };
    const scheduleResizeMeasure = () => {
      window.clearTimeout(resizeMeasureTimer);
      resizeMeasureTimer = window.setTimeout(scheduleMeasure, 100);
    };
    const onScroll = () => {
      scheduleMeasure();
      isScrolling = true;
      updateVisibility();
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        isScrolling = false;
        updateVisibility();
      }, 650);
    };

    element.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", scheduleResizeMeasure, { passive: true });
    const resizeObserver = new ResizeObserver(scheduleResizeMeasure);
    resizeObserver.observe(element);
    if (element.firstElementChild) resizeObserver.observe(element.firstElementChild);
    scheduleMeasure();

    return () => {
      element.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", scheduleResizeMeasure);
      resizeObserver.disconnect();
      window.clearTimeout(hideTimer);
      window.clearTimeout(resizeMeasureTimer);
      window.cancelAnimationFrame(measureFrame);
    };
  }, [scrollRef]);

  const onThumbPointerDown = (event) => {
    const element = scrollRef.current;
    const { hasOverflow, thumbHeight } = metricsRef.current;
    if (!element || !hasOverflow || thumbHeight >= element.clientHeight) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startScrollTop = element.scrollTop;
    const travel = element.clientHeight - thumbHeight;
    const maxScroll = element.scrollHeight - element.clientHeight;
    const onPointerMove = (pointerEvent) => {
      if (travel > 0) element.scrollTop = startScrollTop + ((pointerEvent.clientY - startY) / travel) * maxScroll;
    };
    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, { once: true });
    window.addEventListener("pointercancel", onPointerUp, { once: true });
  };

  return { trackRef, thumbRef, onThumbPointerDown };
};

const OverlayScrollbar = ({ trackRef, thumbRef, onThumbPointerDown }) => (
  <div
    ref={trackRef}
    aria-hidden="true"
    className="pointer-events-none absolute inset-y-0 right-0 z-30 w-3 opacity-0 transition-opacity duration-150"
  >
    <div
      ref={thumbRef}
      onPointerDown={onThumbPointerDown}
      className="pointer-events-none absolute right-[3px] w-[4px] rounded-full bg-white/40 hover:bg-white/70 cursor-grab active:cursor-grabbing"
      style={{ height: 0, transform: "translateY(0)", touchAction: "none" }}
    />
  </div>
);

const normalizeApiGameItems = (items, localGames = []) => {
  const localGamesById = new Map(localGames.map((game) => [game.appId, game]));
  return items.flatMap((item) => {
    const appId = Number(item?.appId ?? item?.appid ?? item?.id);
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!isValidGameId(appId) || !name) return [];
    const localGame = localGamesById.get(appId);
    return [toGame({
      ...(localGame || {}),
      ...item,
      appId,
      id: appId,
      name: name.slice(0, 120),
      media: item.media || localGame?.media,
    })];
  });
};

const SearchView = ({ featuredGames, localAdditionalGames = [], libraryGameIds, onToggleLibrary, backendApiUrl, sidebarInset = false }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const [searchQuery, setSearchQuery] = useState("");
  const [remoteGames, setRemoteGames] = useState([]);
  const [apiCatalogItems, setApiCatalogItems] = useState(null);
  const [catalogLoadStatus, setCatalogLoadStatus] = useState('loading');
  const [catalogStatus, setCatalogStatus] = useState('idle');

  useEffect(() => {
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
    setApiCatalogItems(null);
    setCatalogLoadStatus('loading');
    let requestController = null;
    const loadCatalog = () => {
      requestController?.abort();
      const controller = new AbortController();
      requestController = controller;
      fetch(`${baseUrl}/api/search`, {
        signal: controller.signal,
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
        .then((response) => {
          if (!response.ok) throw new Error(`Game catalog returned ${response.status}`);
          return response.json();
        })
        .then((payload) => {
          if (payload?.success !== true || !Array.isArray(payload.results)) throw new Error('Game catalog returned an invalid response');
          if (!controller.signal.aborted) {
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
      if (document.visibilityState !== 'hidden') loadCatalog();
    };
    loadCatalog();
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      requestController?.abort();
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [backendApiUrl]);

  const apiCatalogGames = useMemo(
    () => Array.isArray(apiCatalogItems) ? normalizeApiGameItems(apiCatalogItems, featuredGames) : [],
    [apiCatalogItems, featuredGames],
  );

  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length < 2) {
      setRemoteGames([]);
      setCatalogStatus('idle');
      return undefined;
    }

    const controller = new AbortController();
    setCatalogStatus('loading');
    const timer = window.setTimeout(async () => {
      try {
        const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
        const response = await fetch(`${baseUrl}/api/search?name=${encodeURIComponent(query)}`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`Search service returned ${response.status}`);
        const payload = await response.json();
        if (payload?.success !== true || !Array.isArray(payload.results)) throw new Error('Search service returned an invalid response');

        const normalizedGames = payload.results.flatMap((item) => {
          const appId = Number(item?.appId ?? item?.appid ?? item?.id);
          const name = typeof item?.name === 'string' ? item.name.trim() : '';
          if (!isValidGameId(appId) || !name) return [];
          return [toGame({
            appId,
            name: name.slice(0, 120),
            media: item.media,
          })];
        });
        if (!controller.signal.aborted) {
          setRemoteGames(normalizedGames);
          setCatalogStatus('ready');
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setRemoteGames([]);
        setCatalogStatus('offline');
      }
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, backendApiUrl]);

  // The default view is the curated API JSON only. Saved additions and live
  // provider results join the list only after the user starts searching.
  const results = useMemo(() => {
    const normalizedQuery = normalizeGameSearchText(searchQuery);
    const primaryCatalog = apiCatalogGames;
    const catalogIds = new Set(primaryCatalog.map((game) => game.appId));
    const localOnlyGames = normalizedQuery
      ? localAdditionalGames.filter((game) => !catalogIds.has(game.appId))
      : [];
    const uniqueGames = new Map();
    [...primaryCatalog, ...localOnlyGames, ...(normalizedQuery ? remoteGames : [])].forEach((game) => {
      if (!uniqueGames.has(game.appId)) uniqueGames.set(game.appId, game);
    });
    return [...uniqueGames.values()].filter((game) => {
      const searchableText = normalizeGameSearchText([game.title, game.description, ...game.genres].join(" "));
      const matchesQuery = !normalizedQuery || searchableText.includes(normalizedQuery);
      return matchesQuery;
    });
  }, [apiCatalogGames, featuredGames, localAdditionalGames, remoteGames, searchQuery]);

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
              {results.map(game => {
                const isInLibrary = libraryGameIds.has(game.appId);
                return (
                <article
                  key={game.id}
                  className="flex flex-col group text-left"
                >
                  <div className="relative aspect-[2/3] rounded-sm overflow-hidden mb-3 bg-[#111] shadow-xl">
                    <img
                      src={gameMediaUrl(game, 'poster', backendApiUrl)}
                      onError={(event) => handleGameImageError(event, game, 'poster', backendApiUrl)}
                      alt={game.title}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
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
              <p className="mt-2 text-gray-600">Reconnect to the DeadSteam API to load the curated game list.</p>
            </div>
          )}

          {results.length === 0 && searchQuery.trim() && searchQuery.trim().length >= 2 && catalogStatus === 'loading' && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>Searching…</p>
            </div>
          )}

          {results.length === 0 && searchQuery.trim() && catalogStatus !== 'loading' && (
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

const HomeView = ({ featuredGames, newsItems, runningGameIds, onToggleRunning, libraryGameIds, onToggleLibrary, backendApiUrl, sidebarInset = false, autoRotate = true }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isRecentOpen, setIsRecentOpen] = useState(true);
  const [isNewsOpen, setIsNewsOpen] = useState(true);
  const [activeRecentGame, setActiveRecentGame] = useState(1144200);
  const [heroManifest, setHeroManifest] = useState(loadCachedHomeHeroes);
  const pageScrollRef = useRef(null);
  const carouselRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const recentGames = featuredGames.slice(0, 6);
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
    if (!autoRotate || bannerGames.length < 2) return undefined;
    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % bannerGames.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRotate, bannerGames.length]);

  useEffect(() => {
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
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
            try { window.localStorage.setItem(HOME_HERO_CACHE_KEY, JSON.stringify(heroes)); } catch { /* Keep the fresh list for this session. */ }
          }
        })
        .catch(() => {
          // Continue showing the last manifest cached by the app.
        });
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'hidden') loadHeroes();
    };
    loadHeroes();
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      requestController?.abort();
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [backendApiUrl]);

  useEffect(() => {
    if (!featuredGames.some((game) => game.id === activeRecentGame)) {
      setActiveRecentGame(featuredGames[0]?.id ?? null);
    }
    if (currentIndex >= bannerGames.length) setCurrentIndex(0);
  }, [featuredGames, activeRecentGame, currentIndex, bannerGames.length]);


  return (
    <div className="relative w-full h-full overflow-hidden">
      <div ref={pageScrollRef} className="w-full h-full flex flex-col overflow-y-auto overscroll-y-none pb-10">
      {/* Featured Games Banner */}
      <div className="relative w-full h-[clamp(360px,75vh,760px)] flex-shrink-0 overflow-hidden">
        {bannerGames.map((game, index) => (
          <div
            key={game.id}
            className={`absolute inset-0 transition-opacity duration-300 ${
              index === currentIndex ? 'opacity-100' : 'opacity-0 pointer-events-none'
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
              <h1 className={`${typeClass('display')} text-white drop-shadow-lg tracking-tight`}>
                {game.title}
              </h1>
              <p className={`${typeClass('body')} text-gray-300 drop-shadow-md mb-2`}>
                {game.description}
              </p>
              
              <div className="flex items-center gap-4 mt-2">
                <LibraryActionButton
                  game={game}
                  isInLibrary={libraryGameIds.has(game.appId)}
                  onToggle={() => onToggleLibrary(game.appId)}
                />
              </div>
            </div>
          </div>
        ))}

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
      <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', paddingLeft: '1rem' } : undefined} className="px-4 mt-8 sm:px-6 sm:mt-10 lg:px-10">
        {/* Header Row */}
        <div className="flex items-center gap-2 mb-2">
          <h2 
            onClick={() => setIsRecentOpen(!isRecentOpen)}
            className={`${typeClass('title')} text-white flex items-center gap-1 cursor-pointer hover:text-gray-200 transition-colors select-none`}
          >
            Recent Games <ChevronDown size={20} className={`text-gray-400 mt-1 transition-transform duration-200 ease-out ${!isRecentOpen ? '-rotate-90' : ''}`} />
          </h2>
          <div className="flex-1 h-px bg-white/10 mx-2"></div>
          <div className="flex items-center gap-1">
            <button onClick={() => handleScroll('left')} className="p-1 text-gray-500 hover:text-white hover:bg-white/10 rounded transition-colors">
              <ChevronLeft size={20} />
            </button>
            <button onClick={() => handleScroll('right')} className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors">
              <ChevronRight size={20} />
            </button>
          </div>
        </div>
        
        {/* Collapsible Content */}
        <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${isRecentOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
          <div className="overflow-hidden">
            <div className={`${typeClass('caption')} text-gray-500 mb-4 mt-2`}>5 hours of playtime today</div>
            {/* Horizontal Games Row */}
            <div 
              ref={carouselRef}
              className="flex gap-4 overflow-x-auto pb-6 pt-4 px-10 -mx-10 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden after:content-[''] after:w-px after:flex-shrink-0"
            >
              {recentGames.map((game) => {
                const isActive = game.id === activeRecentGame;

                return (
                  <div 
                    key={game.id} 
                    onClick={() => {
                      if (!isActive) setActiveRecentGame(game.id);
                    }}
              className={`flex-shrink-0 h-[225px] flex flex-col group cursor-pointer rounded-sm overflow-hidden bg-[#111] relative shadow-lg transition-[width,transform,box-shadow] duration-200 ease-out ${isActive ? 'w-[min(360px,calc(100vw-120px))]' : 'w-[150px]'}`}
                  >
                    {/* Background Image */}
      <img
                      src={gameMediaUrl(game, isActive ? 'header' : 'steam-poster', backendApiUrl)}
                      onError={(event) => handleGameImageError(event, game, isActive ? 'header' : 'steam-poster', backendApiUrl)}
                      alt={game.title} 
                      loading="lazy"
                      decoding="async"
                      className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-200 ease-out" 
                    />

                    <div aria-hidden="true" className="frosted-fade recent-frosted-fade" />
                    
                    {/* Active State Overlay (Frosted Glass & Controls) */}
                    <div className={`absolute inset-0 flex flex-col justify-end transition-opacity duration-200 ${isActive ? 'opacity-100 z-20' : 'opacity-0 z-0 pointer-events-none'}`}>
                      <div className="relative z-10 p-4 flex items-center justify-between gap-3">
                        <div className="flex flex-col overflow-hidden">
                          <span className={`${typeClass('caption')} text-white font-medium truncate mb-0.5 drop-shadow-md`}>{game.title}</span>
                          {runningGameIds.has(game.appId) ? (
                            <span className={`${typeClass('micro')} text-[#98E650] font-semibold drop-shadow-md`}>Running</span>
                          ) : (
                            <span className={`${typeClass('micro')} text-gray-300 drop-shadow-md`}>Total: {game.playtime}</span>
                          )}
                        </div>
                        <button 
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleRunning(game.appId);
                          }}
                          aria-label={runningGameIds.has(game.appId) ? `Stop ${game.title}` : `Start ${game.title}`}
                          className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 transition-[color,background-color,transform] duration-150 shadow-md ${runningGameIds.has(game.appId) ? 'bg-red-500/90 hover:bg-red-500 hover:scale-105 text-white' : 'bg-white/10 hover:bg-white/10 hover:scale-105 text-white'}`}
                        >
                          {runningGameIds.has(game.appId) ? <Square size={16} fill="currentColor" strokeWidth={0} /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
                        </button>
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

      {/* DeadSteam News Section */}
      <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', paddingLeft: '1rem' } : undefined} className="px-4 mt-10 pb-8 sm:px-6 sm:mt-12 sm:pb-10 lg:px-10">
        {/* Header Row */}
        <div className="flex items-center gap-2 mb-2">
          <h2 
            onClick={() => setIsNewsOpen(!isNewsOpen)}
            className={`${typeClass('title')} text-white flex items-center gap-1 cursor-pointer hover:text-gray-200 transition-colors select-none`}
          >
            DeadSteam News
            <button onClick={(e) => e.stopPropagation()} className="text-gray-400 hover:text-white transition-colors mt-0.5 ml-1">
              <Settings size={18} />
            </button>
            <ChevronDown size={20} className={`text-gray-400 mt-1 transition-transform duration-200 ease-out ${!isNewsOpen ? '-rotate-90' : ''}`} />
          </h2>
          <div className="flex-1 h-px bg-white/10 mx-2"></div>
        </div>
        
        {/* Collapsible Content */}
        <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${isNewsOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
          <div className="overflow-hidden">
            {/* Subheader */}
            <div className={`${typeClass('caption')} text-gray-500 mb-4 mt-2`}>Library additions and updates</div>

            {/* App News Grid */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 xl:gap-6">
              {newsItems.map((item) => (
                <div key={item.id} className="flex flex-col group bg-[#111] rounded-sm overflow-hidden shadow-lg">
                  {/* News Image Thumbnail */}
                  <div className="relative aspect-[16/9] overflow-hidden bg-black">
                    <img 
                      src={gameMediaUrl(item, 'header', backendApiUrl)}
                      onError={(event) => handleGameImageError(event, item, 'header', backendApiUrl)}
                      loading="lazy"
                      decoding="async"
                      alt={item.title} 
                      className="w-full h-full object-cover group-hover:scale-105 transition-[transform,opacity] duration-200 ease-out opacity-90 group-hover:opacity-100" 
                    />
                    
                    {/* Category Badge */}
                    <div className="absolute top-3 left-3 px-2.5 py-1 bg-black/70 rounded-sm">
                      <span className={`${typeClass('micro')} text-white font-medium tracking-wide`}>
                        {item.category}
                      </span>
                    </div>
                  </div>
                  
                  {/* Text Content */}
                  <div className="p-4 flex flex-col gap-1 border-t border-white/5 relative">
                    <span className={`${typeClass('caption')} text-white font-semibold uppercase tracking-wider`}>
                      {item.game}
                    </span>
                    <span className={`${typeClass('body')} text-gray-200 font-medium group-hover:text-white transition-colors leading-snug line-clamp-2`}>
                      {item.title}
                    </span>
                  </div>
                </div>
              ))}
              {newsItems.length === 0 && <p className="text-sm text-gray-500">DeadSteam news will appear here.</p>}
            </div>
          </div>
        </div>
      </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};

const SidebarNavigation = ({ activeTab, setActiveTab, sidebarCollapsed }) => {
  const navRef = useRef(null);
  const homeRef = useRef(null);
  const searchRef = useRef(null);
  const downloadsRef = useRef(null);
  const libRef = useRef(null);
  const hover = useFluidHover(navRef, { skipIndex: activeTab === 'home' ? 0 : activeTab === 'search' ? 1 : activeTab === 'downloads' ? 2 : activeTab === 'library' ? 3 : null });

  useRegisterFluidHoverItem(hover.registerItem, 0, homeRef);
  useRegisterFluidHoverItem(hover.registerItem, 1, searchRef);
  useRegisterFluidHoverItem(hover.registerItem, 2, downloadsRef);
  useRegisterFluidHoverItem(hover.registerItem, 3, libRef);

  return (
    <div ref={navRef} {...hover.handlers} className="px-3 space-y-0.5 relative">
      <FluidHoverHighlight hover={hover} insetY={3} className="rounded-lg bg-white/10" />
      <button
        ref={homeRef}
        onClick={() => { setActiveTab('home'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'home' ? hover.handlers.onMouseLeave() : hover.setHovered(0)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'home' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'home' && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Home className={`relative z-10 w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'home' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Home</span>}
      </button>
      <button
        ref={searchRef}
        onClick={() => { setActiveTab('search'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'search' ? hover.handlers.onMouseLeave() : hover.setHovered(1)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'search' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'search' && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Search className={`relative z-10 w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'search' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Search</span>}
      </button>
      <button
        ref={downloadsRef}
        onClick={() => { setActiveTab('downloads'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'downloads' ? hover.handlers.onMouseLeave() : hover.setHovered(2)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'downloads' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'downloads' && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Download className={`relative z-10 h-[18px] w-[18px] flex-shrink-0 transition-colors ${activeTab === 'downloads' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass('caption')} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Downloads</span>}
      </button>
      <button
        ref={libRef}
        onClick={() => { setActiveTab('library'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'library' ? hover.handlers.onMouseLeave() : hover.setHovered(3)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'library' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'library' && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Library className={`relative z-10 w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'library' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Library</span>}
      </button>
    </div>
  );
};

const DownloadsView = ({ sidebarInset = false }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="h-full overflow-y-auto overscroll-y-none px-4 pb-10 pt-14 sm:px-6 sm:pb-12 sm:pt-16 lg:px-12">
        <div className="mx-auto max-w-[1400px]">
          <div className="border-b border-white/10 pb-6">
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-gray-400">Library</p>
            <h1 className={`${typeClass('display')} text-white`}>Downloads</h1>
            <p className="mt-2 text-sm text-gray-400">View game installation activity.</p>
          </div>
          <section className="mt-8 flex min-h-[320px] flex-col items-center justify-center rounded-md border border-white/[0.07] bg-white/[0.02] px-6 text-center">
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-white/[0.06] text-gray-300">
              <Download size={25} strokeWidth={1.7} />
            </div>
            <h2 className={`${typeClass('title')} text-white`}>No active downloads</h2>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-gray-400">Download activity will appear here when game installs are connected.</p>
          </section>
        </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};

const LibraryMenuRow = ({ action, index, registerItem, onSelect }) => {
  const rowRef = useRef(null);
  useRegisterFluidHoverItem(registerItem, index, rowRef);
  const Icon = action.icon;

  return (
    <button
      ref={rowRef}
      type="button"
      onClick={() => onSelect?.(action)}
      className={`relative z-10 flex min-h-9 w-full cursor-pointer items-center gap-2.5 px-4 py-2 text-left text-[13px] leading-5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-white/70 ${action.danger ? 'text-[#ff777c] hover:text-[#ff9296]' : 'text-gray-200 hover:text-white'}`}
    >
      {Icon && <Icon size={15} fill={action.filled ? 'currentColor' : 'none'} className="flex-shrink-0" />}
      <span className="min-w-0 break-words">{action.label}</span>
    </button>
  );
};

const LibraryMenuGroup = ({ actions, onSelect }) => {
  const listRef = useRef(null);
  const hover = useFluidHover(listRef, { axis: 'y' });

  return (
    <div ref={listRef} {...hover.handlers} className="relative py-0.5">
      <FluidHoverHighlight hover={hover} insetX={8} insetY={2} className="rounded-lg bg-white/[0.09]" />
      {actions.map((action, index) => <LibraryMenuRow key={action.id} action={action} index={index} registerItem={hover.registerItem} onSelect={onSelect} />)}
    </div>
  );
};

const ManageGameWindow = ({ game, backendApiUrl }) => {
  const [section, setSection] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('section');
    return requested === 'updates' ? 'updates' : 'general';
  });
  const updateKey = `deadsteam:auto-update:${game.appId}`;
  const [autoUpdate, setAutoUpdate] = useState(() => loadBooleanPreference(updateKey, true));
  const [overlayEnabled, setOverlayEnabled] = useState(() => loadBooleanPreference(`deadsteam:overlay:${game.appId}`, true));
  const [cloudSavesEnabled, setCloudSavesEnabled] = useState(() => loadBooleanPreference(`deadsteam:cloud-saves:${game.appId}`, true));
  const [isMaximized, setIsMaximized] = useState(false);
  const [launchOptions, setLaunchOptions] = useState(() => {
    try { return window.localStorage.getItem(`deadsteam:launch-options:${game.appId}`) || ''; }
    catch { return ''; }
  });
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let active = true;
    let unlisten;
    appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); }).catch(() => {});
    appWindow.onResized(() => {
      appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); }).catch(() => {});
    }).then((dispose) => {
      if (active) unlisten = dispose;
      else dispose();
    }).catch(() => {});
    return () => { active = false; unlisten?.(); };
  }, []);

  const persistBoolean = (key, setter, enabled) => {
    setter(enabled);
    try { window.localStorage.setItem(key, String(enabled)); } catch { /* Keep the setting available for this session. */ }
  };
  const saveLaunchOptions = () => {
    try { window.localStorage.setItem(`deadsteam:launch-options:${game.appId}`, launchOptions); }
    catch { /* Keep the text available for this session. */ }
  };
  const toggleMaximize = async () => {
    try {
      const appWindow = getCurrentWindow();
      await appWindow.toggleMaximize();
      setIsMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.error('Unable to toggle properties window state:', error);
    }
  };

  const navItems = [
    { id: 'general', label: 'General' },
    { id: 'updates', label: 'Updates' },
  ];
  const sectionTitle = navItems.find((item) => item.id === section)?.label || 'General';
  const backgroundImage = gameMediaUrl(game, 'hero', backendApiUrl);

  return (
    <main className="manage-game-window relative flex h-screen w-screen items-center justify-center overflow-hidden rounded-[16px] bg-[#161616] text-gray-200">
      <img src={backgroundImage} onError={(event) => handleGameImageError(event, game, 'hero', backendApiUrl)} alt="" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-70 blur-2xl" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[#161616]/40 backdrop-blur-[3px]" />
      <div data-tauri-drag-region aria-hidden="true" className="absolute inset-x-0 top-0 z-20 h-10 cursor-move" />
      <div className="absolute right-0 top-0 z-30 flex h-10 items-center">
        <button type="button" onClick={() => getCurrentWindow().minimize()} aria-label="Minimize" className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white"><Minus size={15} strokeWidth={1.8} /></button>
        <button type="button" onClick={toggleMaximize} aria-label={isMaximized ? 'Restore' : 'Maximize'} className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white">{isMaximized ? <Copy size={14} strokeWidth={1.8} /> : <Square size={14} strokeWidth={1.8} />}</button>
        <button type="button" onClick={() => getCurrentWindow().close()} aria-label="Close" className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-red-500 hover:text-white"><X size={15} strokeWidth={1.8} /></button>
      </div>
      <section className="relative z-10 grid h-full w-full min-h-0 grid-cols-1 overflow-hidden rounded-[16px] bg-[#161616] sm:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="min-h-0 overflow-y-auto bg-[#2F3030] px-4 pb-5 pt-8 sm:px-4 sm:pt-9" aria-label="Game properties sidebar">
          <h1 className="mb-7 break-words px-3 text-xl font-bold leading-tight text-white">{game.title}</h1>
          <nav aria-label="Game properties sections" className="flex gap-1 sm:flex-col">
            {navItems.map(({ id, label }) => (
              <button key={id} type="button" aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)} className={`flex min-h-10 flex-1 items-center rounded-md px-4 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:flex-none ${section === id ? 'bg-white/[0.12] text-white' : 'text-gray-400 hover:bg-white/[0.06] hover:text-gray-200'}`}>
                {label}
              </button>
            ))}
          </nav>
        </aside>

        <section className="relative flex min-h-0 flex-col overflow-hidden bg-[#161616]">
          <header className="relative flex h-[82px] flex-shrink-0 items-center px-6 pr-16 sm:px-10 sm:pr-20">
            <h2 className="pointer-events-none relative z-10 text-2xl font-bold text-white">{sectionTitle}</h2>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 sm:px-10">
            {section === 'general' && (
              <div className="max-w-[680px]">
                <div className="space-y-5">
                  <label className="flex cursor-pointer items-center gap-3 text-[15px] text-gray-300">
                    <input type="checkbox" checked={overlayEnabled} onChange={(event) => persistBoolean(`deadsteam:overlay:${game.appId}`, setOverlayEnabled, event.target.checked)} className="h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70" />
                    <span>Enable the DeadSteam Overlay while in-game</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-3 text-[15px] text-gray-300">
                    <input type="checkbox" checked={cloudSavesEnabled} onChange={(event) => persistBoolean(`deadsteam:cloud-saves:${game.appId}`, setCloudSavesEnabled, event.target.checked)} className="h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70" />
                    <span>Keep game saves in the DeadSteam Cloud</span>
                  </label>
                </div>

                <div className="my-7 h-px w-full bg-white/[0.08]" />
                <label className="block">
                  <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">Launch Options</span>
                  <span className="mt-3 block text-sm leading-relaxed text-gray-500">Advanced users may choose to enter modifications to their launch options.</span>
                  <input type="text" value={launchOptions} onChange={(event) => setLaunchOptions(event.target.value)} onBlur={saveLaunchOptions} placeholder="e.g. -novid -console" aria-label={`${game.title} launch options`} className="mt-4 h-[54px] w-full rounded-lg border border-white/[0.1] bg-black/45 px-3 text-[15px] text-gray-200 outline-none transition-colors placeholder:text-gray-500 focus:border-white/25 focus:ring-1 focus:ring-white/20" />
                </label>
              </div>
            )}

            {section === 'updates' && (
              <div className="max-w-[680px]">
                <p className="text-sm text-gray-400">Choose how this game should receive updates.</p>
                <label className="mt-6 flex cursor-pointer items-start gap-3 text-[15px] text-gray-300">
                  <input type="checkbox" checked={autoUpdate} onChange={(event) => persistBoolean(updateKey, setAutoUpdate, event.target.checked)} className="mt-0.5 h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70" />
                  <span>Keep this game updated<span className="mt-1 block text-sm text-gray-500">Automatically keep the game up to date when update support is available.</span></span>
                </label>
              </div>
            )}

          </div>
        </section>
      </section>
    </main>
  );
};

const LibrarySearchBar = ({ value, onChange }) => {
  return (
    <div className="ml-auto w-full max-w-[13.5rem]">
      <div
        className="flex h-9 items-center gap-2 rounded-full bg-white/[0.11] px-3 text-gray-400 backdrop-blur-md focus-within:ring-1 focus-within:ring-white/20"
      >
        <Search size={15} className="flex-shrink-0" aria-hidden="true" />
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-label="Search your library"
          placeholder="Search..."
          className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-gray-300/75"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear library search"
            className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-gray-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
};

const LibraryView = ({ featuredGames, libraryGameIds, installedGameIds, runningGameIds, onInstallGame, onToggleRunning, onToggleLibrary, backendApiUrl, sidebarInset = false }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const [openMenuGameId, setOpenMenuGameId] = useState(null);
  const [confirmRemoveGame, setConfirmRemoveGame] = useState(null);
  const [librarySearchQuery, setLibrarySearchQuery] = useState('');
  const allLibraryGames = featuredGames.filter((game) => libraryGameIds.has(game.appId));
  const normalizedLibrarySearch = librarySearchQuery.trim().toLocaleLowerCase();
  const libraryGames = allLibraryGames.filter((game) => game.title.toLocaleLowerCase().includes(normalizedLibrarySearch));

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
        width: 1120,
        height: 720,
        minWidth: 900,
        minHeight: 600,
        resizable: true,
        decorations: false,
        center: true,
        parent: 'main',
        transparent: false,
        shadow: false,
        backgroundColor: { red: 22, green: 22, blue: 22, alpha: 255 },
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
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-6">
            <div>
              <h1 className={`${typeClass('display')} text-white`}>Your Library</h1>
              <p className="mt-2 text-sm text-gray-400">
                {normalizedLibrarySearch
                  ? `${libraryGames.length} of ${allLibraryGames.length} games`
                  : `${allLibraryGames.length} ${allLibraryGames.length === 1 ? 'game' : 'games'} in your collection`}
              </p>
            </div>
            <LibrarySearchBar value={librarySearchQuery} onChange={setLibrarySearchQuery} />
          </div>

          {libraryGames.length > 0 ? (
            <div className="grid grid-cols-1 gap-5 min-[760px]:grid-cols-2 min-[1100px]:grid-cols-3 sm:gap-6 xl:gap-8">
              {libraryGames.map((game) => {
                const isRunning = runningGameIds.has(game.appId);
                const isInstalled = isRunning || installedGameIds.has(game.appId) || game.playState?.includes('Installed locally') === true;
                const isMenuOpen = openMenuGameId === game.appId;
                const libraryCardArt = gameMediaUrl(game, 'header', backendApiUrl);
                return (
                  <article key={game.id} className="group relative min-w-0 rounded-sm bg-[#1b1b1b] shadow-xl hover:z-20 focus-within:z-40">
                    <div className="relative aspect-video bg-[#111]">
                      <div className="absolute inset-0 z-0 overflow-hidden rounded-sm">
                        <img
                          src={libraryCardArt}
                          onError={(event) => handleGameImageError(event, game, 'header', backendApiUrl)}
                          alt={game.title}
                          loading="lazy"
                          decoding="async"
                          className="relative z-0 block h-full w-full object-cover object-center"
                        />
                        <div aria-hidden="true" className="frosted-fade recent-frosted-fade" />
                        <div className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-4 p-4">
                          <div className="min-w-0">
                            <h2 className={`${typeClass('body')} truncate font-semibold ${isRunning ? 'text-[#98E650]' : 'text-white'}`} title={game.title}>{game.title}</h2>
                            <p className={`${typeClass('micro')} mt-1 truncate text-gray-200`}>Total: {game.playtime || 'Not recorded'}</p>
                          </div>
                          {isInstalled ? (
                            <button
                              type="button"
                              onClick={() => onToggleRunning(game.appId)}
                              aria-label={isRunning ? `Stop ${game.title}` : `Launch ${game.title}`}
                              title={isRunning ? 'Stop game' : 'Launch game'}
                              className={`inline-flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full text-white shadow-lg backdrop-blur-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${isRunning ? 'bg-red-500/90 hover:bg-red-500' : 'bg-white/10 hover:bg-white/10'}`}
                            >
                              {isRunning ? <Square size={14} fill="currentColor" strokeWidth={0} /> : <Play size={19} fill="currentColor" strokeWidth={0} className="ml-0.5" />}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onInstallGame(game.appId)}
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
                          inert={!isMenuOpen}
                          className="library-menu-panel absolute left-0 top-full z-50 mt-1 max-h-[min(65vh,28rem)] w-[min(17.5rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-md border border-white/[0.08] bg-[#2c2d2f] py-1 shadow-2xl shadow-black/50"
                        >
                          <LibraryMenuGroup onSelect={(action) => {
                            if (action.id === 'manage') {
                              setOpenMenuGameId(null);
                              openGameManagementWindow(game);
                            }
                          }} actions={[
                            {
                              id: 'favorite',
                              label: 'Add to Favorites',
                              icon: Heart,
                            },
                            {
                              id: 'manage',
                              label: 'Manage',
                            },
                            {
                              id: 'browse',
                              label: 'Browse Local Files',
                            },
                            {
                              id: 'shortcut',
                              label: 'Create Desktop Shortcut',
                            },
                          ]} />
                          <div className="my-1 h-px bg-white/[0.08]" />
                          <LibraryMenuGroup onSelect={(action) => {
                            if (action.id === 'properties') {
                              setOpenMenuGameId(null);
                              openGameManagementWindow(game, 'general');
                            }
                          }} actions={[
                            {
                              id: 'uninstall',
                              label: 'Uninstall Game',
                              danger: true,
                            },
                          ]} />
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
                        onClick={() => setConfirmRemoveGame(game)}
                        aria-label={`Remove ${game.title} from your library`}
                        title="Remove from library"
                        className={`absolute right-2 top-2 z-40 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-gray-200 opacity-100 transition-colors hover:bg-black/90 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${isMenuOpen ? 'md:opacity-100' : 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'}`}
                      >
                        <X size={15} />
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
              <h2 className={`${typeClass('title')} text-white`}>Your library is empty</h2>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-gray-400">
                Add a game from the featured banner on Home to start your collection.
              </p>
            </div>
          )}
        </div>
      </div>
      {confirmRemoveGame && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmRemoveGame(null); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="uninstall-title" className="w-full max-w-md rounded-md border border-white/10 bg-[#242526] p-6 shadow-2xl">
            <h2 id="uninstall-title" className="text-lg font-semibold text-white">Remove {confirmRemoveGame.title} from your library?</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">This removes the game from your DeadSteam library. The prototype does not manage or delete installed game files.</p>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmRemoveGame(null)} className="rounded-sm px-4 py-2 text-sm text-gray-300 hover:bg-white/10 hover:text-white">Cancel</button>
              <button type="button" onClick={() => { if (runningGameIds.has(confirmRemoveGame.appId)) onToggleRunning(confirmRemoveGame.appId); onToggleLibrary(confirmRemoveGame.appId); setConfirmRemoveGame(null); }} className="rounded-sm bg-[#d94d52] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#e45a5f]">Remove from Library</button>
            </div>
          </section>
        </div>
      )}
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};

const SettingSwitch = ({ label, checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-label={label}
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`relative h-6 w-11 flex-shrink-0 rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#161616] ${checked ? 'border-[#8eb45d] bg-[#729b43]' : 'border-white/15 bg-white/10'}`}
  >
    <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-150 ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
  </button>
);

const SettingRow = ({ title, description, children, last = false }) => (
  <div className={`flex flex-col gap-4 py-5 sm:flex-row sm:items-center sm:justify-between ${last ? '' : 'border-b border-white/[0.07]'}`}>
    <div className="min-w-0">
      <h3 className="text-sm font-semibold text-gray-100">{title}</h3>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-gray-400">{description}</p>
    </div>
    <div className="flex flex-shrink-0 items-center sm:justify-end">{children}</div>
  </div>
);

const SettingsView = ({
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
  libraryCount,
  onClearLibrary,
  sidebarInset = false,
}) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="h-full overflow-y-auto overscroll-y-none px-4 pb-10 pt-14 sm:px-6 sm:pb-12 sm:pt-16">
        <div className="mx-auto max-w-3xl">
          <header className="mb-8 border-b border-white/10 pb-6">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-500">Preferences</p>
            <h1 className={`${typeClass('display')} text-white`}>Settings</h1>
            <p className="mt-2 text-sm text-gray-400">Make DeadSteam feel right on your desktop.</p>
          </header>

          <section aria-labelledby="appearance-heading" className="mb-8">
            <h2 id="appearance-heading" className="text-base font-semibold text-white">Appearance</h2>
            <div className="mt-1">
              <SettingRow title="Frosted sidebar" description="Let the page show through a softly blurred glass sidebar.">
                <SettingSwitch label="Frosted sidebar" checked={frostedSidebar} onChange={onFrostedSidebarChange} />
              </SettingRow>
              <SettingRow title="Compact sidebar" description="Keep the navigation icons-only when there is room to expand it.">
                <SettingSwitch label="Compact sidebar" checked={sidebarCollapsed} onChange={onSidebarCollapsedChange} />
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
                <SettingSwitch label="Rotate featured games" checked={autoRotate} onChange={onAutoRotateChange} />
              </SettingRow>
              <SettingRow title="Reduce motion" description="Shorten interface animations and transitions." last>
                <SettingSwitch label="Reduce motion" checked={reduceMotion} onChange={onReduceMotionChange} />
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
                className="h-9 w-full min-w-56 rounded-md border border-white/10 bg-[#242526] px-3 text-sm text-gray-200 outline-none transition-colors hover:border-white/20 focus-visible:ring-2 focus-visible:ring-white/60 sm:w-72"
              />
            </SettingRow>
          </section>

          <section aria-labelledby="library-settings-heading">
            <h2 id="library-settings-heading" className="text-base font-semibold text-white">Library</h2>
            <SettingRow
              title="Clear collection"
              description={`${libraryCount} ${libraryCount === 1 ? 'game' : 'games'} saved on this device. This removes them from your DeadSteam library.`}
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
          <p className="mt-7 border-t border-white/[0.07] pt-4 text-xs text-gray-500">Settings and your collection are stored locally on this device.</p>
        </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};

const SidebarSettingsButton = ({ active, collapsed, onClick }) => {
  const containerRef = useRef(null);
  const buttonRef = useRef(null);
  const hover = useFluidHover(containerRef, { skipIndex: active ? 0 : null });
  useRegisterFluidHoverItem(hover.registerItem, 0, buttonRef);

  return (
    <div ref={containerRef} {...hover.handlers} className="relative px-3">
      <FluidHoverHighlight hover={hover} insetY={3} className="rounded-lg bg-white/10" />
      <button
        ref={buttonRef}
        type="button"
        onClick={(event) => { onClick(event); hover.handlers.onMouseLeave(); }}
        onFocus={() => active ? hover.handlers.onMouseLeave() : hover.setHovered(0)}
        title={collapsed ? 'Settings' : undefined}
        className={`relative z-10 -mx-1 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${collapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${active ? 'text-white' : 'text-gray-400 hover:text-white'}`}
      >
        {active && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Settings size={18} className="relative z-10 text-gray-400 group-hover:text-white transition-colors flex-shrink-0" />
        {!collapsed && <span className={`${typeClass('caption')} relative z-10 animate-in fade-in duration-150`}>Settings</span>}
      </button>
    </div>
  );
};

function MainApp() {
  const [startupPage, setStartupPage] = useState(loadStartupPage);
  const [activeTab, setActiveTab] = useState(loadStartupPage);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => loadBooleanPreference('deadsteam:compact-sidebar'));
  const [isCompactWindow, setIsCompactWindow] = useState(() => window.innerWidth < 920);
  const sidebarCollapsed = isSidebarCollapsed || isCompactWindow;
  const [isMaximized, setIsMaximized] = useState(false);
  const [frostedSidebar, setFrostedSidebar] = useState(() => loadBooleanPreference('deadsteam:frosted-sidebar'));
  const [autoRotate, setAutoRotate] = useState(() => loadBooleanPreference('deadsteam:auto-rotate', true));
  const [reduceMotion, setReduceMotion] = useState(() => loadBooleanPreference('deadsteam:reduce-motion', window.matchMedia('(prefers-reduced-motion: reduce)').matches));
  const [runningGameIds, setRunningGameIds] = useState(() => new Set());
  const [libraryGameIds, setLibraryGameIds] = useState(loadLibraryGameIds);
  const [installedGameIds, setInstalledGameIds] = useState(loadInstalledGameIds);
  const [favoriteGameIds] = useState(loadFavoriteGameIds);
  const [lastPlayedAt, setLastPlayedAt] = useState(loadLastPlayedAt);
  const [additionalGames, setAdditionalGames] = useState(loadAdditionalGames);
  const [backendApiUrl, setBackendApiUrl] = useState(loadBackendApiUrl);
  const featuredGames = useMemo(() => {
    const uniqueGames = new Map(REAL_GAME_FALLBACK.map((game) => [game.appId, game]));
    additionalGames.forEach((game) => {
      if (!uniqueGames.has(game.appId)) uniqueGames.set(game.appId, game);
    });
    return [...uniqueGames.values()];
  }, [additionalGames]);
  const newsItems = DEADSTEAM_NEWS_ITEMS;
  
  const appRootRef = useRef(null);
  const resizeStatusTimer = useRef(null);

  const navigateToTab = (tab) => {
    setActiveTab(tab);
  };

  useEffect(() => {
    const root = appRootRef.current;
    if (!root) return undefined;
    let measureFrame = 0;
    let resizeEndTimer = 0;
    let hasInitialObservation = false;
    const scheduleCompactCheck = () => {
      if (measureFrame) return;
      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = 0;
        setIsCompactWindow((current) => {
          const compact = current ? root.clientWidth < 980 : root.clientWidth < 920;
          return current === compact ? current : compact;
        });
      });
    };
    const measureWindow = () => {
      if (!hasInitialObservation) {
        hasInitialObservation = true;
        scheduleCompactCheck();
        return;
      }
      if (root.dataset.windowResizing !== 'true') root.setAttribute('data-window-resizing', 'true');
      window.clearTimeout(resizeEndTimer);
      // Native window resize notifications can arrive in uneven bursts. Keep
      // the lightweight resize styles in place until resizing has genuinely
      // settled so blur effects do not repeatedly re-enable mid-drag.
      resizeEndTimer = window.setTimeout(() => {
        root.removeAttribute('data-window-resizing');
      }, 360);
      scheduleCompactCheck();
    };
    const observer = new ResizeObserver(measureWindow);
    observer.observe(root);
    scheduleCompactCheck();
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(measureFrame);
      window.clearTimeout(resizeEndTimer);
      root.removeAttribute('data-window-resizing');
    };
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten;
    const appWindow = getCurrentWindow();
    appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); });
    appWindow.onResized(() => {
      window.clearTimeout(resizeStatusTimer.current);
      resizeStatusTimer.current = window.setTimeout(() => {
        appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); }).catch((error) => {
          console.error('Unable to read window state:', error);
        });
      }, 160);
    }).then((dispose) => {
      if (active) unlisten = dispose;
      else dispose();
    });
    return () => {
      active = false;
      unlisten?.();
      clearTimeout(resizeStatusTimer.current);
    };
  }, []);

  const toggleMaximize = async () => {
    const appWindow = getCurrentWindow();
    try {
      await appWindow.toggleMaximize();
      setIsMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.error('Unable to toggle window size:', error);
    }
  };

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:frosted-sidebar', String(frostedSidebar)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [frostedSidebar]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:compact-sidebar', String(isSidebarCollapsed)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [isSidebarCollapsed]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:auto-rotate', String(autoRotate)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [autoRotate]);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = String(reduceMotion);
    try { window.localStorage.setItem('deadsteam:reduce-motion', String(reduceMotion)); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
    return () => { delete document.documentElement.dataset.reduceMotion; };
  }, [reduceMotion]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:startup-page', startupPage); }
    catch { /* Keep the setting usable for this session if storage is unavailable. */ }
  }, [startupPage]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:library', JSON.stringify([...libraryGameIds])); }
    catch { /* Keep library controls usable for this session if storage is unavailable. */ }
  }, [libraryGameIds]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:installed-games', JSON.stringify([...installedGameIds])); }
    catch { /* Keep install simulation available for this session if storage is unavailable. */ }
  }, [installedGameIds]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:last-played', JSON.stringify(lastPlayedAt)); }
    catch { /* Keep last-played labels usable for this session if storage is unavailable. */ }
  }, [lastPlayedAt]);

  useEffect(() => {
    try {
      const compactGames = additionalGames.map(({ appId, name }) => ({ appId, name }));
      window.localStorage.setItem('deadsteam:additional-games', JSON.stringify(compactGames));
    } catch { /* Keep the in-memory catalog usable for this session. */ }
  }, [additionalGames]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:backend-api-url', backendApiUrl.trim().replace(/\/$/, '')); }
    catch { /* Keep the configured endpoint usable for this session. */ }
  }, [backendApiUrl]);

  const minimizeWindow = () => getCurrentWindow().minimize();
  const closeWindow = () => getCurrentWindow().close();
  const toggleRunning = (appId) => {
    const isLaunching = !runningGameIds.has(appId);
    setRunningGameIds((current) => {
      const next = new Set(current);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
    if (isLaunching) setLastPlayedAt((current) => ({ ...current, [appId]: Date.now() }));
  };
  const installGame = (appId) => {
    setInstalledGameIds((current) => new Set(current).add(Number(appId)));
  };
  const toggleLibrary = (gameOrAppId) => {
    const game = typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId : null;
    const appId = Number(game ? game.appId : gameOrAppId);
    if (!isValidGameId(appId)) return;
    if (game && !KNOWN_GAME_IDS.has(appId)) {
      setAdditionalGames((current) => {
        if (current.some((existing) => existing.appId === appId)) return current;
        const savedGame = toGame({ appId, name: game.name || game.title || 'Steam game', media: game.media });
        return [savedGame, ...current].slice(0, 250);
      });
    }
    setLibraryGameIds((current) => {
      const next = new Set(current);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
  };
  const startWindowResize = async (event, direction) => {
    if (event.button !== 0 || isMaximized) return;
    event.preventDefault();
    try {
      await getCurrentWindow().startResizeDragging(direction);
    } catch (error) {
      console.error('Unable to resize window:', error);
    }
  };
  const favoriteGame = featuredGames.find((game) => favoriteGameIds.has(game.appId));
  const favoriteIsRunning = Boolean(favoriteGame && runningGameIds.has(favoriteGame.appId));
  const resizeHandles = [
    { direction: 'North', edge: 'north' }, { direction: 'South', edge: 'south' },
    { direction: 'East', edge: 'east' }, { direction: 'West', edge: 'west' },
    { direction: 'NorthEast', edge: 'north-east' }, { direction: 'NorthWest', edge: 'north-west' },
    { direction: 'SouthEast', edge: 'south-east' }, { direction: 'SouthWest', edge: 'south-west' },
  ];

  return (
    // Background colors inverted: Main is #161616, Sidebar is #2F3030
    <div ref={appRootRef} style={{ '--sidebar-width': sidebarCollapsed ? '72px' : '256px' }} className={`app-root relative flex h-screen w-full min-w-0 overflow-hidden bg-[#161616] text-gray-300 font-sans ${frostedSidebar ? 'has-frosted-sidebar' : ''}`}>
      <div
        data-tauri-drag-region
        onDoubleClick={toggleMaximize}
        aria-hidden="true"
        style={{ left: sidebarCollapsed ? "72px" : "256px" }}
        className="absolute right-[144px] top-0 z-40 h-10 cursor-move"
      />

      {/* Sidebar - Now collapsible */}
      <aside className={`app-sidebar h-full flex flex-col flex-shrink-0 pt-4 border-r transition-[width,background-color,border-color] duration-200 ease-out ${frostedSidebar ? 'app-sidebar-glass absolute inset-y-0 left-0 z-30 border-white/15' : 'relative z-20 bg-[#2F3030] border-white/5'} ${sidebarCollapsed ? 'w-[72px]' : 'w-64'}`}>
        
        {/* Top Controls Row: Navigation Arrows & Collapse Icon */}
        <div className={`flex items-center mb-4 overflow-hidden whitespace-nowrap transition-[padding] duration-200 ${sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-6'}`}>
          {!sidebarCollapsed && (
            <div className="flex items-center gap-1.5 animate-in fade-in duration-150">
              <button className="text-gray-400 hover:text-white transition-colors">
                <ChevronLeft size={20} strokeWidth={2.5} />
              </button>
              <button className="text-gray-400 hover:text-white transition-colors">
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

        {/* DeadSteam Logo & Profile Switcher */}
        <div className={`flex items-center mb-4 h-12 overflow-hidden whitespace-nowrap transition-[padding] duration-200 ${sidebarCollapsed ? 'justify-center px-0' : 'justify-between pl-3 pr-6'}`}>
          
          {/* Left Aligned: Logo & Title */}
          <div className="flex items-center gap-0.5">
            <img 
              src="/deadsteam-logo.png"
              alt="DeadSteam emblem"
              className="w-7 h-7 object-contain flex-shrink-0"
            />
            {!sidebarCollapsed && (
              <span className={`${typeClass("subtitle")} text-white tracking-tight -ml-1 animate-in fade-in duration-150`}>
                DeadSteam
              </span>
            )}
          </div>

          {/* Right Aligned: Profile Switcher */}
          {!sidebarCollapsed && (
            <button 
              aria-label="Profile switcher"
              className="flex items-center gap-2 hover:bg-white/5 p-1 -mr-1 rounded-md transition-colors animate-in fade-in duration-150"
            >
              <img 
                src="https://cdn.discordapp.com/avatars/607399373638205450/cfe64d8529cd1313f8894724d7493016.png?size=64"
                alt="Profile"
                decoding="async"
                className="w-6 h-6 rounded-full object-cover"
              />
              <div className="flex flex-col items-center justify-center gap-[2px]">
                <ChevronUp size={10} strokeWidth={3} className="text-gray-400" />
                <ChevronDown size={10} strokeWidth={3} className="text-gray-400" />
              </div>
            </button>
          )}
        </div>

        {/* Navigation hover updates stay inside this small component instead of rerendering the whole app. */}
        <SidebarNavigation activeTab={activeTab} setActiveTab={navigateToTab} sidebarCollapsed={sidebarCollapsed} />

        {/* Content Below Nav */}
        <div className="flex-1 px-3 overflow-hidden">
          {/* Separator */}
          <div className="py-2.5 -mx-3">
            <div className="h-px bg-white/5 w-full"></div>
          </div>

          {/* Favorites */}
          <div className="flex flex-col mt-1 overflow-hidden whitespace-nowrap">
            {!sidebarCollapsed && (
              <span className={`px-3 ${typeClass("caption", "compact")} font-medium text-gray-400 mb-2 animate-in fade-in duration-150`}>
                Favorites
              </span>
            )}
            {favoriteGame ? (
              <div className={`w-full flex items-center rounded-lg hover:bg-white/10 transition-colors group ${sidebarCollapsed ? 'justify-center p-2' : 'gap-3 px-3 py-2 text-left'}`}>
                <img
                  src={gameMediaUrl(favoriteGame, 'steam-poster', backendApiUrl)}
                  onError={(event) => handleGameImageError(event, favoriteGame, 'steam-poster', backendApiUrl)}
                  alt={favoriteGame.title}
                  className={`rounded-md object-cover shadow-sm group-hover:brightness-110 transition-[width,height,filter] duration-150 flex-shrink-0 ${sidebarCollapsed ? 'w-10 h-10' : 'w-12 h-16'}`}
                />
                {!sidebarCollapsed && (
                  <>
                    <div className="flex flex-col overflow-hidden flex-1 animate-in fade-in duration-150">
                      <span className={`${typeClass("caption")} text-gray-300 group-hover:text-white transition-colors truncate`}>{favoriteGame.title}</span>
                      <span className={`${typeClass("micro")} ${favoriteIsRunning ? 'text-[#98E650] font-semibold' : 'text-gray-400'} truncate mt-0.5`}>
                        {favoriteIsRunning ? "Running" : favoriteGame.playtime || "No playtime recorded"}
                      </span>
                    </div>
                    <button
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleRunning(favoriteGame.appId);
                      }}
                      className={`flex items-center justify-center w-8 h-8 rounded-full transition-[color,background-color,transform] duration-150 flex-shrink-0 animate-in fade-in duration-150 ${favoriteIsRunning ? 'bg-red-500/90 text-white hover:bg-red-500' : 'hover:bg-white/20 text-gray-400 group-hover:text-white'}`}
                      aria-label={`${favoriteIsRunning ? "Stop" : "Start"} ${favoriteGame.title}`}
                    >
                      {favoriteIsRunning ? <Square size={13} fill="currentColor" strokeWidth={0} /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
                    </button>
                  </>
                )}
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
      <main className={`relative z-10 flex-1 h-full min-w-0 overflow-hidden ${frostedSidebar ? 'absolute inset-0 w-full' : ''}`}>

        <div className="window-stage absolute inset-0 z-0">
          {activeTab === 'home' && (
            <HomeView
              featuredGames={featuredGames}
              newsItems={newsItems}
              runningGameIds={runningGameIds}
              onToggleRunning={toggleRunning}
              libraryGameIds={libraryGameIds}
              onToggleLibrary={toggleLibrary}
              backendApiUrl={backendApiUrl}
              sidebarInset={frostedSidebar}
              autoRotate={autoRotate}
            />
          )}
          {activeTab === 'search' && (
            <SearchView
              featuredGames={featuredGames}
              localAdditionalGames={additionalGames}
              libraryGameIds={libraryGameIds}
              onToggleLibrary={toggleLibrary}
              backendApiUrl={backendApiUrl}
              sidebarInset={frostedSidebar}
            />
          )}
          {activeTab === 'library' && (
            <LibraryView
              featuredGames={featuredGames}
              libraryGameIds={libraryGameIds}
              installedGameIds={installedGameIds}
              runningGameIds={runningGameIds}
              onInstallGame={installGame}
              onToggleRunning={toggleRunning}
              onToggleLibrary={toggleLibrary}
              backendApiUrl={backendApiUrl}
              sidebarInset={frostedSidebar}
            />
          )}
          {activeTab === 'downloads' && <DownloadsView sidebarInset={frostedSidebar} />}
          {activeTab === 'settings' && (
            <SettingsView
              frostedSidebar={frostedSidebar}
              onFrostedSidebarChange={setFrostedSidebar}
              sidebarCollapsed={isSidebarCollapsed}
              onSidebarCollapsedChange={setIsSidebarCollapsed}
              autoRotate={autoRotate}
              onAutoRotateChange={setAutoRotate}
              reduceMotion={reduceMotion}
              onReduceMotionChange={setReduceMotion}
              startupPage={startupPage}
              onStartupPageChange={setStartupPage}
              backendApiUrl={backendApiUrl}
              onBackendApiUrlChange={setBackendApiUrl}
              libraryCount={libraryGameIds.size}
              onClearLibrary={() => setLibraryGameIds(new Set())}
              sidebarInset={frostedSidebar}
            />
          )}
        </div>
        
        {/* In-app Window Controls */}
        <div className="absolute top-0 right-0 z-50 flex items-center">
          <button type="button" onClick={minimizeWindow} className="w-12 h-10 flex items-center justify-center text-gray-400 hover:text-white hover:bg-white/10 transition-colors" aria-label="Minimize">
            <Minus size={16} strokeWidth={2} />
          </button>
          <button type="button" onClick={toggleMaximize} className="w-12 h-10 flex items-center justify-center text-gray-400 hover:text-white hover:bg-white/10 transition-colors" aria-label={isMaximized ? "Restore" : "Maximize"}>
            <span className="relative h-4 w-4" aria-hidden="true">
              <Square size={14} strokeWidth={1.8} className={`absolute inset-0 transition-all duration-150 ${isMaximized ? 'scale-75 opacity-0' : 'scale-100 opacity-100'}`} />
              <Copy size={14} strokeWidth={1.8} className={`absolute inset-0 transition-all duration-150 ${isMaximized ? 'scale-100 opacity-100' : 'scale-75 opacity-0'}`} />
            </span>
          </button>
          <button type="button" onClick={closeWindow} className="w-12 h-10 flex items-center justify-center text-gray-400 hover:text-white hover:bg-red-500 transition-colors" aria-label="Close">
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

const ManageGameWindowRoute = () => {
  const params = new URLSearchParams(window.location.search);
  const requestedAppId = Number(params.get('appId'));
  const allGames = [...REAL_GAME_FALLBACK, ...loadAdditionalGames()];
  const game = allGames.find((item) => item.appId === requestedAppId);

  if (!game) {
    return (
      <main className="flex h-screen w-screen items-center justify-center bg-[#161616] px-6 text-center text-gray-300">
        <div>
          <h1 className="text-lg font-semibold text-white">Game unavailable</h1>
          <p className="mt-2 text-sm text-gray-400">Return to your library and open Manage again.</p>
          <button type="button" onClick={() => getCurrentWindow().close()} className="mt-5 rounded-md bg-white/[0.08] px-4 py-2 text-sm text-white hover:bg-white/[0.13]">Close window</button>
        </div>
      </main>
    );
  }

  return <ManageGameWindow game={game} backendApiUrl={loadBackendApiUrl()} />;
};

export default function App() {
  const params = new URLSearchParams(window.location.search);
  return params.get('window') === 'manage' ? <ManageGameWindowRoute /> : <MainApp />;
}
