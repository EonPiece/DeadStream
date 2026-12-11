import { setStorageItem } from './storage';

const DIRECT_GAMES_KEY = 'deadstream:direct-games';

export const INSTALLED_NO_EXE_TOOLTIP =
  'Your game is currently being installed or was installed via a 3rd party, so we cannot find the exe. Look through the files via browse files or run setup.';

export function getDirectGames() {
  try {
    const raw = window.localStorage.getItem(DIRECT_GAMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getDirectGame(appId) {
  if (!appId) return null;
  const numId = Number(appId);
  const games = getDirectGames();
  return games.find((g) => Number(g.appId) === numId) || null;
}

export function getDirectGamePath(appId) {
  const game = getDirectGame(appId);
  return game?.executablePath || game?.installPath || null;
}

export function getDirectGameFolderPath(appId) {
  const game = getDirectGame(appId);
  if (game?.installPath) return game.installPath;
  if (game?.executablePath) {
    const norm = game.executablePath.replace(/\//g, '\\');
    const idx = norm.lastIndexOf('\\');
    return idx > 0 ? norm.slice(0, idx) : norm;
  }
  return null;
}

export function getDirectGameExecutablePath(appId) {
  const game = getDirectGame(appId);
  return game?.executablePath || null;
}

export function updateGamePaths(appId, { installPath, executablePath, manualExe, title }) {
  const numId = Number(appId);
  if (!numId) return null;
  const existing = getDirectGame(numId);
  const finalInstallPath = installPath !== undefined ? installPath : (existing?.installPath || '');
  const finalExePath = executablePath !== undefined ? executablePath : (existing?.executablePath || '');

  return saveDirectGame({
    appId: numId,
    title: title || existing?.title,
    installPath: finalInstallPath,
    executablePath: finalExePath,
    ...(manualExe !== undefined ? { manualExe: Boolean(manualExe) } : {}),
    status: 'installed',
    needsRelink: false,
    hasExecutable: Boolean(finalExePath || existing?.hasExecutable),
  });
}

export function resetGamePaths(appId) {
  removeDirectGame(appId);
}

export function isDirectGameInstalled(appId) {
  const game = getDirectGame(appId);
  return game ? game.status === 'installed' : false;
}

function extractBtih(uri) {
  const m = String(uri || '').toLowerCase().match(/urn:btih:([a-z0-9]{32,40})/);
  return m ? m[1] : null;
}

function isTinyHttpErrorPayload(match) {
  if (!match || match.bittorrent) return false;
  const total = Number(match.totalLength || 0);
  const firstPath = (match.files?.[0]?.path || '').toLowerCase();
  return (
    total < 10 * 1024 * 1024 &&
    (firstPath.endsWith('/error') ||
      firstPath.endsWith('\\error') ||
      firstPath.endsWith('.html') ||
      firstPath.endsWith('.htm') ||
      firstPath.endsWith('.xml') ||
      total < 100 * 1024)
  );
}

export function isVerifiedAria2Complete(match) {
  if (!match || match.status !== 'complete') return false;
  const hasFollowedBy = Array.isArray(match.followedBy) && match.followedBy.length > 0;
  if (hasFollowedBy) return false;

  const total = Number(match.totalLength || 0);
  const completed = Number(match.completedLength || 0);
  if (total <= 0 || completed < total) return false;

  if (match.filesVerified === false) return false;

  const firstPath = (match.files?.[0]?.path || '').toLowerCase();
  const btName = (match.bittorrent?.info?.name || '').toLowerCase();
  if (
    (firstPath.includes('[memory]') || firstPath.includes('[metadata]') || btName.includes('[memory]') || btName.includes('[metadata]')) &&
    total < 10 * 1024 * 1024
  ) {
    return false;
  }

  return !isTinyHttpErrorPayload(match);
}

export function saveDirectGame(gameData) {
  if (!gameData || !gameData.appId) return null;
  const numId = Number(gameData.appId);
  const games = getDirectGames();
  const existingIdx = games.findIndex((g) => Number(g.appId) === numId);
  const hasKey = (k) => Object.prototype.hasOwnProperty.call(gameData, k);

  const updatedItem = {
    appId: numId,
    title: gameData.title || (existingIdx >= 0 ? games[existingIdx].title : `Game ${numId}`),
    installPath: gameData.installPath ?? (existingIdx >= 0 ? games[existingIdx].installPath : ''),
    gid: gameData.gid ?? (existingIdx >= 0 ? games[existingIdx].gid : ''),
    status: gameData.status || (existingIdx >= 0 ? games[existingIdx].status : 'downloading'),
    source: gameData.source || (existingIdx >= 0 ? games[existingIdx].source : ''),
    downloadUrl: hasKey('downloadUrl') ? gameData.downloadUrl : (existingIdx >= 0 ? games[existingIdx].downloadUrl : null),
    hasExecutable: hasKey('hasExecutable') ? gameData.hasExecutable : (existingIdx >= 0 ? games[existingIdx].hasExecutable : null),
    executablePath: hasKey('executablePath') ? gameData.executablePath : (existingIdx >= 0 ? games[existingIdx].executablePath : null),
    manualExe: hasKey('manualExe') ? Boolean(gameData.manualExe) : (existingIdx >= 0 ? Boolean(games[existingIdx].manualExe) : false),
    needsRelink: hasKey('needsRelink') ? Boolean(gameData.needsRelink) : (existingIdx >= 0 ? Boolean(games[existingIdx].needsRelink) : false),
    addedAt: gameData.addedAt || (existingIdx >= 0 ? games[existingIdx].addedAt : Date.now()),
    completedAt: hasKey('completedAt') ? gameData.completedAt : (existingIdx >= 0 ? games[existingIdx].completedAt : null),
  };

  let nextGames;
  if (existingIdx >= 0) {
    nextGames = [...games];
    nextGames[existingIdx] = updatedItem;
  } else {
    nextGames = [...games, updatedItem];
  }

  try {
    setStorageItem(DIRECT_GAMES_KEY, JSON.stringify(nextGames));
  } catch (err) {
    console.error('Failed to save direct game:', err);
  }

  window.dispatchEvent(new CustomEvent('deadstream:direct-games-updated', { detail: nextGames }));
  return updatedItem;
}

export function removeDirectGame(appId) {
  if (!appId) return;
  const numId = Number(appId);
  const games = getDirectGames();
  const nextGames = games.filter((g) => Number(g.appId) !== numId);

  try {
    setStorageItem(DIRECT_GAMES_KEY, JSON.stringify(nextGames));
  } catch (err) {
    console.error('Failed to remove direct game:', err);
  }

  window.dispatchEvent(new CustomEvent('deadstream:direct-games-updated', { detail: nextGames }));
}

export async function syncWithAria2List(downloadsList, checkExecutableFn) {
  const snapshotGames = getDirectGames();
  if (snapshotGames.length === 0) return;

  let changed = false;
  const updatedMap = new Map();
  const removedIds = new Set();

  for (let i = 0; i < snapshotGames.length; i++) {
    const game = { ...snapshotGames[i] };

    // Find matching aria2 download
    let match = null;
    if (Array.isArray(downloadsList)) {
      // 1. Direct match by GID or followedBy / following
      match = downloadsList.find((d) => {
        if (game.gid && String(d.gid) === String(game.gid)) return true;
        if (game.gid && d.following && String(d.following) === String(game.gid)) return true;
        if (game.gid && Array.isArray(d.followedBy) && d.followedBy.includes(String(game.gid))) return true;
        return false;
      });

      // If match was a magnet metadata task and it spawned a followedBy task:
      if (match && Array.isArray(match.followedBy) && match.followedBy.length > 0) {
        const nextGid = match.followedBy[0];
        const realTask = downloadsList.find((d) => String(d.gid) === String(nextGid));
        if (realTask) {
          match = realTask;
          if (game.gid !== nextGid) {
            game.gid = nextGid;
            changed = true;
          }
        }
      }

      // 2. Fallback matching by infoHash or exact install directory (never loose substring on completed items)
      if (!match) {
        const normalizePath = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase().trim();
        const gameBtih = extractBtih(game.downloadUrl);
        match = downloadsList.find((d) => {
          if (gameBtih && d.infoHash && String(d.infoHash).toLowerCase() === gameBtih) return true;
          if (gameBtih && Array.isArray(d.files)) {
            const uriBtihMatch = d.files.some((f) =>
              Array.isArray(f.uris) && f.uris.some((u) => extractBtih(u?.uri) === gameBtih)
            );
            if (uriBtihMatch) return true;
          }
          const gamePathNorm = normalizePath(game.installPath);
          const dDirNorm = normalizePath(d.dir);
          if (gamePathNorm && dDirNorm && dDirNorm === gamePathNorm) {
            if (game.status !== 'downloading' || d.status !== 'complete') return true;
          }
          return false;
        });
        if (match && match.gid && match.gid !== game.gid) {
          game.gid = match.gid;
          changed = true;
        }
      }
    }

    let isComplete = false;
    if (match) {
      if (!game.installPath && match.dir) {
        game.installPath = match.dir;
        changed = true;
      }

      const hasFollowedBy = Array.isArray(match.followedBy) && match.followedBy.length > 0;
      const isTinyHtmlError = isTinyHttpErrorPayload(match);

      if (isVerifiedAria2Complete(match)) {
        isComplete = true;
      } else if (match.status === 'complete' && !hasFollowedBy) {
        if (game.status !== 'installed' && game.status !== 'error') {
          game.status = 'error';
          game.completedAt = null;
          changed = true;
        }
      } else if (isTinyHtmlError) {
        if (game.status !== 'error') {
          game.status = 'error';
          game.completedAt = null;
          changed = true;
        }
      } else if (match.status === 'active' || match.status === 'waiting' || match.status === 'paused' || hasFollowedBy) {
        if (game.status !== 'downloading') {
          game.status = 'downloading';
          game.completedAt = null;
          changed = true;
        }
      } else if (match.status === 'error') {
        if (game.status !== 'error') {
          game.status = 'error';
          game.completedAt = null;
          changed = true;
        }
      }
    }

    // Check executable status and directory existence
    if (typeof checkExecutableFn === 'function' && game.installPath) {
      try {
        const check = await checkExecutableFn(Number(game.appId), game.installPath, game.title);
        const found = Boolean(check?.found);

        // A game is ONLY marked installed if it genuinely finished downloading (isComplete)
        // or if it was previously confirmed installed and still has its executable!
        // An empty download folder does NOT mean the game is installed!
        if (isComplete) {
          if (game.status !== 'installed') {
            game.status = 'installed';
            game.completedAt = game.completedAt || Date.now();
            changed = true;
          }
          if (game.hasExecutable !== found) {
            game.hasExecutable = found;
            game.executablePath = check?.executable || null;
            changed = true;
          }
        } else if (game.status === 'installed') {
          if (check && check.directory === null && !found) {
            removedIds.add(Number(game.appId));
            changed = true;
            continue;
          }
          if (game.hasExecutable !== found) {
            game.hasExecutable = found;
            game.executablePath = check?.executable || null;
            changed = true;
          }
        } else if (
          !match &&
          Array.isArray(downloadsList) &&
          game.status === 'downloading' &&
          check &&
          check.directory === null &&
          !found &&
          Date.now() - Number(game.addedAt || 0) > 15000
        ) {
          removedIds.add(Number(game.appId));
          changed = true;
          continue;
        }
      } catch {
        if (isComplete && game.status !== 'installed') {
          game.status = 'installed';
          game.hasExecutable = false;
          changed = true;
        }
      }
    } else if (isComplete && game.status !== 'installed') {
      game.status = 'installed';
      changed = true;
    }

    updatedMap.set(Number(game.appId), game);
  }

  if (changed) {
    const latestGames = getDirectGames();
    const mergedGames = [];
    for (const latest of latestGames) {
      const id = Number(latest.appId);
      if (removedIds.has(id)) continue;
      const synced = updatedMap.get(id);
      if (synced && latest.installPath === snapshotGames.find((g) => Number(g.appId) === id)?.installPath) {
        mergedGames.push(synced);
      } else {
        mergedGames.push(latest);
      }
    }
    try {
      setStorageItem(DIRECT_GAMES_KEY, JSON.stringify(mergedGames));
    } catch {}
    window.dispatchEvent(new CustomEvent('deadstream:direct-games-updated', { detail: mergedGames }));
  }
}
