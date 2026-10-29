import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputDir = join(root, 'public', 'steam-games');
const manifestPath = join(root, 'src', 'steamgriddb-art.json');
const apiBase = 'https://www.steamgriddb.com/api/v2';
const games = [
  { appId: 1144200, name: 'Ready or Not' },
  { appId: 4115450, name: 'Phantom Blade Zero' },
  { appId: 2417610, name: 'METAL GEAR SOLID Δ: SNAKE EATER' },
  { appId: 287700, name: 'METAL GEAR SOLID V: THE PHANTOM PAIN' },
  { appId: 4435490, name: 'Call of Duty: Modern Warfare 4' },
  { appId: 1091500, name: 'Cyberpunk 2077' },
  { appId: 1245620, name: 'ELDEN RING' },
  { appId: 1086940, name: "Baldur's Gate 3" },
  { appId: 1172710, name: 'Dune: Awakening' },
  { appId: 553850, name: 'HELLDIVERS 2' },
  { appId: 2358720, name: 'Black Myth: Wukong' },
  { appId: 1174180, name: 'Red Dead Redemption 2' },
];

let apiKey = process.env.STEAMGRIDDB_API_KEY?.trim();
if (!apiKey && process.platform === 'win32') {
  try {
    apiKey = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('STEAMGRIDDB_API_KEY', 'User')"],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  } catch {
    // The process environment remains the portable path on other systems.
  }
}
if (!apiKey) {
  console.error('Set STEAMGRIDDB_API_KEY in your local environment, then run `npm run art:sgdb`.');
  process.exit(1);
}

async function apiGet(path) {
  const response = await fetch(`${apiBase}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.success) {
    const detail = body.errors?.join(', ') || `${response.status} ${response.statusText}`;
    const error = new Error(`SteamGridDB request failed (${detail})`);
    error.status = response.status;
    throw error;
  }
  return body.data ?? [];
}

function rankArtwork(item, targetAspect) {
  const width = Number(item.width) || 0;
  const height = Number(item.height) || 0;
  if (!width || !height) return Number.NEGATIVE_INFINITY;
  const pixelCount = width * height;
  const ratioError = Math.abs(Math.log((width / height) / targetAspect));
  const votes = Math.max(0, Number(item.upvotes) || 0);
  const score = Number(item.score) || 0;
  return Math.log(pixelCount) * 0.5 + Math.log1p(votes) * 0.55 + score * 0.25 - ratioError * 2.5;
}

function bestArtwork(items, targetAspect, minWidth, minHeight) {
  return items
    .filter((item) => item.url && Number(item.width) >= minWidth && Number(item.height) >= minHeight)
    .sort((left, right) => rankArtwork(right, targetAspect) - rankArtwork(left, targetAspect))[0];
}

function extensionFor(url, contentType) {
  const urlExtension = extname(new URL(url).pathname).toLowerCase();
  if (/^\.(png|jpe?g|webp|avif)$/.test(urlExtension)) return urlExtension;
  const mimeExtension = {
    'image/avif': '.avif',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
  }[contentType?.split(';')[0]?.trim().toLowerCase()];
  return mimeExtension || '.png';
}

async function downloadArtwork(item, appId, kind) {
  const response = await fetch(item.url);
  if (!response.ok) throw new Error(`Artwork download failed (${response.status}) for app ${appId}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 30 * 1024 * 1024) {
    throw new Error(`Artwork size is invalid for app ${appId}`);
  }

  const extension = extensionFor(item.url, response.headers.get('content-type'));
  const filename = `${appId}-sgdb-${kind}${extension}`;
  await writeFile(join(outputDir, filename), bytes);
  return {
    path: `/steam-games/${filename}`,
    width: Number(item.width),
    height: Number(item.height),
    sourceUrl: item.url,
  };
}

let manifest = {};
try {
  manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
} catch {
  // A missing or empty manifest is fine; the app retains its bundled art fallback.
}

await mkdir(outputDir, { recursive: true });
let imported = 0;

for (const game of games) {
  const allowMissingGame = (request) => request.catch((error) => {
    if (error.status === 404) return [];
    throw error;
  });
  const [heroes, grids] = await Promise.all([
    allowMissingGame(apiGet(`/heroes/steam/${game.appId}?nsfw=false&humor=false`)),
    allowMissingGame(apiGet(`/grids/steam/${game.appId}?nsfw=false&humor=false`)),
  ]);
  const hero = bestArtwork(heroes, 16 / 9, 1200, 600);
  const grid = bestArtwork(grids, 2 / 3, 500, 700);
  const existing = manifest[game.appId] || {};
  const updated = { ...existing, name: game.name };

  if (hero) updated.hero = await downloadArtwork(hero, game.appId, 'hero');
  if (grid) updated.grid = await downloadArtwork(grid, game.appId, 'grid');
  if (hero || grid) {
    updated.provider = 'SteamGridDB';
    manifest[game.appId] = updated;
    imported += Number(Boolean(hero)) + Number(Boolean(grid));
    console.log(`${game.name}: ${hero ? 'hero' : 'no hero'} · ${grid ? 'grid' : 'no grid'}`);
  } else {
    console.log(`${game.name}: no suitable SteamGridDB artwork found; keeping existing art`);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`Imported ${imported} SteamGridDB images into ${basename(outputDir)}.`);
