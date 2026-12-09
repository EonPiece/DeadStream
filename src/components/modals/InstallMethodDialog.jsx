import { invoke } from '@tauri-apps/api/core';
import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  Layers,
  Loader2,
  Radio,
  Search,
} from 'lucide-react';
import { DialogShell } from './DialogShell';
import { aria2Engine } from '../../lib/aria2';
import { saveDirectGame } from '../../lib/directGames';
import { DEFAULT_BACKEND_API_URL } from '../../lib/preferences';
import { useScrollFade } from '../../hooks/useScrollFade';
import SteamIcon from '../../assets/steam-icon.svg';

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
  'deadstreamdownloads',
  'deadstream',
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
      badge: 'Torrent',
      name: name ? name.slice(0, 36) : `Magnet #${index + 1}`,
      badgeColor: 'border-white/20 bg-white/[0.08] text-white',
    };
  }
  if (type === 'locker') {
    try {
      const parsed = new URL(uri);
      return {
        type: 'locker',
        badge: 'Web Locker',
        name: `${parsed.hostname} (Browser Required)`,
        badgeColor: 'border-white/10 bg-white/[0.03] text-gray-400',
      };
    } catch {
      return {
        type: 'locker',
        badge: 'Web Locker',
        name: `Web Host #${index + 1}`,
        badgeColor: 'border-white/10 bg-white/[0.03] text-gray-400',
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
      badgeColor: 'border-white/10 bg-white/[0.04] text-gray-300',
    };
  } catch {
    return {
      type: 'direct',
      badge: 'Direct CDN',
      name: `Direct Mirror #${index + 1}`,
      badgeColor: 'border-white/10 bg-white/[0.04] text-gray-300',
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

  const sourcesRequestIdRef = useRef(0);
  const sourcesAbortRef = useRef(null);

  useEffect(() => {
    return () => {
      sourcesAbortRef.current?.abort();
    };
  }, []);

  const handleOpenOthers = async () => {
    setView('sources');
    await fetchSources(searchQuery || game?.title || '');
  };

  const fetchSources = async (query) => {
    const q = query.trim();
    if (!q) return;
    sourcesAbortRef.current?.abort();
    const controller = new AbortController();
    sourcesAbortRef.current = controller;
    const requestId = ++sourcesRequestIdRef.current;

    setLoadingSources(true);
    setError('');
    try {
      const baseUrl =
        String(backendApiUrl || '')
          .trim()
          .replace(/\/$/, '') || DEFAULT_BACKEND_API_URL;

      let results = [];
      let usedSearchEndpoint = false;

      // 1. Try search endpoint (?title=...)
      try {
        const titleResp = await fetch(
          `${baseUrl}/api/download?title=${encodeURIComponent(q)}`,
          { signal: controller.signal }
        );
        if (titleResp.ok) {
          const data = await titleResp.json();
          if (data.success && Array.isArray(data.results)) {
            results = data.results;
            usedSearchEndpoint = true;
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        // Fall back to source lookups below
      }

      // 2. Fallback: if search endpoint failed or backend expects ?source= (HTTP 400)
      if (!usedSearchEndpoint) {
        const responses = await Promise.all(
          KNOWN_SOURCES.map((sourceId) =>
            fetch(`${baseUrl}/api/download?source=${sourceId}`, { signal: controller.signal })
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

      if (controller.signal.aborted || requestId !== sourcesRequestIdRef.current) return;
      setDownloads(results);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted || requestId !== sourcesRequestIdRef.current) return;
      setError(`Failed to retrieve download sources: ${err.message || err}`);
    } finally {
      if (requestId === sourcesRequestIdRef.current) {
        setLoadingSources(false);
      }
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
    const rawUris = Array.isArray(release.uris) ? release.uris : [];
    const sortedUris = [...rawUris].sort((a, b) => {
      const typeA = getUriType(a);
      const typeB = getUriType(b);
      const score = { torrent: 0, direct: 1, locker: 2 };
      return (score[typeA] ?? 2) - (score[typeB] ?? 2);
    });
    setSelectedRelease({ ...release, uris: sortedUris });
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
          hasExecutable: false,
          executablePath: null,
          needsRelink: false,
          completedAt: null,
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

  // Card classes per view (original View 1 + minimal compact Views 2-4)
  let cardClassName = 'bg-[#2F3030] rounded-xl w-full max-w-lg shadow-2xl flex flex-col overflow-hidden border border-white/5 animate-fade-in';
  if (view === 'sources') {
    cardClassName = 'bg-[#2F3030] rounded-lg w-full max-w-2xl shadow-2xl shadow-black/60 flex flex-col overflow-hidden border border-white/[0.08] animate-fade-in';
  } else if (view === 'confirm') {
    cardClassName = 'bg-[#2F3030] rounded-lg w-full max-w-lg shadow-2xl shadow-black/60 flex flex-col overflow-hidden border border-white/[0.08] animate-fade-in';
  } else if (view === 'success') {
    cardClassName = 'bg-[#2F3030] rounded-lg w-full max-w-md shadow-2xl shadow-black/60 flex flex-col items-center p-6 border border-white/[0.08] animate-pop-in text-center';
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

      {/* VIEW 2: SOURCES LIST */}
      {view === 'sources' && (
        <>
          <div className="px-5 py-3.5 border-b border-white/[0.08]">
            <h2 id="install-method-title" className="text-base font-semibold text-white tracking-tight">
              Available Downloads
            </h2>
            <p className="text-gray-400 text-xs mt-0.5">Select a repack or direct download source</p>
          </div>

          <div className="p-5 flex flex-col gap-3">
            {/* Search Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                fetchSources(searchQuery);
              }}
              className="flex h-9 items-center bg-black/25 border border-white/[0.08] rounded-md px-1 focus-within:border-white/25 transition-colors"
            >
              <Search className="w-3.5 h-3.5 text-gray-400 ml-2 mr-2 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search releases..."
                className="flex-1 bg-transparent border-none outline-none text-white text-xs placeholder-gray-500 min-w-0"
              />
              <button
                type="submit"
                disabled={loadingSources}
                className="h-7 bg-white/[0.08] hover:bg-white/[0.14] text-gray-200 hover:text-white text-xs font-medium px-3 rounded transition-colors ml-1.5 disabled:opacity-50 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                Search
              </button>
            </form>

            {/* Filters */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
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
                        ? 'inline-flex h-6 items-center justify-center rounded border border-white bg-white px-2.5 text-[11px] font-medium leading-none text-[#202020] transition-colors'
                        : 'inline-flex h-6 items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] px-2.5 text-[11px] font-normal leading-none text-gray-400 transition-colors hover:border-white/20 hover:text-white'
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Download Options List */}
            <div ref={sourcesScrollRef} className="flex flex-col gap-2 max-h-[300px] overflow-y-auto pr-1.5 -mr-1.5 scroll-fade">
              {loadingSources ? (
                <div className="flex h-32 flex-col items-center justify-center gap-2 text-gray-400">
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                  <span className="text-xs">Searching download sources…</span>
                </div>
              ) : filteredDownloads.length > 0 ? (
                filteredDownloads.map((release, idx) => {
                  const sourceName = release.sourceName || SOURCE_LABELS[release.source] || release.source;
                  const uriCount = Array.isArray(release.uris) ? release.uris.length : 0;
                  return (
                    <div
                      key={idx}
                      className="border border-white/[0.08] rounded-md px-3.5 py-2.5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-white/[0.02] hover:bg-white/[0.04] transition-colors group"
                    >
                      <div className="flex flex-col gap-1 min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="bg-white/[0.08] text-gray-300 text-[10px] font-semibold px-1.5 py-0.5 rounded tracking-wide uppercase">
                            {sourceName}
                          </span>
                          <span className="text-[11px] text-gray-400 font-medium">
                            {release.fileSize || 'Unknown size'}
                          </span>
                        </div>
                        <h3 className="text-white font-medium text-xs leading-snug truncate" title={release.title}>
                          {release.title}
                        </h3>
                        <div className="flex items-center gap-3.5 text-gray-500 text-[11px]">
                          {release.uploadDate && (
                            <div className="flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              <span>{new Date(release.uploadDate).toLocaleDateString()}</span>
                            </div>
                          )}
                          <div className="flex items-center gap-1">
                            <Layers className="w-3 h-3" />
                            <span>{uriCount} {uriCount === 1 ? 'link' : 'links'}</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSelectRelease(release)}
                        className="w-full sm:w-auto h-7 bg-white text-[#202020] hover:bg-gray-200 active:scale-[0.98] transition-all px-3 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </button>
                    </div>
                  );
                })
              ) : (
                <div className="flex h-32 flex-col items-center justify-center gap-1.5 text-center text-gray-400">
                  <Search className="w-5 h-5 opacity-40" />
                  <p className="text-xs font-medium text-gray-300">No releases found</p>
                  <p className="max-w-xs text-[11px] text-gray-500">
                    Try searching with a shorter title or a different keyword above.
                  </p>
                </div>
              )}

              <div className="h-2 shrink-0 w-full" />
            </div>

            {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
          </div>

          <div className="px-5 py-3 border-t border-white/[0.08] flex justify-between items-center mt-auto">
            <button
              type="button"
              onClick={() => setView('methods')}
              className="h-8 rounded-md px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              Back
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="h-8 rounded-md px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              Cancel
            </button>
          </div>
        </>
      )}

      {/* VIEW 3: CONFIRM DOWNLOAD */}
      {view === 'confirm' && selectedRelease && (
        <>
          <div className="px-5 py-3.5 border-b border-white/[0.08]">
            <h2 id="install-method-title" className="text-base font-semibold text-white tracking-tight">
              Confirm Download
            </h2>
            <p className="text-gray-400 text-xs mt-0.5">Choose a destination folder and mirror</p>
          </div>

          <div className="p-5 flex flex-col gap-3.5">
            {/* Release Info Summary */}
            <div className="border border-white/[0.08] rounded-md px-3.5 py-2.5 bg-white/[0.02] flex flex-col gap-1.5 text-xs">
              <div className="flex justify-between items-start gap-4">
                <span className="text-gray-400 shrink-0">Release</span>
                <span className="text-white font-medium text-right break-words min-w-0" title={selectedRelease.title}>
                  {selectedRelease.title}
                </span>
              </div>
              <div className="flex justify-between items-center gap-4">
                <span className="text-gray-400">Size</span>
                <span className="text-white font-medium tabular-nums">{selectedRelease.fileSize}</span>
              </div>
              <div className="flex justify-between items-center gap-4">
                <span className="text-gray-400">Source</span>
                <span className="text-white font-medium">
                  {selectedRelease.sourceName || SOURCE_LABELS[selectedRelease.source] || selectedRelease.source}
                </span>
              </div>
            </div>

            {/* Destination Folder */}
            <div className="flex flex-col gap-1.5">
              <label className="text-gray-300 text-xs font-medium">Destination Folder</label>
              <div className="flex h-9 items-center bg-black/25 border border-white/[0.08] rounded-md px-1 focus-within:border-white/25 transition-colors">
                <input
                  type="text"
                  value={destinationFolder}
                  onChange={(e) => setDestinationFolder(e.target.value)}
                  className="flex-1 bg-transparent border-none outline-none text-white text-xs px-2.5 truncate min-w-0"
                  placeholder="Select destination folder..."
                />
                <button
                  type="button"
                  onClick={handlePickFolder}
                  className="h-7 bg-white/[0.08] hover:bg-white/[0.14] text-gray-200 hover:text-white text-xs font-medium px-2.5 rounded transition-colors inline-flex items-center gap-1.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-gray-300" />
                  <span>Browse</span>
                </button>
              </div>
            </div>

            {/* Mirror / Link selection if multiple */}
            {Array.isArray(selectedRelease.uris) && selectedRelease.uris.length > 1 && (
              <div className="flex flex-col gap-1.5">
                <label className="text-gray-300 text-xs font-medium">Mirror</label>
                <div ref={mirrorsScrollRef} className="space-y-1 max-h-[132px] overflow-y-auto pr-1 scroll-fade">
                  {selectedRelease.uris.map((uri, idx) => {
                    const info = formatUriInfo(uri, idx);
                    const isSelected = selectedUriIndex === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedUriIndex(idx)}
                        className={`w-full min-h-[32px] flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                          isSelected
                            ? 'bg-white/[0.1] border border-white/25 text-white font-medium'
                            : 'bg-white/[0.02] border border-white/[0.07] text-gray-400 hover:bg-white/[0.05] hover:text-white'
                        }`}
                      >
                        <div className="flex items-center gap-2 truncate pr-2">
                          <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${info.badgeColor} shrink-0`}>
                            {info.badge}
                          </span>
                          <span className="truncate">{info.name}</span>
                        </div>
                        <Radio className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-white' : 'opacity-35'}`} />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Web hoster browser fallback */}
            {(() => {
              const currentChosen = selectedRelease?.uris?.[selectedUriIndex] || selectedRelease?.uris?.[0];
              if (isLinkProtector(currentChosen)) {
                return (
                  <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-md border border-white/[0.1] bg-white/[0.03] text-gray-300 text-xs">
                    <span className="truncate">Host requires browser verification.</span>
                    <button
                      type="button"
                      onClick={() => {
                        if (window.__TAURI_INTERNALS__) {
                          invoke('open_external_url', { url: currentChosen }).catch(console.error);
                        } else {
                          window.open(currentChosen, '_blank');
                        }
                      }}
                      className="h-7 px-2.5 bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.12] text-white rounded text-xs font-medium inline-flex items-center gap-1.5 transition-colors shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Open in Browser</span>
                    </button>
                  </div>
                );
              }
              return null;
            })()}

            {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
          </div>

          <div className="px-5 py-3 border-t border-white/[0.08] flex justify-between items-center mt-auto">
            <button
              type="button"
              onClick={() => setView('sources')}
              className="h-8 rounded-md px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              Back
            </button>
            <button
              type="button"
              onClick={handleStartAria2Download}
              disabled={startingAria2}
              className="h-8 bg-white text-[#202020] hover:bg-gray-200 active:scale-[0.98] transition-all px-3.5 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              {startingAria2 ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Queueing…</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Start Download</span>
                </>
              )}
            </button>
          </div>
        </>
      )}

      {/* VIEW 4: SUCCESS / DOWNLOAD QUEUED */}
      {view === 'success' && (
        <>
          <div className="flex items-center justify-center mb-3">
            <CheckCircle2 className="w-9 h-9 text-emerald-400" strokeWidth={1.75} />
          </div>

          <h2 id="install-method-title" className="text-base font-semibold text-white tracking-tight">
            Download Queued
          </h2>

          <p className="mt-1.5 text-gray-300 text-xs leading-relaxed max-w-sm">
            {selectedRelease?.title || game?.title} has been added to your downloads.
          </p>

          {destinationFolder && (
            <p className="mt-2 text-gray-400 text-[11px] font-mono truncate max-w-full px-2" title={destinationFolder}>
              {destinationFolder}
            </p>
          )}

          <div className="flex items-center justify-center gap-2.5 mt-5 w-full">
            <button
              type="button"
              onClick={onCancel}
              className="h-8 rounded-md border border-white/[0.1] px-3.5 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              Done
            </button>
            {onNavigateToDownloads && (
              <button
                type="button"
                onClick={() => {
                  onNavigateToDownloads();
                  onCancel();
                }}
                className="h-8 bg-white text-[#202020] hover:bg-gray-200 active:scale-[0.98] transition-all px-3.5 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Go to Downloads</span>
              </button>
            )}
          </div>
        </>
      )}
    </DialogShell>
  );
};
