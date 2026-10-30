import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Sidebar, ChevronUp, ChevronDown, Settings, Play, Square, Plus, Home, Search, Library, SlidersHorizontal, Check, X, Minus, Copy, MoreHorizontal, Clock3, Users, Gamepad2, Tags, BadgeCheck, Info, Heart, Trash2 } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import steamGridDbArt from './steamgriddb-art.json';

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

// --- Fluid Functionalism Hover Simulation ---
export function useFluidHover(containerRef) {
  const [activeIndex, setActiveIndex] = useState(null);
  const [style, setStyle] = useState({ opacity: 0 });
  const itemsRef = useRef(new Map());

  const registerItem = useCallback((index, el) => {
    if (el) itemsRef.current.set(index, el);
    else itemsRef.current.delete(index);
  }, []);

  const setHovered = useCallback((index) => {
    setActiveIndex(index);
    const el = itemsRef.current.get(index);
    const container = containerRef.current;
    if (el && container) {
      const elRect = el.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      setStyle(prev => ({
        opacity: 1,
        top: elRect.top - containerRect.top,
        left: elRect.left - containerRect.left,
        width: elRect.width,
        height: elRect.height,
        // Track if this is a fresh entry (opacity was 0)
        isFresh: prev.opacity === 0
      }));
    }
  }, [containerRef]);

  const handlers = {
    onMouseLeave: () => {
      setStyle(prev => ({ ...prev, opacity: 0, isFresh: false }));
      setActiveIndex(null);
    }
  };

  return { activeIndex, setHovered, registerItem, style, handlers };
}

export function useRegisterFluidHoverItem(registerItem, index, ref) {
  useEffect(() => {
    registerItem(index, ref.current);
  }, [index, registerItem, ref]);
}

export function FluidHoverHighlight({ hover, className }) {
  const { opacity, top, left, width, height, isFresh } = hover.style;
  
  let transitionStyle = 'none';
  if (opacity === 0) {
    // Fade out without moving
    transitionStyle = 'opacity 0.1s ease-out';
  } else if (isFresh) {
    // Fade in fresh (prevents sliding over from last spot on re-entry)
    transitionStyle = 'opacity 0.1s ease-out';
  } else {
    // Spring to that row's rect fast when moving between items
    transitionStyle = 'all 0.15s cubic-bezier(0.175, 0.885, 0.32, 1.1)';
  }

  return (
    <div
      className={`absolute pointer-events-none z-0 ${className}`}
      style={{
        top,
        left,
        width,
        height,
        opacity,
        transition: transitionStyle
      }}
    />
  );
}
// --------------------------------------------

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

