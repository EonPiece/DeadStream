import { isValidGameId } from './gameIds';
import { toGame } from '../data/gameCatalog';

export const DEFAULT_BACKEND_API_URL = 'https://deadstream-backend.unt1tletalks.workers.dev';

export const sanitizeBackendUrl = (url) => {
  const clean = String(url || DEFAULT_BACKEND_API_URL).trim().replace(/\/+$/, '');
  return clean.replace(
    /deadsteam-backend\.unt1tletalks\.workers\.dev/g,
    'deadstream-backend.unt1tletalks.workers.dev',
  );
};

export const loadBackendApiUrl = () => {
  try {
    let stored = window.localStorage.getItem('deadstream:backend-api-url');
    if (!stored) {
      stored = window.localStorage.getItem('deadsteam:backend-api-url');
    }
    if (stored) {
      const hadTypo = stored.includes('deadsteam-backend.unt1tletalks.workers.dev');
      stored = sanitizeBackendUrl(stored);
      if (hadTypo) {
        try {
          window.localStorage.setItem('deadstream:backend-api-url', stored);
          window.localStorage.removeItem('deadsteam:backend-api-url');
        } catch {}
      }
      if (/^https?:\/\//i.test(stored) && !stored.includes('127.0.0.1:3000') && !stored.includes('localhost:3000')) {
        return stored;
      }
    }
  } catch {
    // Use the production backend default if preferences are unavailable.
  }
  return DEFAULT_BACKEND_API_URL;
};

export const loadBooleanPreference = (key, fallback = false) => {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : stored === 'true';
  } catch {
    return fallback;
  }
};

export const loadStartupPage = () => {
  try {
    const stored = window.localStorage.getItem('deadstream:startup-page');
    return ['home', 'search', 'library', 'lobbies'].includes(stored) ? stored : 'home';
  } catch {
    return 'home';
  }
};

export const loadLibraryGameIds = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadstream:library') || 'null');
    if (Array.isArray(saved)) {
      return new Set(saved.map(Number).filter(isValidGameId));
    }
  } catch {
    // Keep the default collection available if local storage is unavailable or malformed.
  }
  return new Set();
};

export const loadHiddenLuaAppIds = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadstream:hidden-lua-apps') || '[]');
    return Array.isArray(saved) ? new Set(saved.map(Number).filter(isValidGameId)) : new Set();
  } catch {
    return new Set();
  }
};

export const loadFavoriteGameIds = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadstream:favorites') || 'null');
    if (Array.isArray(saved)) {
      return new Set(saved.map(Number).filter(isValidGameId));
    }
  } catch {
    // Keep the default favorite available if local storage is unavailable or malformed.
  }
  return new Set();
};

export const STEAM_LIBRARY_CACHE_KEY = 'deadstream:local-steam-library-v3';

export const STEAM_APP_DETAILS_CACHE_KEY = 'deadstream:steam-app-details';

export const formatSteamPlaytime = (minutes) => {
  const totalMinutes = Number(minutes);
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return 'No playtime recorded';
  if (totalMinutes < 60) return `${Math.round(totalMinutes)} min`;
  return `${(totalMinutes / 60).toFixed(1)} hrs`;
};

export const normalizeLocalSteamGame = (game) => {
  const appId = Number(game?.appId);
  if (!isValidGameId(appId) || typeof game?.name !== 'string' || !game.name.trim()) return null;
  const playtimeMinutes = Number(game.playtimeMinutes) || 0;
  return toGame({
    ...game,
    appId,
    name: game.name.trim(),
    playtimeMinutes,
    playtimeTwoWeeksMinutes: Number(game.playtimeTwoWeeksMinutes) || 0,
    playtime: formatSteamPlaytime(playtimeMinutes),
  });
};

