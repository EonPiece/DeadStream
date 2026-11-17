const DIRECT_GAMES_KEY = 'deadsteam:direct-games';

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

export function updateGamePaths(appId, { installPath, executablePath, title }) {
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
    status: 'installed',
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

export function saveDirectGame(gameData) {
  if (!gameData || !gameData.appId) return null;
  const numId = Number(gameData.appId);
  const games = getDirectGames();
  const existingIdx = games.findIndex((g) => Number(g.appId) === numId);

  const updatedItem = {
    appId: numId,
    title: gameData.title || (existingIdx >= 0 ? games[existingIdx].title : `Game ${numId}`),
    installPath: gameData.installPath ?? (existingIdx >= 0 ? games[existingIdx].installPath : ''),
    gid: gameData.gid ?? (existingIdx >= 0 ? games[existingIdx].gid : ''),
    status: gameData.status || (existingIdx >= 0 ? games[existingIdx].status : 'downloading'),
    source: gameData.source || (existingIdx >= 0 ? games[existingIdx].source : ''),
    hasExecutable: gameData.hasExecutable ?? (existingIdx >= 0 ? games[existingIdx].hasExecutable : null),
    executablePath: gameData.executablePath ?? (existingIdx >= 0 ? games[existingIdx].executablePath : null),
    addedAt: gameData.addedAt || (existingIdx >= 0 ? games[existingIdx].addedAt : Date.now()),
    completedAt: gameData.completedAt ?? (existingIdx >= 0 ? games[existingIdx].completedAt : null),
  };

  let nextGames;
  if (existingIdx >= 0) {
    nextGames = [...games];
    nextGames[existingIdx] = updatedItem;
  } else {
    nextGames = [...games, updatedItem];
  }

  try {
    window.localStorage.setItem(DIRECT_GAMES_KEY, JSON.stringify(nextGames));
  } catch (err) {
    console.error('Failed to save direct game:', err);
  }

  window.dispatchEvent(new CustomEvent('deadsteam:direct-games-updated', { detail: nextGames }));
  return updatedItem;
}

export function removeDirectGame(appId) {
  if (!appId) return;
  const numId = Number(appId);
  const games = getDirectGames();
  const nextGames = games.filter((g) => Number(g.appId) !== numId);

  try {
    window.localStorage.setItem(DIRECT_GAMES_KEY, JSON.stringify(nextGames));
  } catch (err) {
    console.error('Failed to remove direct game:', err);
  }

  window.dispatchEvent(new CustomEvent('deadsteam:direct-games-updated', { detail: nextGames }));
}

export async function syncWithAria2List(downloadsList, checkExecutableFn) {
  const directGames = getDirectGames();
  if (directGames.length === 0) return;

  let changed = false;
  const updatedGames = [...directGames];

  for (let i = 0; i < updatedGames.length; i++) {
    const game = { ...updatedGames[i] };

    // Find matching aria2 download
    let match = null;
    if (Array.isArray(downloadsList)) {
      match = downloadsList.find((d) => {
        if (game.gid && String(d.gid) === String(game.gid)) return true;
        const gamePathNorm = (game.installPath || '').replace(/\\/g, '/').toLowerCase().trim();
        const dDirNorm = (d.dir || '').replace(/\\/g, '/').toLowerCase().trim();
        if (gamePathNorm && dDirNorm && (dDirNorm === gamePathNorm || gamePathNorm.startsWith(dDirNorm) || dDirNorm.startsWith(gamePathNorm))) return true;
        const firstFile = d.files?.[0]?.path ? d.files[0].path.replace(/\\/g, '/').toLowerCase() : '';
        if (gamePathNorm && firstFile && firstFile.includes(gamePathNorm)) return true;
        const gameTitleNorm = (game.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const downloadName = (d.bittorrent?.info?.name || d.files?.[0]?.path || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (gameTitleNorm.length > 4 && downloadName.includes(gameTitleNorm)) return true;
        return false;
      });
    }

    let isComplete = false;
    let isDownloading = false;
    if (match) {
      if (!game.installPath && match.dir) {
        game.installPath = match.dir;
        changed = true;
      }

      if (match.status === 'complete' || (Number(match.totalLength) > 0 && match.totalLength === match.completedLength)) {
        isComplete = true;
      } else if (match.status === 'active' || match.status === 'waiting' || match.status === 'paused') {
        isDownloading = true;
      }
    }

    if (isDownloading && game.status !== 'installed') {
      if (game.status !== 'downloading') {
        game.status = 'downloading';
        changed = true;
      }
    }

    // Check executable status and directory existence
    if (typeof checkExecutableFn === 'function' && game.installPath) {
      try {
        const check = await checkExecutableFn(Number(game.appId), game.installPath, game.title);
        const dirExists = Boolean(check?.directory);
        const found = Boolean(check?.found);

        if (isComplete || (dirExists && !isDownloading)) {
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
      game.hasExecutable = false;
      changed = true;
    }

    updatedGames[i] = game;
  }

  if (changed) {
    try {
      window.localStorage.setItem(DIRECT_GAMES_KEY, JSON.stringify(updatedGames));
    } catch {}
    window.dispatchEvent(new CustomEvent('deadsteam:direct-games-updated', { detail: updatedGames }));
  }
}