const bundledGameArt = {
  1172710: { background: "/steam-games/1172710-background.webp", header: "/steam-games/1172710-header.webp", poster: "/steam-games/1172710-poster.webp", recent: "/steam-games/1172710-recent.webp" },
  1144200: { background: "/steam-games/1144200-background.webp", header: "/steam-games/1144200-header.webp", poster: "/steam-games/1144200-poster.webp", recent: "/steam-games/1144200-recent.webp" },
  4115450: { background: "/steam-games/4115450-background.webp", header: "/steam-games/4115450-header.webp", recent: "/steam-games/4115450-recent.webp" },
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

const getSteamHeaderImage = (appId) =>
  `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;
const getSteamLibraryPosterImage = (appId) =>
  `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900.jpg`;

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
  const steamHeaderImage = getSteamHeaderImage(appId);
  const apiImage = game.apiImage || game.image;
  const posterFallback = game.poster || (game.apiImage ? getSteamLibraryPosterImage(appId) : undefined);
  return {
    ...game,
    id: appId,
    appId,
    name: title,
    title,
    description: game.description || `Explore ${title}.`,
    image: sgdbHero || bundledArt.background || (game.apiImage ? steamHeaderImage : game.image || steamHeaderImage),
    poster: sgdbGrid || bundledArt.poster || bundledArt.header || posterFallback || bundledArt.background || steamHeaderImage,
    headerImage: steamHeaderImage,
    localBackground: sgdbHero || bundledArt.background,
    localHeader: bundledArt.header || steamHeaderImage,
    localPoster: sgdbGrid || bundledArt.poster || apiImage,
    localRecent: bundledArt.recent || sgdbHero || bundledArt.background,
    genres: game.genres || [],
  };
};

const handleGameImageError = (event, game) => {
  const image = event.currentTarget;
  const failed = new Set((image.dataset.failedSources || "").split("|").filter(Boolean));
  failed.add(image.currentSrc || image.src);
  image.dataset.failedSources = Array.from(failed).join("|");
  const fallback = [game.localHeader, game.localBackground, game.localPoster, game.headerImage]
    .filter(Boolean)
    .find((source) => !failed.has(new URL(source, document.baseURI).href));
  if (fallback) {
    image.src = fallback;
    return;
  }
  image.style.visibility = "hidden";
};

const REAL_GAME_FALLBACK = FALLBACK_GAMES.map(toGame);
const HERO_GAME_IDS = [1172710, 1144200, 4115450, 2417610, 1245620];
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
      .map((game) => toGame({ ...game, appId: Number(game.appId), name: game.name.trim().slice(0, 120) }));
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

const DEFAULT_GAME_COLLECTIONS = [
  { id: 'backlog', name: 'Backlog', gameIds: [] },
  { id: 'playing', name: 'Currently Playing', gameIds: [] },
  { id: 'completed', name: 'Completed', gameIds: [] },
];

const loadGameCollections = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadsteam:collections') || 'null');
    if (Array.isArray(saved)) {
      return saved
        .filter((collection) => collection && typeof collection.name === 'string' && collection.name.trim())
        .map((collection, index) => ({
          id: String(collection.id || `collection-${index}`),
          name: collection.name.trim().slice(0, 32),
          gameIds: Array.isArray(collection.gameIds)
            ? [...new Set(collection.gameIds.map(Number).filter(isValidGameId))]
            : [],
        }));
    }
  } catch {
    // Use the default groups if local storage is unavailable or malformed.
  }
  return DEFAULT_GAME_COLLECTIONS;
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

const FilterCheckbox = ({ label, checked, onToggle }) => (
  <label
    className="flex items-center gap-3 cursor-pointer group mb-2.5"
    onClick={(event) => {
      event.preventDefault();
      onToggle();
    }}
  >
    <div className={`w-4 h-4 rounded-[3px] flex items-center justify-center border transition-colors duration-150 ${checked ? 'bg-white border-white' : 'border-white/20 group-hover:border-white/40 bg-black/20'}`}>
      {checked && <Check size={12} strokeWidth={4} className="text-black" />}
    </div>
    <span className={`${typeClass('caption')} ${checked ? 'text-white font-medium' : 'text-gray-400 group-hover:text-gray-200'} transition-colors select-none`}>{label}</span>
  </label>
);

const FilterSelect = ({ placeholder }) => (
  <div className="w-full flex items-center justify-between bg-black/40 border border-white/10 rounded-md px-3 py-2 cursor-pointer hover:border-white/20 transition-colors mb-3">
    <span className={`${typeClass('caption')} text-gray-300`}>{placeholder}</span>
    <ChevronDown size={16} className="text-gray-500" />
  </div>
);

const SearchView = ({ featuredGames, libraryGameIds, onToggleLibrary, backendApiUrl, sidebarInset = false }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const [searchQuery, setSearchQuery] = useState("");
  const [remoteGames, setRemoteGames] = useState([]);
  const [catalogStatus, setCatalogStatus] = useState('idle');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  
  // Reference for the click-outside logic
  const filterContainerRef = useRef(null);

  // Advanced Filter State
  const [activeFilters, setActiveFilters] = useState({
    players: [],
    playState: [],
    features: [],
    genre: [],
    hardware: []
  });

  const toggleFilter = (category, value) => {
    setActiveFilters(prev => ({
      ...prev,
      [category]: prev[category].includes(value)
        ? prev[category].filter(v => v !== value)
        : [...prev[category], value]
    }));
  };

  const renderFilterCheckbox = (category, label) => (
    <FilterCheckbox
      key={`${category}-${label}`}
      label={label}
      checked={activeFilters[category].includes(label)}
      onToggle={() => toggleFilter(category, label)}
    />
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
            apiImage: typeof item.image === 'string' ? item.image : undefined,
            poster: getSteamLibraryPosterImage(appId),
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
    }, 320);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, backendApiUrl]);

  // Search the built-in catalog immediately, then merge in matching API results.
  const results = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
    const uniqueGames = new Map();
    [...featuredGames, ...remoteGames].forEach((game) => {
      if (!uniqueGames.has(game.appId)) uniqueGames.set(game.appId, game);
    });
    return [...uniqueGames.values()].filter((game) => {
      const searchableText = [game.title, game.description, ...game.genres].join(" ").toLocaleLowerCase();
      const matchesQuery = !normalizedQuery || searchableText.includes(normalizedQuery);
      const matchesFilters = Object.entries(activeFilters).every(([category, selected]) => {
        if (!selected.length) return true;
        const values = category === "genre" ? game.genres : game[category];
        return selected.some((value) => values?.includes(value));
      });
      return matchesQuery && matchesFilters;
    });
  }, [featuredGames, remoteGames, searchQuery, activeFilters]);

  // Click outside listener for the filter menu
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (filterContainerRef.current && !filterContainerRef.current.contains(event.target)) {
        setIsFilterOpen(false);
      }
    };

    if (isFilterOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isFilterOpen]);

  return (
    <div className="relative w-full h-full overflow-hidden">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="w-full h-full flex flex-col overflow-y-auto px-4 pt-14 pb-8 sm:px-6 sm:pt-16 sm:pb-10 lg:px-12">
      <div className="w-full max-w-[1400px] mx-auto flex flex-col">
        
        {/* Refined Search Header & Input */}
        <div className="flex flex-col w-full mb-12 relative z-20">
            <div className="flex items-center gap-2 relative sm:gap-4">
            <input
              type="text"
              className="min-w-0 flex-1 bg-transparent text-2xl font-bold tracking-tight text-white placeholder-white/20 focus:outline-none transition-colors duration-150 sm:text-3xl md:text-5xl"
              placeholder="Search games..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              autoFocus
            />
            
            {/* Filter Button & Connected Popover Container */}
            <div className="relative flex flex-col justify-end z-30" ref={filterContainerRef}>
              <button
                onClick={() => setIsFilterOpen(!isFilterOpen)}
                className={`flex items-center justify-center w-12 h-12 transition-colors duration-150 flex-shrink-0 relative z-30 focus:outline-none ${
                  isFilterOpen 
                    ? 'bg-[#2F3030] text-white border border-white/10 border-b-transparent rounded-t-lg' 
                    : 'bg-white/5 text-gray-400 hover:bg-white/10 hover:text-white rounded-lg border border-transparent'
                }`}
              >
                {isFilterOpen ? <X size={24} strokeWidth={2.5} /> : <SlidersHorizontal size={24} strokeWidth={2.5} />}
                
                {/* Seamless Connection Block - Covers the dropdown's top border exactly under the button */}
                {isFilterOpen && (
                  <div className="absolute -bottom-[2px] left-0 right-0 h-[3px] bg-[#2F3030] z-40"></div>
                )}
              </button>

              {/* Advanced Filter Popover - Seamlessly connects to button */}
              <div className={`filter-popover absolute top-full right-0 -mt-[1px] w-[800px] max-w-[calc(100vw-96px)] max-h-[calc(100vh-4.5rem)] overflow-y-auto overscroll-contain bg-[#2F3030] border border-white/10 rounded-xl rounded-tr-none shadow-2xl transition-opacity duration-200 ease-out origin-[top_right] z-20 ${
                isFilterOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
              }`}>
                
                {/* Inner Content - Smooth slide while the outer container stays rigidly connected */}
                <div className={`p-4 transition-[transform,opacity] duration-200 ease-out sm:p-6 lg:p-8 ${
                  isFilterOpen ? 'translate-y-0 opacity-100' : '-translate-y-6 opacity-0'
                }`}>
                  <h3 className={`${typeClass('title')} text-white mb-8`}>Library Filters</h3>
                  
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-12">
                    
                    {/* Column 1 */}
                    <div className="flex flex-col gap-8">
                      <div>
                        <h4 className="text-white text-[11px] font-bold tracking-widest uppercase mb-4">Players</h4>
                        {renderFilterCheckbox("players", "Single player")}
                        {renderFilterCheckbox("players", "Multiplayer")}
                        {renderFilterCheckbox("players", "Cooperative")}
                        {renderFilterCheckbox("players", "Local Multiplayer")}
                      </div>
                      <div>
                        <h4 className="text-white text-[11px] font-bold tracking-widest uppercase mb-4">Hardware Support</h4>
                        <FilterSelect placeholder="Gamepad Support" />
                        <FilterSelect placeholder="Steam Deck Support" />
                        <div className="mt-4">
                          {renderFilterCheckbox("hardware", "Controller Preferred")}
                          {renderFilterCheckbox("hardware", "Full Controller Support")}
                          {renderFilterCheckbox("hardware", "VR")}
                          {renderFilterCheckbox("hardware", "Non-VR Games")}
                        </div>
                      </div>
                    </div>

                  {/* Column 2 */}
                  <div className="flex flex-col gap-8">
                    <div>
                      <h4 className="text-white text-[11px] font-bold tracking-widest uppercase mb-4">Play State</h4>
                      {renderFilterCheckbox("playState", "Ready to play")}
                      {renderFilterCheckbox("playState", "Installed locally")}
                      {renderFilterCheckbox("playState", "Played")}
                      {renderFilterCheckbox("playState", "Unplayed")}
                      {renderFilterCheckbox("playState", "Private")}
                    </div>
                    <div>
                      <h4 className="text-white text-[11px] font-bold tracking-widest uppercase mb-4">Features</h4>
                      {renderFilterCheckbox("features", "Trading cards")}
                      {renderFilterCheckbox("features", "Workshop")}
                      {renderFilterCheckbox("features", "Achievements")}
                      {renderFilterCheckbox("features", "Remote Play Together")}
                      {renderFilterCheckbox("features", "Family Sharing")}
                    </div>
                  </div>

                  {/* Column 3 */}
                  <div className="flex flex-col gap-8">
                    <div>
                      <h4 className="text-white text-[11px] font-bold tracking-widest uppercase mb-4">Language</h4>
                      <FilterSelect placeholder="Any language" />
                    </div>
                    <div>
                      <h4 className="text-white text-[11px] font-bold tracking-widest uppercase mb-4">Genre</h4>
                      {renderFilterCheckbox("genre", "Action")}
                      {renderFilterCheckbox("genre", "Adventure")}
                      {renderFilterCheckbox("genre", "Casual")}
                      {renderFilterCheckbox("genre", "Indie")}
                      {renderFilterCheckbox("genre", "Massively Multiplayer")}
                      {renderFilterCheckbox("genre", "Racing")}
                      {renderFilterCheckbox("genre", "RPG")}
                      {renderFilterCheckbox("genre", "Simulation")}
                      {renderFilterCheckbox("genre", "Sports")}
                      {renderFilterCheckbox("genre", "Strategy")}
                    </div>
                  </div>
                </div>
                </div> {/* End of sliding inner content wrapper */}
              </div>
            </div>
          </div>
          <div aria-live="polite" className="mt-3 min-h-4 text-xs text-gray-500">
            {catalogStatus === 'loading' && 'Searching the game catalog…'}
            {catalogStatus === 'ready' && searchQuery.trim().length >= 2 && `${remoteGames.length} catalog ${remoteGames.length === 1 ? 'result' : 'results'} · local matches included`}
            {catalogStatus === 'offline' && searchQuery.trim().length >= 2 && 'Game service unavailable · showing saved and built-in matches'}
          </div>
          
        </div>

        {/* Results Area */}
        <div className={`w-full transition-opacity duration-150 ${isFilterOpen ? 'opacity-40 pointer-events-none' : 'opacity-100'}`}>
          {results.length > 0 && (
            <div className="grid grid-cols-2 gap-4 sm:gap-6 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 xl:gap-8">
              {results.map(game => {
                const isInLibrary = libraryGameIds.has(game.appId);
                return (
                <article
                  key={game.id}
                  className="flex flex-col group text-left"
                >
                  <div className="relative aspect-[3/4] rounded-sm overflow-hidden mb-3 bg-[#111] shadow-xl">
                    <img
                      src={game.poster || game.image}
                      onError={(event) => handleGameImageError(event, game)}
                      alt={game.title}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => onToggleLibrary(game)}
                      aria-label={isInLibrary ? `Remove ${game.title} from your library` : `Add ${game.title} to your library`}
                      title={isInLibrary ? 'Remove from library' : 'Add to library'}
                      className={`absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-sm shadow-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${isInLibrary ? 'bg-[#a94242]/95 text-white hover:bg-[#bd4b4b]' : 'bg-[#242628]/85 text-gray-200 hover:bg-[#343638]/95'}`}
                    >
                      {isInLibrary ? <Minus size={14} strokeWidth={2.4} /> : <Plus size={15} strokeWidth={2.2} />}
                    </button>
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

          {results.length === 0 && (
            <div className="w-full pt-10 text-gray-500">
              <p className={typeClass('title')}>No results found</p>
              <p className="mt-2 text-gray-600">Try adjusting your search terms or genre filter.</p>
            </div>
          )}
        </div>

      </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};

const HomeView = ({ featuredGames, newsItems, runningGameIds, onToggleRunning, libraryGameIds, onToggleLibrary, sidebarInset = false, autoRotate = true }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isRecentOpen, setIsRecentOpen] = useState(true);
  const [isNewsOpen, setIsNewsOpen] = useState(true);
  const [activeRecentGame, setActiveRecentGame] = useState(1144200);
  const pageScrollRef = useRef(null);
  const carouselRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const recentGames = featuredGames.slice(0, 6);
  const bannerGames = HERO_GAME_IDS.map((appId) => featuredGames.find((game) => game.appId === appId)).filter(Boolean);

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
    if (!featuredGames.some((game) => game.id === activeRecentGame)) {
      setActiveRecentGame(featuredGames[0]?.id ?? null);
    }
    if (currentIndex >= bannerGames.length) setCurrentIndex(0);
  }, [featuredGames, activeRecentGame, currentIndex]);


  return (
    <div className="relative w-full h-full overflow-hidden">
      <div ref={pageScrollRef} className="w-full h-full flex flex-col overflow-y-auto pb-10">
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
              src={game.localBackground || game.image}
              onError={(event) => handleGameImageError(event, game)}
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
                <Button
                  variant="primary"
                  leadingIcon={Plus}
                  className="shadow-lg pointer-events-auto"
                  onClick={() => onToggleLibrary(game.appId)}
                >
                  {libraryGameIds.has(game.appId) ? "In Library" : "Add to Library"}
                </Button>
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
            <div className={`${typeClass('caption')} text-gray-500 mb-4 mt-2`}>Recently played · Hours on record</div>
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
                      src={game.localRecent || game.localBackground || game.image}
                      onError={(event) => handleGameImageError(event, game)}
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
                            <span className={`${typeClass('micro')} text-[#77B12C] font-semibold drop-shadow-md`}>Running</span>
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
                      src={item.localRecent || item.localBackground || item.image}
                      onError={(event) => handleGameImageError(event, item)}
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
  const libRef = useRef(null);
  const hover = useFluidHover(navRef);

  useRegisterFluidHoverItem(hover.registerItem, 0, homeRef);
  useRegisterFluidHoverItem(hover.registerItem, 1, searchRef);
  useRegisterFluidHoverItem(hover.registerItem, 2, libRef);

  return (
    <div ref={navRef} {...hover.handlers} className="px-3 space-y-0.5 relative">
      <FluidHoverHighlight hover={hover} className="rounded-lg bg-white/10" />
      <button
        ref={homeRef}
        onClick={() => { setActiveTab('home'); hover.handlers.onMouseLeave(); }}
        onMouseEnter={() => activeTab === 'home' ? hover.handlers.onMouseLeave() : hover.setHovered(0)}
        className={`w-full flex items-center rounded-lg transition-colors group relative z-10 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'home' ? 'bg-white/10 text-white' : 'text-gray-300 hover:text-white'}`}
      >
        <Home className={`w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'home' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} animate-in fade-in duration-150 whitespace-nowrap`}>Home</span>}
      </button>
      <button
        ref={searchRef}
        onClick={() => { setActiveTab('search'); hover.handlers.onMouseLeave(); }}
        onMouseEnter={() => activeTab === 'search' ? hover.handlers.onMouseLeave() : hover.setHovered(1)}
        className={`w-full flex items-center rounded-lg transition-colors group relative z-10 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'search' ? 'bg-white/10 text-white' : 'text-gray-300 hover:text-white'}`}
      >
        <Search className={`w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'search' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} animate-in fade-in duration-150 whitespace-nowrap`}>Search</span>}
      </button>
      <button
        ref={libRef}
        onClick={() => { setActiveTab('library'); hover.handlers.onMouseLeave(); }}
        onMouseEnter={() => activeTab === 'library' ? hover.handlers.onMouseLeave() : hover.setHovered(2)}
        className={`w-full flex items-center rounded-lg transition-colors group relative z-10 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'library' ? 'bg-white/10 text-white' : 'text-gray-300 hover:text-white'}`}
      >
        <Library className={`w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'library' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} animate-in fade-in duration-150 whitespace-nowrap`}>Library</span>}
      </button>
    </div>
  );
};

