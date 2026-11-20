import { invoke } from '@tauri-apps/api/core';
import { useState, useEffect, useMemo } from 'react';
import {
  Download,
  FolderOpen,
  Loader2,
  Radio,
} from 'lucide-react';
import { DialogShell } from './DialogShell';
import { aria2Engine } from '../../lib/aria2';
import { saveDirectGame } from '../../lib/directGames';
import { useScrollFade } from '../../hooks/useScrollFade';
import SteamIcon from '../../../steam-svgrepo-com.svg';

const KNOWN_SOURCES = [
  'steamrip',
  'fitgirl',
  'dodi',
  'onlinefix',
  'freegog',
  'insaneramzes',
  'iggames',
  'ankergames',
  'rexagames',
];

const SOURCE_LABELS = {
  steamrip: 'SteamRip',
  fitgirl: 'FitGirl',
  dodi: 'DODI',
  onlinefix: 'OnlineFix',
  freegog: 'FreeGOG',
  insaneramzes: 'InsaneRamZes',
  iggames: 'IGGames',
  ankergames: 'AnkerGames',
  rexagames: 'RexaGames',
};

const GENERIC_FOLDER_NAMES = new Set([
  'downloads',
  'download',
  'games',
  'game',
  'documents',
  'desktop',
  'my games',
  'steam',
  'deadsteamdownloads',
  'deadsteam',
]);

