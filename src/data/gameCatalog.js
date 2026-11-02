import { withMediaCacheVersion, mediaRouteFor, uniqueArtworkSources } from '../lib/gameMedia';
import { isValidGameId } from '../lib/gameIds';
const steamGridDbArtFiles = import.meta.glob('../steamgriddb-art.json', {
  eager: true,
  import: 'default',
});
const steamGridDbArt = Object.values(steamGridDbArtFiles)[0] || {};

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

export const normalizeGameSearchText = (value) => String(value ?? '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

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

export const toGame = (game) => {
  const appId = Number(game.appId ?? game.id);
  const title = game.name ?? game.title ?? "Steam game";
  const bundledArt = bundledGameArt[appId] || {};
  const sgdbArt = steamGridDbArt[appId] || {};
  const sgdbHero = sgdbArt.hero?.path;
  const sgdbGrid = sgdbArt.grid?.path;
  const media = {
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
    localPoster: media.steamCapsuleUrl,
    localRecent: media.headerUrl,
    steamGridDbHero: sgdbHero,
    steamGridDbGrid: sgdbGrid,
    artworkFallbacks: {
      poster: uniqueArtworkSources(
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
        media.steamCapsuleUrl,
        bundledArt.header,
        bundledArt.recent,
        bundledArt.background,
        sgdbHero,
      ),
      hero: uniqueArtworkSources(
        media.heroUrl,
        media.headerUrl,
        media.steamCapsuleUrl,
        sgdbHero,
        bundledHeroSources,
      ),
      any: uniqueArtworkSources(
        media.heroUrl,
        media.headerUrl,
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

export const REAL_GAME_FALLBACK = FALLBACK_GAMES.map(toGame);

export const DEADSTEAM_NEWS_ITEMS = [
  { ...REAL_GAME_FALLBACK.find((game) => game.appId === 1172710), id: "dune-added", game: "Dune: Awakening", title: "Added to your library", category: "COLLECTION UPDATE" },
  { ...REAL_GAME_FALLBACK.find((game) => game.appId === 1144200), id: "ready-added", game: "Ready or Not", title: "Ready to launch from your collection", category: "LIBRARY UPDATE" },
  { ...REAL_GAME_FALLBACK.find((game) => game.appId === 287700), id: "metal-gear-added", game: "METAL GEAR SOLID V: THE PHANTOM PAIN", title: "Added to your library", category: "NEW ARRIVAL" },
];

export const KNOWN_GAME_IDS = new Set(FALLBACK_GAMES.map((game) => game.appId));

export const loadAdditionalGames = () => {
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

export const normalizeApiGameItems = (items, localGames = []) => {
  const localGamesById = new Map(localGames.map((game) => [game.appId, game]));
  return items.flatMap((item) => {
    const appId = Number(item?.appId ?? item?.appid ?? item?.id);
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!isValidGameId(appId) || !name) return [];
    const localGame = localGamesById.get(appId);
    return [toGame({
      ...(localGame || {}),
      ...item,
      media: undefined,
      appId,
      id: appId,
      name: name.slice(0, 120),
    })];
  });
};