const LibraryView = ({ featuredGames, libraryGameIds, runningGameIds, onToggleRunning, onToggleLibrary, onOpenGame, sidebarInset = false }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const libraryGames = featuredGames.filter((game) => libraryGameIds.has(game.appId));

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="h-full overflow-y-auto px-4 pb-10 pt-14 sm:px-6 sm:pb-12 sm:pt-16 lg:px-12">
        <div className="mx-auto max-w-[1400px]">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-6">
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-gray-400">Collection</p>
              <h1 className={`${typeClass('display')} text-white`}>Your Library</h1>
              <p className="mt-2 text-sm text-gray-400">
                {libraryGames.length} {libraryGames.length === 1 ? 'game' : 'games'} in your collection
              </p>
            </div>
          </div>

          {libraryGames.length > 0 ? (
            <div className="grid grid-cols-1 gap-5 min-[760px]:grid-cols-2 min-[1100px]:grid-cols-3 min-[1400px]:grid-cols-4 min-[1750px]:grid-cols-5 sm:gap-6 xl:gap-8">
              {libraryGames.map((game) => {
                const isRunning = runningGameIds.has(game.appId);
                return (
                  <article key={game.id} className="group min-w-0 overflow-hidden rounded-sm bg-[#1b1b1b] shadow-xl">
                    <div className="relative aspect-[3/4] overflow-hidden bg-[#111]">
                      <button
                        type="button"
                        onClick={(event) => { if (event.detail === 0) onOpenGame(game); }}
                        onDoubleClick={() => onOpenGame(game)}
                        aria-label={`Double-click to view ${game.title} details`}
                        title={`Double-click to view ${game.title} details`}
                        className="absolute inset-0 z-0 block h-full w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/80"
                      >
                        <img
                          src={game.poster || game.image}
                          onError={(event) => handleGameImageError(event, game)}
                          alt={game.title}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      </button>
                      <details
                        className="absolute left-2 top-2 z-10"
                        onBlur={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
                        }}
                      >
                        <summary
                          aria-label={`More options for ${game.title}`}
                          title="More options"
                          className="flex h-8 w-8 cursor-pointer list-none items-center justify-center text-gray-100 drop-shadow-md transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 [&::-webkit-details-marker]:hidden md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                        >
                          <MoreHorizontal size={19} />
                        </summary>
                        <div className="absolute left-0 top-full mt-1 min-w-[11rem] overflow-hidden rounded-md border border-white/10 bg-[#242424] p-1 shadow-xl">
                          <button
                            type="button"
                            onClick={(event) => {
                              event.currentTarget.closest('details').open = false;
                              onToggleLibrary(game.appId);
                            }}
                            className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-xs font-medium text-gray-200 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:bg-white/10"
                          >
                            <X size={14} />
                            Remove from library
                          </button>
                        </div>
                      </details>
                      <button
                        type="button"
                        onClick={() => onToggleLibrary(game.appId)}
                        aria-label={`Remove ${game.title} from your library`}
                        title="Remove from library"
                        className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-gray-200 opacity-100 transition-colors hover:bg-black/90 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                      >
                        <X size={15} />
                      </button>
                    </div>
                    <div className="flex min-h-[96px] items-center justify-between gap-4 border-t border-white/10 px-4 py-4">
                      <div className="min-w-0">
                        <h2 className={`${typeClass('body')} min-w-0 font-semibold ${isRunning ? 'text-[#77B12C]' : 'text-gray-100'}`}>
                          <button
                            type="button"
                            onClick={() => onOpenGame(game)}
                            aria-label={`Open ${game.title} details`}
                            className="group/title flex max-w-full items-center gap-1 text-left transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                          >
                            <span className="truncate" title={game.title}>{game.title}</span>
                            <ChevronRight size={15} className="flex-shrink-0 text-gray-500 transition-transform duration-150 group-hover/title:translate-x-0.5 group-hover/title:text-gray-200" />
                          </button>
                        </h2>
                        <p className={`${typeClass('micro')} mt-1 truncate text-gray-400`}>
                          {game.playtime} played
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onToggleRunning(game.appId)}
                        aria-label={isRunning ? `Stop ${game.title}` : `Launch ${game.title}`}
                        title={isRunning ? 'Stop game' : 'Launch game'}
                        className={`inline-flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#1b1b1b] ${isRunning ? 'bg-[#b84343] text-white hover:bg-[#c44a4a]' : 'bg-[#303234] text-gray-100 hover:bg-[#3e4042]'}`}
                      >
                        {isRunning ? <Square size={13} fill="currentColor" strokeWidth={0} /> : <Play size={17} fill="currentColor" strokeWidth={0} />}
                      </button>
                    </div>
                  </article>
                );
              })}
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
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};