export const loadCachedSteamLibrary = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STEAM_LIBRARY_CACHE_KEY) || 'null');
    if (!saved || typeof saved.steamFound !== 'boolean' || !Array.isArray(saved.recentGames)) return null;
    const luaAppIds = Array.isArray(saved.luaAppIds)
      ? saved.luaAppIds
      : Array.isArray(saved.appIds)
        ? saved.appIds
        : Array.isArray(saved.games)
          ? saved.games.map((game) => game?.appId)
          : [];
    return {
      ...saved,
      luaAppIds: [...new Set(luaAppIds.map(Number).filter(isValidGameId))],
      libraryAppIds: Array.isArray(saved.libraryAppIds)
        ? [...new Set(saved.libraryAppIds.map(Number).filter(isValidGameId))]
        : Array.isArray(saved.installedAppIds)
          ? [...new Set(saved.installedAppIds.map(Number).filter(isValidGameId))]
          : [],
      installedAppIds: Array.isArray(saved.installedAppIds) ? [...new Set(saved.installedAppIds.map(Number).filter(isValidGameId))] : [],
      gameStats: Array.isArray(saved.gameStats) ? saved.gameStats.filter((game) => isValidGameId(game?.appId)) : [],
      recentGames: saved.recentGames.filter((game) => isValidGameId(game?.appId) && Number(game?.lastPlayedAt) > 0),
    };
  } catch {
    return null;
  }
};

export const loadCachedSteamAppDetails = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STEAM_APP_DETAILS_CACHE_KEY) || '{}');
    const artworkSaved = JSON.parse(window.localStorage.getItem('deadstream:steam-artwork-links:v2') || '{}');
    const merged = {};
    if (artworkSaved && typeof artworkSaved === 'object' && !Array.isArray(artworkSaved)) {
      for (const [appId, entry] of Object.entries(artworkSaved)) {
        if (isValidGameId(appId) && typeof entry?.name === 'string' && entry.name.trim() &&
            !entry.name.startsWith('Steam game ') && !entry.name.startsWith('Game ') && !entry.name.startsWith('Juego ')) {
          merged[appId] = { appId: Number(appId), name: entry.name.trim(), lookupSucceeded: true };
        }
      }
    }
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [appId, game] of Object.entries(saved)) {
        if (isValidGameId(appId) && typeof game?.name === 'string' && game.name.trim() &&
            !game.name.startsWith('Steam game ') && !game.name.startsWith('Game ') && !game.name.startsWith('Juego ')) {
          merged[appId] = { ...(merged[appId] || {}), ...game, appId: Number(appId), name: game.name.trim() };
        }
      }
    }
    return merged;
  } catch {
    return {};
  }
};

export const initialSteamScanStatus = () => {
  const cached = loadCachedSteamLibrary();
  return cached?.steamFound ? 'cached' : 'loading';
};

export const loadCustomSteamFolder = () => {
  try {
    return window.localStorage.getItem('deadstream:custom-steam-folder') || '';
  } catch {
    return '';
  }
};

export const loadLastPlayedAt = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem('deadstream:last-played') || '{}');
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

export const formatLastPlayed = (timestamp) => {
  if (!timestamp) return 'Not recorded';
  const playedOn = new Date(Number(timestamp));
  if (Number.isNaN(playedOn.getTime())) return 'Not recorded';
  const today = new Date();
  if (playedOn.toDateString() === today.toDateString()) return 'Today';
  return playedOn.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

export const DISCORD_RPC_SETTINGS_KEY = 'deadstream:discord-rpc-settings';

export const DEFAULT_DISCORD_RPC_SETTINGS = {
  enabled: true,
  clientId: '1578037348434837524',
  showPageStatus: true,
  showGameStatus: true,
  showGameNameAsActivity: true,
  showGameArtwork: true,
  showSmallLogo: true,
  showElapsedTime: true,
  showButton: true,
  buttonLabel: 'Get DeadStream',
  buttonUrl: 'https://deadstream.gg',
  homeText: 'Browsing Homepage',
  searchText: 'Searching Games',
  libraryText: 'Browsing Library',
  downloadsText: 'Managing Downloads',
  settingsText: 'Configuring Settings',
  idleText: 'In DeadStream',
  browsingStateText: '',
  playingPrefix: 'Playing',
  playingStateText: 'In Game',
  largeLogoUrl: 'https://deadstream.gg/logo.png',
};

export const loadDiscordRpcSettings = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(DISCORD_RPC_SETTINGS_KEY) || 'null');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      return { ...DEFAULT_DISCORD_RPC_SETTINGS, ...saved };
    }
  } catch {
    // Fall back to default Discord RPC settings if storage is unavailable or malformed.
  }
  return { ...DEFAULT_DISCORD_RPC_SETTINGS };
};
