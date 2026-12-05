import { withMediaCacheVersion, mediaRouteFor, uniqueArtworkSources } from '../lib/gameMedia';
import { isValidGameId } from '../lib/gameIds';

export const toGame = (game = {}) => {
  const appId = Number(game.appId ?? game.id);
  const title = typeof game.name === 'string' && game.name.trim()
    ? game.name.trim()
    : typeof game.title === 'string' && game.title.trim()
      ? game.title.trim()
      : `Steam game ${appId}`;
  const media = {
    steamCapsuleUrl: withMediaCacheVersion(game.media?.steamCapsuleUrl || mediaRouteFor('steam-capsule', appId)),
    headerUrl: withMediaCacheVersion(game.media?.headerUrl || mediaRouteFor('header', appId)),
    heroUrl: withMediaCacheVersion(game.media?.heroUrl || mediaRouteFor('hero', appId)),
    ...(typeof game.media?.logoUrl === 'string' && game.media.logoUrl.trim()
      ? { logoUrl: withMediaCacheVersion(game.media.logoUrl.trim()) }
      : {}),
  };

  return {
    ...game,
    id: appId,
    appId,
    name: title,
    title,
    description: game.description || `Explore ${title}.`,
    media,
    image: media.heroUrl,
    poster: media.steamCapsuleUrl,
    steamPoster: media.steamCapsuleUrl,
    fallbackPoster: media.steamCapsuleUrl,
    headerImage: media.headerUrl,
    libraryHeaderImage: media.headerUrl,
    libraryHeroImage: media.heroUrl,
    localBackground: media.heroUrl,
    localHeader: media.headerUrl,
    localPoster: media.steamCapsuleUrl,
    localRecent: media.headerUrl,
    artworkFallbacks: {
      poster: uniqueArtworkSources(media.steamCapsuleUrl, media.headerUrl, media.heroUrl),
      'steam-poster': uniqueArtworkSources(media.steamCapsuleUrl, media.headerUrl, media.heroUrl),
      header: uniqueArtworkSources(media.headerUrl, media.heroUrl, media.steamCapsuleUrl),
      hero: uniqueArtworkSources(media.heroUrl, media.headerUrl, media.steamCapsuleUrl),
      any: uniqueArtworkSources(media.heroUrl, media.headerUrl, media.steamCapsuleUrl),
    },
    genres: Array.isArray(game.genres) ? game.genres : [],
  };
};

export const normalizeApiGameItems = (items, localGames = []) => {
  const localGamesById = new Map(localGames.map((game) => [Number(game.appId), game]));
  return items.flatMap((item) => {
    const appId = Number(item?.appId ?? item?.appid ?? item?.id);
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!isValidGameId(appId) || !name) return [];
    const localGame = localGamesById.get(appId);
    return [toGame({
      ...(localGame || {}),
      ...item,
      media: item.media || localGame?.media,
      appId,
      id: appId,
      name: name.slice(0, 120),
    })];
  });
};