const GameDetailView = ({ game, libraryGameIds, favoriteGameIds, collections, lastPlayedAt, runningGameIds, onBack, onToggleRunning, onToggleLibrary, onToggleFavorite, onToggleCollection, onCreateCollection, sidebarInset = false }) => {
  const pageScrollRef = useRef(null);
  const menuRef = useRef(null);
  const settingsButtonRef = useRef(null);
  const [showGameDetails, setShowGameDetails] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [openSubmenu, setOpenSubmenu] = useState(null);
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const isRunning = runningGameIds.has(game.appId);
  const isInLibrary = libraryGameIds.has(game.appId);
  const isFavorite = favoriteGameIds.has(game.appId);
  const gameCollections = collections.filter((collection) => collection.gameIds.includes(game.appId));
  const identityDetails = game.developer || game.publisher || game.releaseDate
    ? [
        { label: 'Developer', value: game.developer },
        { label: 'Publisher', value: game.publisher },
        { label: 'Release date', value: game.releaseDate },
      ].filter(({ value }) => value)
    : [{ label: 'Genres', value: game.genres?.join(' · ') || 'Not listed' }];
  const capabilities = [
    ...(game.players || []).map((label) => ({ icon: Users, label })),
    ...(game.features || []).map((label) => ({ icon: BadgeCheck, label })),
    ...(game.hardware || []).map((label) => ({ icon: Gamepad2, label })),
  ];

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
        setOpenSubmenu(null);
      }
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        setOpenSubmenu(null);
        settingsButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen]);

  const scrollToDetails = () => {
    requestAnimationFrame(() => {
      const scroller = pageScrollRef.current;
      const target = scroller?.querySelector('#game-detail-info');
      if (!scroller || !target) return;
      const offset = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const reduceMotion = document.documentElement.dataset.reduceMotion === 'true' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      scroller.scrollTo({ top: scroller.scrollTop + offset, behavior: reduceMotion ? 'auto' : 'smooth' });
    });
  };

  const toggleGameDetails = () => {
    if (!showGameDetails) {
      setShowGameDetails(true);
      scrollToDetails();
    } else {
      setShowGameDetails(false);
    }
  };

  const openProperties = () => {
    setMenuOpen(false);
    setOpenSubmenu(null);
    if (!showGameDetails) setShowGameDetails(true);
    scrollToDetails();
  };

  const createCollection = (event) => {
    event.preventDefault();
    const name = newCollectionName.trim();
    if (!name) return;
    onCreateCollection(game.appId, name);
    setNewCollectionName('');
    setCreatingCollection(false);
    setOpenSubmenu(null);
    setMenuOpen(false);
  };

  const finishUninstall = () => {
    if (isRunning) onToggleRunning(game.appId);
    if (isInLibrary) onToggleLibrary(game.appId);
    setConfirmUninstall(false);
    setMenuOpen(false);
    setOpenSubmenu(null);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} className="h-full overflow-y-auto pb-10">
        <section className="relative isolate h-[min(420px,55vh)] min-h-[300px] overflow-hidden bg-[#202020]" aria-label={`${game.title} cover art`}>
          <img
            src={game.localBackground || game.image}
            onError={(event) => handleGameImageError(event, game)}
            alt=""
            aria-hidden="true"
            decoding="async"
            fetchPriority="high"
            className="absolute inset-0 h-full w-full object-cover object-center"
          />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-r from-[#161616]/35 via-transparent to-transparent" />
          <div aria-hidden="true" className="frosted-fade detail-frosted-fade" />

          <button
            type="button"
            onClick={onBack}
            style={sidebarInset ? { left: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined}
            className="absolute left-5 top-14 z-20 inline-flex h-9 items-center gap-2 rounded-md border border-white/10 bg-[#1b1d1e]/55 px-3 text-sm font-medium text-gray-100 backdrop-blur-md transition-colors hover:bg-[#1b1d1e]/75 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:top-16"
          >
            <ArrowLeft size={16} />
            <span>Back to library</span>
          </button>
        </section>

        <section className="relative z-10 border-y border-white/10 bg-[#161616]" aria-label={`${game.title} library actions`}>
          <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)' } : undefined} className="relative flex min-h-[92px] items-center px-4 py-3 sm:min-h-[82px] sm:px-6">
            <div className="absolute right-4 top-3 z-30 flex items-center gap-2 sm:right-6 sm:top-4" ref={menuRef}>
              <button
                ref={settingsButtonRef}
                type="button"
                onClick={() => { setMenuOpen((open) => !open); setOpenSubmenu(null); }}
                aria-label="Game settings"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title="Game settings"
                className={`flex h-9 w-9 items-center justify-center rounded-sm bg-[#303234] text-gray-300 transition-colors hover:bg-[#3c3e40] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${menuOpen ? 'bg-[#3c3e40] text-white' : ''}`}
              >
                <Settings size={18} />
              </button>
              <button
                type="button"
                onClick={toggleGameDetails}
                aria-label={showGameDetails ? 'Hide game details' : 'Show game details'}
                aria-expanded={showGameDetails}
                aria-controls={showGameDetails ? 'game-detail-info' : undefined}
                title={showGameDetails ? 'Hide game details' : 'Show game details'}
                className={`flex h-9 w-9 items-center justify-center rounded-sm bg-[#303234] text-gray-300 transition-colors hover:bg-[#3c3e40] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${showGameDetails ? 'bg-[#3c3e40] text-white' : ''}`}
              >
                <Info size={19} />
              </button>
              <button
                type="button"
                onClick={() => onToggleFavorite(game.appId)}
                aria-label={isFavorite ? `Remove ${game.title} from favorites` : `Add ${game.title} to favorites`}
                aria-pressed={isFavorite}
                title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                className={`flex h-9 w-9 items-center justify-center rounded-sm bg-[#303234] transition-colors hover:bg-[#3c3e40] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${isFavorite ? 'text-white' : 'text-gray-300 hover:text-white'}`}
              >
                <Heart size={18} fill={isFavorite ? 'currentColor' : 'none'} />
              </button>

              {menuOpen && (
                <div role="menu" aria-label={`${game.title} options`} className="absolute right-0 top-full mt-2 w-[232px] overflow-hidden border border-white/10 bg-[#25272a] py-1 text-sm shadow-2xl">
                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={openSubmenu === 'add'}
                    onClick={() => { setOpenSubmenu((current) => current === 'add' ? null : 'add'); setCreatingCollection(false); }}
                    className="flex w-full items-center justify-between px-4 py-2.5 text-left text-gray-200 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:bg-white/[0.06]"
                  >
                    Add to <ChevronRight size={15} className={`text-gray-400 transition-transform ${openSubmenu === 'add' ? 'rotate-90' : ''}`} />
                  </button>
                  {openSubmenu === 'add' && (
                    <div role="group" aria-label="Collections" className="border-y border-white/10 bg-[#1d1f21] py-1">
                      {collections.map((collection) => {
                        const isInCollection = collection.gameIds.includes(game.appId);
                        return (
                          <button
                            key={collection.id}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={isInCollection}
                            onClick={() => onToggleCollection(collection.id, game.appId)}
                            className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-xs text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:bg-white/[0.06]"
                          >
                            <span className="truncate">{collection.name}</span>
                            {isInCollection && <Check size={14} className="flex-shrink-0 text-gray-100" />}
                          </button>
                        );
                      })}
                      {creatingCollection ? (
                        <form onSubmit={createCollection} className="flex gap-1.5 px-2 py-2">
                          <input
                            autoFocus
                            value={newCollectionName}
                            onChange={(event) => setNewCollectionName(event.target.value)}
                            maxLength={32}
                            aria-label="New collection name"
                            placeholder="Collection name"
                            className="min-w-0 flex-1 rounded-sm border border-white/10 bg-[#111213] px-2 py-1.5 text-xs text-white outline-none placeholder:text-gray-500 focus:border-white/30"
                          />
                          <button type="submit" aria-label="Create collection" className="flex h-7 w-7 flex-shrink-0 items-center justify-center bg-[#343638] text-gray-100 transition-colors hover:bg-[#444648] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">
                            <Plus size={14} />
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => setCreatingCollection(true)}
                          className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:bg-white/[0.06]"
                        >
                          <Plus size={13} /> Create collection
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={openSubmenu === 'manage'}
                    onClick={() => setOpenSubmenu((current) => current === 'manage' ? null : 'manage')}
                    className="flex w-full items-center justify-between px-4 py-2.5 text-left text-gray-200 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:bg-white/[0.06]"
                  >
                    Manage <ChevronRight size={15} className={`text-gray-400 transition-transform ${openSubmenu === 'manage' ? 'rotate-90' : ''}`} />
                  </button>
                  {openSubmenu === 'manage' && (
                    <div role="group" aria-label="Manage game" className="border-y border-white/10 bg-[#1d1f21] py-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          setOpenSubmenu(null);
                          if (isInLibrary) setConfirmUninstall(true);
                          else onToggleLibrary(game.appId);
                        }}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:bg-white/[0.06]"
                      >
                        <Trash2 size={13} /> {isInLibrary ? 'Uninstall…' : 'Add to library'}
                      </button>
                      <div title="Local file management is not connected in this prototype." className="flex w-full cursor-not-allowed items-center px-4 py-2 text-xs text-gray-600">
                        Browse local files
                      </div>
                    </div>
                  )}
                  <div className="my-1 border-t border-white/10" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={openProperties}
                    className="flex w-full items-center px-4 py-2.5 text-left text-gray-200 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:bg-white/[0.06]"
                  >
                    Properties…
                  </button>
                </div>
              )}
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-x-7 gap-y-3 pr-36 sm:pr-40">
                <button
                  type="button"
                  onClick={() => onToggleRunning(game.appId)}
                  aria-label={isRunning ? `Stop ${game.title}` : `Launch ${game.title}`}
                  className={`inline-flex h-12 min-w-[190px] flex-shrink-0 items-center gap-2.5 rounded-sm px-5 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${isRunning ? 'bg-[#a64141] text-white hover:bg-[#b44a4a]' : 'bg-[#e4e5e6] text-[#171819] hover:bg-white'}`}
                >
                  {isRunning ? <Square size={14} fill="currentColor" strokeWidth={0} /> : <Play size={17} fill="currentColor" strokeWidth={0} />}
                  {isRunning ? 'Stop game' : 'Launch'}
                </button>
                <div className="flex items-center gap-2.5">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-gray-400">Last played</p>
                    <p className="text-sm font-medium text-gray-200">{formatLastPlayed(lastPlayedAt?.[game.appId])}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <Clock3 size={19} className="flex-shrink-0 text-gray-400" />
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-gray-400">Play time</p>
                    <p className="text-sm font-medium text-gray-200">{game.playtime || 'Not recorded'}</p>
                  </div>
                </div>
            </div>
          </div>
        </section>

        {showGameDetails && (
          <section id="game-detail-info" aria-label={`${game.title} information`} className="border-b border-white/10 bg-[#161616]">
            <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', width: 'calc(100% - var(--sidebar-width))' } : undefined} className="grid w-full grid-cols-1 items-start gap-6 px-5 py-4 sm:px-6 md:grid-cols-[128px_minmax(0,1fr)] xl:grid-cols-[136px_minmax(280px,1.3fr)_minmax(190px,0.85fr)_minmax(220px,0.9fr)] xl:gap-8">
              <img
                src={game.localPoster || game.poster || game.image}
                onError={(event) => handleGameImageError(event, game)}
                alt={`${game.title} poster`}
                loading="lazy"
                decoding="async"
                className="mx-auto aspect-[2/3] w-[136px] border border-white/10 object-cover shadow-lg md:mx-0"
              />

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <h1 id="game-detail-title" className={`${typeClass('title')} min-w-0 text-white`}>{game.title}</h1>
                  <span className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-semibold ${isRunning ? 'border-[#739a49]/40 bg-[#739a49]/15 text-[#90bf5c]' : isInLibrary ? 'border-white/10 bg-white/[0.06] text-gray-300' : 'border-white/10 text-gray-400'}`}>
                    {isRunning && <span className="h-1.5 w-1.5 rounded-full bg-[#90bf5c]" />}
                    {isRunning ? 'Running' : isInLibrary ? 'In library' : 'Not in library'}
                  </span>
                </div>
                <p className="mt-3 max-w-4xl text-sm leading-6 text-gray-300">{game.description}</p>
                {gameCollections.length > 0 && (
                  <div className="mt-5 flex flex-wrap gap-2">
                    {gameCollections.map((collection) => (
                      <span key={collection.id} className="inline-flex items-center border border-white/10 px-2.5 py-1 text-xs text-gray-300">{collection.name}</span>
                    ))}
                  </div>
                )}
              </div>

              <dl className="divide-y divide-white/10">
                {identityDetails.map(({ label, value }) => (
                  <div key={label} className="py-2.5 first:pt-0">
                    <dt className="text-xs font-medium text-gray-400">{label}</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-gray-200">{value}</dd>
                  </div>
                ))}
                {gameCollections.length > 0 && (
                  <div className="py-2.5">
                    <dt className="text-xs font-medium text-gray-400">Collections</dt>
                    <dd className="mt-1 flex flex-wrap gap-1.5">
                      {gameCollections.map((collection) => <span key={collection.id} className="border border-white/10 px-2 py-0.5 text-xs text-gray-300">{collection.name}</span>)}
                    </dd>
                  </div>
                )}
              </dl>

              <ul aria-label="Game features and support" className="space-y-3">
                {capabilities.map(({ icon: Icon, label }, index) => (
                  <li key={`${label}-${index}`} className="flex items-center gap-2.5 text-sm text-gray-300">
                    <Icon size={17} className="flex-shrink-0 text-gray-400" />
                    <span>{label}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
      </div>

      {confirmUninstall && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-5" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmUninstall(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="uninstall-title" className="w-full max-w-md border border-white/10 bg-[#202123] p-5 shadow-2xl">
            <h2 id="uninstall-title" className="text-base font-semibold text-white">Uninstall {game.title}?</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">DeadSteam is a library prototype and does not manage game files. This will remove the game from your DeadSteam library only.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmUninstall(false)} className="h-9 px-3 text-sm text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">Cancel</button>
              <button type="button" onClick={finishUninstall} className="h-9 bg-[#743d3d] px-3 text-sm font-medium text-white transition-colors hover:bg-[#8b4545] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">Remove from library</button>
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
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="h-full overflow-y-auto px-4 pb-10 pt-14 sm:px-6 sm:pb-12 sm:pt-16">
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

export default function App() {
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
  const [favoriteGameIds, setFavoriteGameIds] = useState(loadFavoriteGameIds);
  const [collections, setCollections] = useState(loadGameCollections);
  const [lastPlayedAt, setLastPlayedAt] = useState(loadLastPlayedAt);
  const [additionalGames, setAdditionalGames] = useState(loadAdditionalGames);
  const [backendApiUrl, setBackendApiUrl] = useState(loadBackendApiUrl);
  const [selectedGameId, setSelectedGameId] = useState(null);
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
    setSelectedGameId(null);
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
      resizeEndTimer = window.setTimeout(() => {
        root.removeAttribute('data-window-resizing');
      }, 140);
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
    try { window.localStorage.setItem('deadsteam:favorites', JSON.stringify([...favoriteGameIds])); }
    catch { /* Keep favorite controls usable for this session if storage is unavailable. */ }
  }, [favoriteGameIds]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:collections', JSON.stringify(collections)); }
    catch { /* Keep collection controls usable for this session if storage is unavailable. */ }
  }, [collections]);

  useEffect(() => {
    try { window.localStorage.setItem('deadsteam:last-played', JSON.stringify(lastPlayedAt)); }
    catch { /* Keep last-played labels usable for this session if storage is unavailable. */ }
  }, [lastPlayedAt]);

  useEffect(() => {
    try {
      const compactGames = additionalGames.map(({ appId, name, apiImage }) => ({ appId, name, apiImage }));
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
  const toggleLibrary = (gameOrAppId) => {
    const game = typeof gameOrAppId === 'object' && gameOrAppId !== null ? gameOrAppId : null;
    const appId = Number(game ? game.appId : gameOrAppId);
    if (!isValidGameId(appId)) return;
    if (game && !KNOWN_GAME_IDS.has(appId)) {
      setAdditionalGames((current) => {
        if (current.some((existing) => existing.appId === appId)) return current;
        const savedGame = toGame({ appId, name: game.name || game.title || 'Steam game', apiImage: game.apiImage || game.localPoster });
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
  const toggleFavorite = (appId) => {
    setFavoriteGameIds((current) => {
      const next = new Set(current);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
  };
  const toggleGameCollection = (collectionId, appId) => {
    setCollections((current) => current.map((collection) => {
      if (collection.id !== collectionId) return collection;
      const hasGame = collection.gameIds.includes(appId);
      return { ...collection, gameIds: hasGame ? collection.gameIds.filter((id) => id !== appId) : [...collection.gameIds, appId] };
    }));
  };
  const createGameCollection = (appId, name) => {
    const normalizedName = name.trim().slice(0, 32);
    if (!normalizedName) return;
    const id = `collection-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setCollections((current) => {
      const existing = current.find((collection) => collection.name.toLowerCase() === normalizedName.toLowerCase());
      if (existing) {
        if (existing.gameIds.includes(appId)) return current;
        return current.map((collection) => collection.id === existing.id ? { ...collection, gameIds: [...collection.gameIds, appId] } : collection);
      }
      return [...current, { id, name: normalizedName, gameIds: [appId] }];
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
                  src={favoriteGame.poster || favoriteGame.image}
                  onError={(event) => handleGameImageError(event, favoriteGame)}
                  alt={favoriteGame.title}
                  className={`rounded-md object-cover shadow-sm group-hover:brightness-110 transition-[width,height,filter] duration-150 flex-shrink-0 ${sidebarCollapsed ? 'w-10 h-10' : 'w-12 h-16'}`}
                />
                {!sidebarCollapsed && (
                  <>
                    <div className="flex flex-col overflow-hidden flex-1 animate-in fade-in duration-150">
                      <span className={`${typeClass("caption")} text-gray-300 group-hover:text-white transition-colors truncate`}>{favoriteGame.title}</span>
                      <span className={`${typeClass("micro")} ${favoriteIsRunning ? 'text-[#77B12C] font-semibold' : 'text-gray-400'} truncate mt-0.5`}>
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
          <div className="px-3">
            <button
              type="button"
              onClick={() => { navigateToTab('settings'); hover.handlers.onMouseLeave(); }}
              title={sidebarCollapsed ? 'Settings' : undefined}
              className={`w-full flex items-center rounded-lg transition-colors group ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'settings' ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/10 hover:text-white'}`}
            >
              <Settings size={18} className="text-gray-400 group-hover:text-white transition-colors flex-shrink-0" />
              {!sidebarCollapsed && <span className={`${typeClass("caption")} animate-in fade-in duration-150`}>Settings</span>}
            </button>
          </div>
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
              sidebarInset={frostedSidebar}
              autoRotate={autoRotate}
            />
          )}
          {activeTab === 'search' && (
            <SearchView
              featuredGames={featuredGames}
              libraryGameIds={libraryGameIds}
              onToggleLibrary={toggleLibrary}
              backendApiUrl={backendApiUrl}
              sidebarInset={frostedSidebar}
            />
          )}
          {activeTab === 'library' && (
            selectedGameId ? (
              <GameDetailView
                game={featuredGames.find((game) => game.appId === selectedGameId) || featuredGames[0]}
                libraryGameIds={libraryGameIds}
                favoriteGameIds={favoriteGameIds}
                collections={collections}
                lastPlayedAt={lastPlayedAt}
                runningGameIds={runningGameIds}
                onBack={() => setSelectedGameId(null)}
                onToggleRunning={toggleRunning}
                onToggleLibrary={toggleLibrary}
                onToggleFavorite={toggleFavorite}
                onToggleCollection={toggleGameCollection}
                onCreateCollection={createGameCollection}
                sidebarInset={frostedSidebar}
              />
            ) : (
              <LibraryView
                featuredGames={featuredGames}
                libraryGameIds={libraryGameIds}
                runningGameIds={runningGameIds}
                onToggleRunning={toggleRunning}
                onToggleLibrary={toggleLibrary}
                onOpenGame={(game) => setSelectedGameId(game.appId)}
                sidebarInset={frostedSidebar}
              />
            )
          )}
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