function sanitizeFolderName(name) {
  if (!name) return 'Game';
  return name
    .replace(/[:\/\\*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function appendGameFolderIfGeneric(folderPath, gameTitle) {
  if (!folderPath) return folderPath;
  const cleanTitle = sanitizeFolderName(gameTitle);
  if (!cleanTitle) return folderPath;

  const normalized = folderPath.replace(/[\\/]+$/, '');
  const separator = normalized.includes('/') && !normalized.includes('\\') ? '/' : '\\';
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  const lastFolder = parts[parts.length - 1]?.toLowerCase() || '';

  // Prevent duplicate subfolder if already ending with game title
  if (parts[parts.length - 1]?.toLowerCase() === cleanTitle.toLowerCase()) {
    return folderPath;
  }

  if (GENERIC_FOLDER_NAMES.has(lastFolder)) {
    return `${normalized}${separator}${cleanTitle}`;
  }
  return folderPath;
}

function normalizeTitle(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchDownloads(downloadsList, query, sourceId, sourceName) {
  const normQuery = normalizeTitle(query);
  if (!normQuery) return [];
  const tokens = normQuery.split(' ').filter(Boolean);
  const matched = [];

  for (const item of downloadsList) {
    if (!item?.title) continue;
    const normTitle = normalizeTitle(item.title);
    const matchesAllTokens = tokens.length > 0 && tokens.every((token) => normTitle.includes(token));
    const directIncludes = normTitle.includes(normQuery);

    if (directIncludes || matchesAllTokens) {
      matched.push({
        source: sourceId,
        sourceName: sourceName || SOURCE_LABELS[sourceId] || sourceId,
        title: item.title,
        fileSize: item.fileSize || 'Unknown',
        uploadDate: item.uploadDate || null,
        uris: Array.isArray(item.uris) ? item.uris : [],
      });
    }
  }
  return matched;
}

const KNOWN_WEB_HOSTERS = [
  'filecrypt',
  'cpmlink',
  'pastebin',
  'shrinkearn',
  'ouo.io',
  'ouo.press',
  'cuty.io',
  'linkvertise',
  'rapidgator',
  '1fichier',
  'ddownload',
  'nitroflare',
  'turbobit',
  'katfile',
  'rosefile',
  'hexupload',
  'multiup',
  'mega.nz',
];

function isLinkProtector(uri = '') {
  if (!uri || typeof uri !== 'string') return false;
  const lower = uri.toLowerCase();
  return KNOWN_WEB_HOSTERS.some((host) => lower.includes(host));
}

function getUriType(uri = '') {
  if (!uri || typeof uri !== 'string') return 'direct';
  const lower = uri.toLowerCase();
  if (lower.startsWith('magnet:') || lower.endsWith('.torrent')) {
    return 'torrent';
  }
  if (isLinkProtector(uri)) {
    return 'locker';
  }
  return 'direct';
}

function formatUriInfo(uri = '', index = 0) {
  const type = getUriType(uri);
  if (type === 'torrent') {
    const dnMatch = uri.match(/[?&]dn=([^&]+)/);
    const name = dnMatch ? decodeURIComponent(dnMatch[1].replace(/\+/g, ' ')) : '';
    return {
      type: 'torrent',
      badge: 'BitTorrent P2P',
      name: name ? name.slice(0, 36) : `Magnet #${index + 1}`,
      badgeColor: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
    };
  }
  if (type === 'locker') {
    try {
      const parsed = new URL(uri);
      return {
        type: 'locker',
        badge: 'Web Locker',
        name: `${parsed.hostname} (Browser Required)`,
        badgeColor: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      };
    } catch {
      return {
        type: 'locker',
        badge: 'Web Locker',
        name: `Web Host #${index + 1}`,
        badgeColor: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      };
    }
  }
  try {
    const parsed = new URL(uri);
    const filename = parsed.pathname.split('/').filter(Boolean).pop();
    return {
      type: 'direct',
      badge: 'Direct CDN',
      name: filename && filename.length < 32 ? `${parsed.hostname} (${filename})` : `${parsed.hostname} (Direct)`,
      badgeColor: 'border-blue-500/30 bg-blue-500/10 text-blue-300',
    };
  } catch {
    return {
      type: 'direct',
      badge: 'Direct CDN',
      name: `Direct Mirror #${index + 1}`,
      badgeColor: 'border-blue-500/30 bg-blue-500/10 text-blue-300',
    };
  }
}

function formatUriLabel(uri = '', index = 0) {
  const info = formatUriInfo(uri, index);
  return `[${info.badge}] ${info.name}`;
}

export const InstallMethodDialog = ({
  game,
  backendApiUrl,
  onNavigateToDownloads,
  onCancel,
}) => {
  const [view, setView] = useState('methods'); // 'methods' | 'sources' | 'confirm' | 'success'
  const [error, setError] = useState('');
  const [openingSteam, setOpeningSteam] = useState(false);

  // Sources search state
  const [searchQuery, setSearchQuery] = useState('');
  const [activeSourceFilter, setActiveSourceFilter] = useState('all');
  const [downloads, setDownloads] = useState([]);
  const [loadingSources, setLoadingSources] = useState(false);

  // Selected download state
  const [selectedRelease, setSelectedRelease] = useState(null);
  const [selectedUriIndex, setSelectedUriIndex] = useState(0);
  const [destinationFolder, setDestinationFolder] = useState('');
  const [startingAria2, setStartingAria2] = useState(false);

  // Initialize game title & default download destination
  useEffect(() => {
    if (game) {
      const initialTitle = game.title || game.name || '';
      setSearchQuery(initialTitle);
      setError('');
      setView('methods');
      setSelectedRelease(null);
      setSelectedUriIndex(0);
    }
  }, [game]);

  useEffect(() => {
    if (window.__TAURI_INTERNALS__) {
      aria2Engine
        .getDefaultDownloadDirectory()
        .then((dir) => {
          const gameTitle = game?.title || game?.name || '';
          const withGame = appendGameFolderIfGeneric(dir, gameTitle);
          setDestinationFolder(withGame);
        })
        .catch(() => {});
    }
  }, [game]);

  const openSteamInstall = async () => {
    if (!game || openingSteam) return;
    setOpeningSteam(true);
    setError('');
    try {
      await invoke('open_steam_install', { appId: Number(game.appId) });
      onCancel();
    } catch (cause) {
      setError(String(cause?.message || cause || 'Could not open Steam.'));
    } finally {
      setOpeningSteam(false);
    }
  };

  const handleOpenOthers = async () => {
    setView('sources');
    await fetchSources(searchQuery || game?.title || '');
  };

  const fetchSources = async (query) => {
    const q = query.trim();
    if (!q) return;
    setLoadingSources(true);
    setError('');
    try {
      const baseUrl =
        String(backendApiUrl || '')
          .trim()
          .replace(/\/$/, '') || 'http://127.0.0.1:3000';

      let results = [];
      let usedSearchEndpoint = false;

      // 1. Try search endpoint (?title=...)
      try {
        const titleResp = await fetch(
          `${baseUrl}/api/download?title=${encodeURIComponent(q)}`
        );
        if (titleResp.ok) {
          const data = await titleResp.json();
          if (data.success && Array.isArray(data.results)) {
            results = data.results;
            usedSearchEndpoint = true;
          }
        }
      } catch {
        // Fall back to source lookups below
      }

      // 2. Fallback: if search endpoint failed or backend expects ?source= (HTTP 400)
      if (!usedSearchEndpoint) {
        const responses = await Promise.all(
          KNOWN_SOURCES.map((sourceId) =>
            fetch(`${baseUrl}/api/download?source=${sourceId}`)
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null)
          )
        );

        for (let i = 0; i < KNOWN_SOURCES.length; i++) {
          const res = responses[i];
          const sourceId = KNOWN_SOURCES[i];
          if (res?.success && res.source?.downloads) {
            const matched = matchDownloads(
              res.source.downloads,
              q,
              sourceId,
              res.source.name || SOURCE_LABELS[sourceId] || sourceId
            );
            results.push(...matched);
          }
        }
      }

      setDownloads(results);
    } catch (err) {
      setError(`Failed to retrieve download sources: ${err.message || err}`);
    } finally {
      setLoadingSources(false);
    }
  };

  const availableSourceFilters = useMemo(() => {
    const set = new Set();
    for (const d of downloads) {
      if (d.source) set.add(d.source.toLowerCase());
    }
    return ['all', ...Array.from(set)];
  }, [downloads]);

  const filteredDownloads = useMemo(() => {
    if (activeSourceFilter === 'all') return downloads;
    return downloads.filter(
      (d) => String(d.source).toLowerCase() === activeSourceFilter
    );
  }, [downloads, activeSourceFilter]);

  const sourcesScrollRef = useScrollFade([view, filteredDownloads]);
  const mirrorsScrollRef = useScrollFade([view, selectedRelease?.uris]);

  const handleSelectRelease = (release) => {
    setSelectedRelease(release);
    const rawUris = Array.isArray(release.uris) ? release.uris : [];
    const sortedUris = [...rawUris].sort((a, b) => {
      const typeA = getUriType(a);
      const typeB = getUriType(b);
      const score = { torrent: 0, direct: 1, locker: 2 };
      return (score[typeA] ?? 2) - (score[typeB] ?? 2);
    });
    release.uris = sortedUris;
    setSelectedUriIndex(0);
    setError('');
    setDestinationFolder((prev) => {
      const gameTitle = game?.title || game?.name || release?.title || '';
      return appendGameFolderIfGeneric(prev, gameTitle);
    });
    setView('confirm');
  };

  const handlePickFolder = async () => {
    try {
      const picked = await aria2Engine.pickDownloadFolder();
      if (picked) {
        const gameTitle = game?.title || game?.name || selectedRelease?.title || '';
        const withGame = appendGameFolderIfGeneric(picked, gameTitle);
        setDestinationFolder(withGame);
      }
    } catch (err) {
      console.error('Failed to pick destination folder:', err);
    }
  };

  const handleStartAria2Download = async () => {
    if (!selectedRelease) return;
    const uris = selectedRelease.uris || [];
    const chosenUri = uris[selectedUriIndex] || uris[0];
    if (!chosenUri) {
      setError('No valid download URL available for this release.');
      return;
    }

    if (isLinkProtector(chosenUri)) {
      setError(
        'This mirror is a web file locker requiring browser verification / captcha. Please choose a BitTorrent or Direct mirror above, or open this link in your browser.'
      );
      return;
    }

    setStartingAria2(true);
    setError('');
    try {
      const gid = await aria2Engine.addDownload({
        urls: [chosenUri],
        destination: destinationFolder || null,
        fileName: null,
      });

      if (game && game.appId) {
        saveDirectGame({
          appId: Number(game.appId),
          title: game.title || game.name,
          installPath: destinationFolder || '',
          gid: gid || '',
          status: 'downloading',
          source: selectedRelease.source || '',
          downloadUrl: chosenUri,
          addedAt: Date.now(),
        });
      }

      setView('success');
    } catch (err) {
      setError(String(err?.message || err || 'Failed to queue download.'));
    } finally {
      setStartingAria2(false);
    }
  };

  // Card classes per view matching user specs
  let cardClassName = 'bg-[#2F3030] rounded-xl w-full max-w-lg shadow-2xl flex flex-col overflow-hidden border border-white/5 animate-fade-in';
  if (view === 'sources') {
    cardClassName = 'bg-[#2F3030] rounded-xl w-full max-w-2xl shadow-2xl flex flex-col overflow-hidden border border-white/5 animate-fade-in';
  } else if (view === 'confirm') {
    cardClassName = 'bg-[#2F3030] rounded-xl w-full max-w-xl shadow-2xl flex flex-col overflow-hidden border border-white/5 animate-fade-in';
  } else if (view === 'success') {
    cardClassName = 'bg-[#2F3030] rounded-xl w-full max-w-lg shadow-2xl flex flex-col items-center p-10 border border-white/5 animate-pop-in text-center';
  }

  return (
    <DialogShell
      open={Boolean(game)}
      onDismiss={onCancel}
      labelledBy="install-method-title"
      className={cardClassName}
    >
      {/* VIEW 1: METHODS (Steam vs Others) - No outlines */}
      {view === 'methods' && (
        <div className="p-7 flex flex-col gap-6">
          <header className="text-center">
            <h2 id="install-method-title" className="text-xl font-semibold tracking-tight text-white">
              Installing {game?.title}
            </h2>
            <p className="mt-1 text-sm text-gray-400">Choose your installation method</p>
          </header>

          <div className="grid grid-cols-2 gap-4">
            {/* Steam Install Button - No outline */}
            <button
              type="button"
              onClick={openSteamInstall}
              disabled={openingSteam}
              className="group flex min-h-[150px] flex-col items-center justify-center gap-3.5 rounded-xl bg-transparent p-6 text-center transition-all hover:bg-white/[0.06] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60"
            >
              <img
                src={SteamIcon}
                alt=""
                aria-hidden="true"
                className="h-14 w-14 object-contain opacity-90 transition-transform group-hover:scale-110"
              />
              <span className="text-base font-semibold text-white">
                {openingSteam ? 'Opening Steam…' : 'Steam'}
              </span>
            </button>

            {/* Direct & Repacks Button - No outline, no icon background */}
            <button
              type="button"
              onClick={handleOpenOthers}
              className="group flex min-h-[150px] flex-col items-center justify-center gap-3.5 rounded-xl bg-transparent p-6 text-center transition-all hover:bg-white/[0.06] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <Download size={42} strokeWidth={1.8} className="text-white transition-transform group-hover:scale-110" />
              <span className="text-base font-semibold text-white">
                Direct &amp; Repacks
              </span>
            </button>
          </div>

          {error && <p role="alert" className="text-center text-sm text-red-300">{error}</p>}

          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="text-gray-400 hover:text-white text-sm font-medium transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* VIEW 2: SOURCES LIST - Compact */}
      {view === 'sources' && (
        <>
          {/* Header Section (Edge-to-edge border) */}
          <div className="px-6 py-4 border-b border-white/10">
            <h2 id="install-method-title" className="text-lg font-semibold text-white tracking-tight">
              Available Downloads
            </h2>
            <p className="text-gray-400 text-xs mt-0.5">Select a repack or direct download source</p>
          </div>

          {/* Content Section */}
          <div className="p-6 flex flex-col gap-4">
            {/* Search Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                fetchSources(searchQuery);
              }}
              className="flex items-center bg-black/20 border border-white/10 rounded-lg p-1.5 focus-within:border-white/30 focus-within:bg-black/30 transition-colors"
            >
              <div className="pl-3 pr-2 text-gray-400">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              </div>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search games..."
                className="flex-1 bg-transparent border-none outline-none text-white text-xs placeholder-gray-500 py-1"
              />
              <button
                type="submit"
                disabled={loadingSources}
                className="bg-[#404141] hover:bg-[#4a4b4b] text-gray-200 text-xs font-medium px-3.5 py-1 rounded-md transition-colors ml-2 disabled:opacity-50"
              >
                Search
              </button>
            </form>

            {/* Filters / Pills */}
            <div className="flex flex-wrap items-center gap-2">
              {availableSourceFilters.map((s) => {
                const isSelected = activeSourceFilter === s;
                const label = s === 'all' ? 'All Sources' : SOURCE_LABELS[s] || s;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setActiveSourceFilter(s)}
                    className={
                      isSelected
                        ? 'bg-white text-black px-3 py-1 rounded-md text-xs font-semibold shadow-sm transition-transform active:scale-95'
                        : 'bg-transparent border border-white/10 text-gray-400 hover:text-white hover:border-white/30 px-3 py-1 rounded-md text-xs font-medium transition-all active:scale-95'
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Download Options List */}
            <div ref={sourcesScrollRef} className="flex flex-col gap-3 max-h-[310px] overflow-y-auto pr-2 -mr-2 scroll-fade">
              {loadingSources ? (
                <div className="flex h-36 flex-col items-center justify-center gap-2 text-gray-400">
                  <Loader2 className="w-5 h-5 animate-spin text-white" />
                  <span className="text-xs">Searching download sources…</span>
                </div>
              ) : filteredDownloads.length > 0 ? (
                filteredDownloads.map((release, idx) => {
                  const sourceName = release.sourceName || SOURCE_LABELS[release.source] || release.source;
                  const uriCount = Array.isArray(release.uris) ? release.uris.length : 0;
                  return (
                    <div
                      key={idx}
                      className="border border-white/10 rounded-lg p-3.5 sm:p-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-white/[0.02] hover:bg-white/[0.04] transition-colors group"
                    >
                      <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                        <div className="flex items-center gap-2.5">
                          <span className="bg-white/10 text-gray-300 text-[10px] font-bold px-1.5 py-0.5 rounded tracking-wide uppercase">
                            {sourceName}
                          </span>
                          <span className="text-xs text-gray-300 font-medium">
                            {release.fileSize || 'Unknown size'}
                          </span>
                        </div>
                        <h3 className="text-white font-medium text-sm leading-snug group-hover:text-white transition-colors">
                          {release.title}
                        </h3>
                        <div className="flex items-center gap-4 text-gray-500 text-[11px] font-medium">
                          {release.uploadDate && (
                            <div className="flex items-center gap-1">
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                              </svg>
                              <span>{new Date(release.uploadDate).toLocaleDateString()}</span>
                            </div>
                          )}
                          <div className="flex items-center gap-1">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                            </svg>
                            <span>{uriCount} {uriCount === 1 ? 'link' : 'links'}</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSelectRelease(release)}
                        className="w-full sm:w-auto bg-white text-black hover:bg-gray-200 active:scale-95 transition-all px-4 py-2 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm shrink-0"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                        <span>Download</span>
                      </button>
                    </div>
                  );
                })
              ) : (
                <div className="flex h-36 flex-col items-center justify-center gap-1.5 text-center text-gray-400">
                  <svg className="w-7 h-7 opacity-40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <p className="text-xs font-medium text-gray-300">No releases found</p>
                  <p className="max-w-xs text-[11px] text-gray-500">
                    Try searching with a shorter title or a different keyword above.
                  </p>
                </div>
              )}

              {/* Spacer */}
              <div className="h-4 shrink-0 w-full" />
            </div>

            {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
          </div>

          {/* Footer Section */}
          <div className="px-6 pb-4 pt-1 flex justify-between items-center mt-auto">
            <button
              type="button"
              onClick={() => setView('methods')}
              className="text-gray-400 hover:text-white text-xs font-medium transition-colors"
            >
              Back
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="text-gray-400 hover:text-white text-xs font-medium transition-colors"
            >
              Cancel
            </button>
          </div>
        </>
      )}

      {/* VIEW 3: CONFIRM DOWNLOAD (Exact layout requested) */}
      {view === 'confirm' && selectedRelease && (
        <>
          {/* Header Section (Edge-to-edge border) */}
          <div className="px-8 py-6 border-b border-white/10">
            <h2 id="install-method-title" className="text-xl font-semibold text-white tracking-tight">
              Confirm Download
            </h2>
            <p className="text-gray-400 text-sm mt-1">Configure download destination folder and mirror</p>
          </div>

          {/* Content Section */}
          <div className="p-8 flex flex-col gap-7">
            {/* Release Info Box */}
            <div className="border border-white/10 rounded-xl p-5 bg-white/[0.02] flex flex-col gap-3.5">
              <div className="flex justify-between items-center text-[14px]">
                <span className="text-gray-400 font-medium">Release:</span>
                <span className="text-white font-semibold text-right truncate ml-4" title={selectedRelease.title}>
                  {selectedRelease.title}
                </span>
              </div>
              <div className="flex justify-between items-center text-[14px]">
                <span className="text-gray-400 font-medium">Size:</span>
                <span className="text-white font-semibold">{selectedRelease.fileSize}</span>
              </div>
              <div className="flex justify-between items-center text-[14px]">
                <span className="text-gray-400 font-medium">Source:</span>
                <span className="text-white font-semibold capitalize">{selectedRelease.source}</span>
              </div>
            </div>

            {/* Destination Folder Configuration */}
            <div className="flex flex-col gap-2.5">
              <label className="text-white text-sm font-medium">Download Destination Folder</label>
              <div className="flex items-center bg-black/20 border border-white/10 rounded-lg p-1 focus-within:border-white/30 focus-within:bg-black/30 transition-colors group">
                <input
                  type="text"
                  value={destinationFolder}
                  onChange={(e) => setDestinationFolder(e.target.value)}
                  className="flex-1 bg-transparent border-none outline-none text-white text-sm px-3 py-1 font-medium truncate"
                  placeholder="Select destination folder..."
                />
                <button
                  type="button"
                  onClick={handlePickFolder}
                  className="bg-[#404141] hover:bg-[#4a4b4b] text-gray-200 text-sm font-medium px-3 py-1.5 rounded-md transition-colors flex items-center gap-2 border border-white/5 shadow-sm shrink-0"
                >
                  <svg className="w-4 h-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                  </svg>
                  <span>Browse</span>
                </button>
              </div>
            </div>

            {/* Mirror / URI selection if multiple */}
            {Array.isArray(selectedRelease.uris) && selectedRelease.uris.length > 1 && (
              <div className="flex flex-col gap-2.5">
                <label className="text-white text-sm font-medium">Download Mirror / Link</label>
                <div ref={mirrorsScrollRef} className="space-y-1.5 max-h-[140px] overflow-y-auto pr-1.5 scroll-fade">
                  {selectedRelease.uris.map((uri, idx) => {
                    const info = formatUriInfo(uri, idx);
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedUriIndex(idx)}
                        className={`w-full flex items-center justify-between rounded-lg p-2.5 text-left text-xs transition-colors ${
                          selectedUriIndex === idx
                            ? 'bg-white/10 border border-white/30 text-white font-medium'
                            : 'bg-white/[0.02] border border-white/10 text-gray-400 hover:bg-white/[0.05] hover:text-white'
                        }`}
                      >
                        <div className="flex items-center gap-2 truncate pr-2">
                          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${info.badgeColor} shrink-0`}>
                            {info.badge}
                          </span>
                          <span className="truncate">{info.name}</span>
                        </div>
                        <Radio className={`w-3.5 h-3.5 shrink-0 ${selectedUriIndex === idx ? 'text-white' : 'opacity-40'}`} />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Web hoster browser fallback button */}
            {(() => {
              const currentChosen = selectedRelease?.uris?.[selectedUriIndex] || selectedRelease?.uris?.[0];
              if (isLinkProtector(currentChosen)) {
                return (
                  <div className="flex items-center justify-between gap-3 p-3 rounded-lg border border-amber-500/25 bg-amber-500/10 text-amber-200 text-xs">
                    <span className="truncate">This host requires browser verification / captcha.</span>
                    <button
                      type="button"
                      onClick={() => {
                        if (window.__TAURI_INTERNALS__) {
                          invoke('open_external_url', { url: currentChosen }).catch(console.error);
                        } else {
                          window.open(currentChosen, '_blank');
                        }
                      }}
                      className="px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-amber-200 rounded font-medium transition-colors shrink-0"
                    >
                      Open in Browser
                    </button>
                  </div>
                );
              }
              return null;
            })()}

            {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
          </div>

          {/* Footer Section */}
          <div className="px-8 pb-6 flex justify-between items-center mt-auto">
            <button
              type="button"
              onClick={() => setView('sources')}
              className="text-gray-400 hover:text-white text-sm font-medium transition-colors"
            >
              Back
            </button>
            <button
              type="button"
              onClick={handleStartAria2Download}
              disabled={startingAria2}
              className="bg-white text-black hover:bg-gray-200 active:scale-95 transition-all px-5 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2.5 shadow-sm disabled:opacity-60"
            >
              {startingAria2 ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Queueing…</span>
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  <span>Start Download</span>
                </>
              )}
            </button>
          </div>
        </>
      )}

      {/* VIEW 4: SUCCESS / DOWNLOAD QUEUED (Exact layout requested) */}
      {view === 'success' && (
        <>
          {/* Success Icon */}
          <div className="w-16 h-16 rounded-full flex items-center justify-center mb-6">
            <svg className="w-12 h-12 text-green-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10"></circle>
              <path d="M9 12l2 2 4-4"></path>
            </svg>
          </div>

          {/* Title */}
          <h2 id="install-method-title" className="text-2xl font-normal text-white tracking-tight mb-3">
            Download Queued!
          </h2>

          {/* Description */}
          <p className="text-gray-300 text-[15px] font-normal leading-relaxed max-w-md">
            {selectedRelease?.title || game?.title} has been added to your downloads.
          </p>

          {/* Folder Info */}
          {destinationFolder && (
            <p className="text-gray-400 text-sm mt-3 font-normal truncate max-w-md">
              Folder: {destinationFolder}
            </p>
          )}

          {/* Actions */}
          <div className="flex items-center justify-center gap-4 mt-8 w-full">
            {onNavigateToDownloads && (
              <button
                type="button"
                onClick={() => {
                  onNavigateToDownloads();
                  onCancel();
                }}
                className="bg-white text-black hover:bg-gray-200 active:scale-95 transition-all px-5 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2.5 shadow-sm"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"></path>
                </svg>
                <span>Go to Downloads</span>
              </button>
            )}
            <button
              type="button"
              onClick={onCancel}
              className="bg-transparent border border-white/20 text-white hover:bg-white/10 active:scale-95 transition-all px-6 py-2.5 rounded-lg text-sm font-medium"
            >
              Done
            </button>
          </div>
        </>
      )}
    </DialogShell>
  );
};
