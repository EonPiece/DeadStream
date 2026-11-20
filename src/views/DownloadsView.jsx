import { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Download,
  Play,
  Pause,
  Trash2,
  CheckCircle2,
  Clock,
  ArrowDownCircle,
  FolderOpen,
  TrendingUp,
  AlertCircle,
  RotateCcw,
  Radio,
  Loader2,
  Compass,
  CheckCheck,
  HardDrive,
  Activity,
  Layers,
  Sparkles,
} from 'lucide-react';
import { Area, AreaChart, CartesianGrid, XAxis } from 'recharts';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { typeClass } from '../components/ui/Button';
import { aria2Engine } from '../lib/aria2';
import { getDirectGames, removeDirectGame, saveDirectGame } from '../lib/directGames';

const chartConfig = {
  network: {
    label: "Network",
    color: "#3b82f6",
  },
  disk: {
    label: "Disk",
    color: "#22c55e",
  },
};

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!n || isNaN(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatSpeed(bytesPerSec) {
  const n = Number(bytesPerSec);
  if (!n || isNaN(n) || n <= 0) return '0 B/s';
  return `${formatBytes(n)}/s`;
}

function formatETA(seconds) {
  const s = Math.round(Number(seconds));
  if (!s || isNaN(s) || s <= 0 || !isFinite(s)) return '';
  if (s < 60) return `${s}s remaining`;
  const m = Math.floor(s / 60);
  const remainingSecs = s % 60;
  if (m < 60) return `${m}m ${remainingSecs}s remaining`;
  const h = Math.floor(m / 60);
  const remainingMins = m % 60;
  return `${h}h ${remainingMins}m remaining`;
}

function getDownloadErrorMessage(item) {
  if (item?.errorMessage && item.errorMessage.trim()) return item.errorMessage.trim();
  const code = Number(item?.errorCode);
  switch (code) {
    case 1: return 'Unknown network error.';
    case 2: return 'Download timed out. Remote host stopped responding.';
    case 3:
    case 4: return 'Resource not found (404). File may have been removed or link expired.';
    case 5: return 'Download speed fell below minimum threshold.';
    case 6: return 'Network connection interrupted.';
    case 7: return 'Unfinished download segments remaining.';
    case 8: return 'Remote server does not support resume.';
    case 9: return 'Not enough disk space on target drive.';
    case 12: return 'Target file already exists on disk.';
    case 16: return 'Disk write or file I/O error occurred.';
    case 18: return 'DNS resolution failed. Host could not be resolved.';
    case 23: return 'HTTP authorization required.';
    case 28: return 'Server returned error (host rate-limited or temporarily unavailable).';
    case 29: return 'Server returned 403 Forbidden (download link expired).';
    case 32: return 'Checksum integrity verification failed.';
    default: return item?.errorCode ? `Download interrupted (Error ${item.errorCode})` : 'Download interrupted.';
  }
}

function getCleanDirName(dirPath) {
  if (!dirPath) return '';
  const parts = dirPath.replace(/\\/g, '/').split('/').filter(Boolean);
  const last = parts.pop() || '';
  const generic = ['downloads', 'temp', 'deadsteam', 'deadsteamdownloads', 'games'];
  if (generic.includes(last.toLowerCase())) return '';
  return last;
}

function isJunkName(name) {
  if (!name || typeof name !== 'string') return true;
  const t = name.trim();
  if (t.startsWith('[') || t.includes('[METADATA]') || t.includes('[MEMORY]')) return true;
  if (/^[a-fA-F0-9]{20,}$/.test(t)) return true;
  return false;
}

function getDownloadName(item, directGames = []) {
  if (item.title && typeof item.title === 'string' && !isJunkName(item.title)) {
    return item.title;
  }
  if (item.bittorrent?.info?.name && !isJunkName(item.bittorrent.info.name)) {
    return item.bittorrent.info.name;
  }
  if (Array.isArray(directGames) && directGames.length > 0) {
    const directMatch = directGames.find((g) => {
      if (item.appId && Number(g.appId) === Number(item.appId)) return true;
      if (g.gid && String(g.gid) === String(item.gid)) return true;
      if (g.gid && item.following && String(g.gid) === String(item.following)) return true;
      if (g.gid && Array.isArray(item.followedBy) && item.followedBy.includes(String(g.gid))) return true;
      const gPathNorm = (g.installPath || '').replace(/\\/g, '/').toLowerCase().trim();
      const iDirNorm = (item.dir || '').replace(/\\/g, '/').toLowerCase().trim();
      if (gPathNorm && iDirNorm && (gPathNorm === iDirNorm || gPathNorm.startsWith(iDirNorm) || iDirNorm.startsWith(gPathNorm))) return true;
      return false;
    });
    if (directMatch?.title) {
      return directMatch.title;
    }
  }
  const cleanDir = getCleanDirName(item.dir);
  if (cleanDir && !isJunkName(cleanDir)) {
    return cleanDir;
  }
  if (Array.isArray(item.files) && item.files.length > 0) {
    const rawPath = item.files[0]?.path || '';
    if (rawPath) {
      const parts = rawPath.replace(/\\/g, '/').split('/').filter(Boolean);
      const filename = parts.pop();
      if (filename && !isJunkName(filename)) return filename;
    }
  }
  if (Boolean(item.bittorrent) || (item.status === 'active' && Number(item.totalLength || 0) === 0)) {
    return 'Resolving Game Metadata...';
  }
  return `Game Download #${item.gid}`;
}

export const DownloadsView = ({ sidebarInset = false, isActive = true, onNavigate }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);

  const [downloads, setDownloads] = useState([]);
  const [directGames, setDirectGames] = useState(() => getDirectGames());
  const [actionPending, setActionPending] = useState(() => new Map());
  const [speedHistory, setSpeedHistory] = useState(() => Array(30).fill(0));
  const [diskHistory, setDiskHistory] = useState(() => Array(30).fill(0));
  const [currentDiskSpeed, setCurrentDiskSpeed] = useState(0);
  const peakSpeedRef = useRef(0);
  const lastSampleRef = useRef({ time: Date.now(), completed: 0 });
  const pendingOverridesRef = useRef(new Map());
  const consecutiveEmptyCountRef = useRef(0);

  useEffect(() => {
    const handleDirectUpdate = (e) => {
      if (Array.isArray(e.detail)) setDirectGames(e.detail);
      else setDirectGames(getDirectGames());
    };
    window.addEventListener('deadsteam:direct-games-updated', handleDirectUpdate);
    return () => window.removeEventListener('deadsteam:direct-games-updated', handleDirectUpdate);
  }, []);

  const fetchDownloads = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const list = await aria2Engine.listDownloads();
      const currentDirect = getDirectGames();
      setDirectGames(currentDirect);

      if (Array.isArray(list)) {
        if (list.length === 0 && downloads.length > 0) {
          // If downloads were active and list suddenly returns empty without user cancellation,
          // require two consecutive empty polls before dropping downloads to avoid transient RPC query blips
          consecutiveEmptyCountRef.current += 1;
          if (consecutiveEmptyCountRef.current < 2) {
            return;
          }
        } else {
          consecutiveEmptyCountRef.current = 0;
        }

        // Merge with pending user action overrides to ensure instant response without UI jitter
        const merged = list
          .filter((d) => {
            const pending = pendingOverridesRef.current.get(String(d.gid));
            return pending?.status !== 'removed';
          })
          .map((d) => {
            const pending = pendingOverridesRef.current.get(String(d.gid));
            if (pending) {
              if (
                d.status === pending.status ||
                (pending.status === 'active' && (d.status === 'active' || d.status === 'waiting')) ||
                (pending.status === 'paused' && (d.status === 'paused' || d.status === 'waiting'))
              ) {
                // aria2 engine confirmed the new state, clear override
                pendingOverridesRef.current.delete(String(d.gid));
                return d;
              }
              return { ...d, ...pending };
            }
            return d;
          });

        setDownloads(merged);

        // Update real-time aggregate speed
        const currentSpeed = merged.reduce(
          (acc, d) => acc + (d.status === 'active' ? Number(d.downloadSpeed || 0) : 0),
          0
        );

        if (currentSpeed > peakSpeedRef.current) {
          peakSpeedRef.current = currentSpeed;
        }

        setSpeedHistory((prev) => {
          const next = [...prev.slice(1), currentSpeed];
          return next;
        });

        // Compute disk write activity
        const now = Date.now();
        const timeDelta = Math.max((now - lastSampleRef.current.time) / 1000, 0.5);
        const totalCompleted = merged.reduce(
          (acc, d) => acc + (d.status === 'active' ? Number(d.completedLength || 0) : 0),
          0
        );

        let diskRate = 0;
        if (lastSampleRef.current.completed > 0 && totalCompleted >= lastSampleRef.current.completed) {
          diskRate = Math.round((totalCompleted - lastSampleRef.current.completed) / timeDelta);
        } else if (currentSpeed > 0) {
          diskRate = currentSpeed;
        }

        const effectiveDiskRate = diskRate > 0 ? diskRate : (currentSpeed > 0 ? currentSpeed : 0);
        lastSampleRef.current = { time: now, completed: totalCompleted };

        setCurrentDiskSpeed(effectiveDiskRate);
        setDiskHistory((prev) => [...prev.slice(1), effectiveDiskRate]);
      }
    } catch {
      // In web fallback or engine idle, silence polling errors
    }
  }, [downloads.length]);

  // Poll when active
  useEffect(() => {
    if (!isActive) return;

    fetchDownloads();
    const interval = setInterval(fetchDownloads, 1500);
    return () => clearInterval(interval);
  }, [isActive, fetchDownloads]);

  const handlePause = async (gid) => {
    const gidStr = String(gid);
    setActionPending((prev) => new Map(prev).set(gidStr, 'pausing'));
    try {
      await aria2Engine.pause(gid);
      pendingOverridesRef.current.set(gidStr, { status: 'paused', downloadSpeed: '0' });
      await fetchDownloads();
    } catch (err) {
      console.error('Failed to pause download:', err);
      pendingOverridesRef.current.delete(gidStr);
      await fetchDownloads();
    } finally {
      setActionPending((prev) => {
        const next = new Map(prev);
        next.delete(gidStr);
        return next;
      });
    }
  };

  const handleResume = async (gid) => {
    const gidStr = String(gid);
    setActionPending((prev) => new Map(prev).set(gidStr, 'resuming'));
    try {
      await aria2Engine.resume(gid);
      pendingOverridesRef.current.set(gidStr, { status: 'active' });
      await fetchDownloads();
    } catch (err) {
      console.warn('Resume via unpause failed:', err);
      pendingOverridesRef.current.delete(gidStr);
      await fetchDownloads();
    } finally {
      setActionPending((prev) => {
        const next = new Map(prev);
        next.delete(gidStr);
        return next;
      });
    }
  };

  const handlePrioritize = async (gid) => {
    const gidStr = String(gid);
    setActionPending((prev) => new Map(prev).set(gidStr, 'resuming'));
    try {
      await aria2Engine.prioritize(gid);
      pendingOverridesRef.current.set(gidStr, { status: 'active' });
      await fetchDownloads();
    } catch (err) {
      console.warn('Prioritize failed, falling back to resume:', err);
      try {
        await aria2Engine.resume(gid);
        pendingOverridesRef.current.set(gidStr, { status: 'active' });
        await fetchDownloads();
      } catch (resumeErr) {
        console.error('Failed to resume/prioritize download:', resumeErr);
        pendingOverridesRef.current.delete(gidStr);
      }
      await fetchDownloads();
    } finally {
      setActionPending((prev) => {
        const next = new Map(prev);
        next.delete(gidStr);
        return next;
      });
    }
  };

  const handleRetryDownload = async (item) => {
    const gid = item.gid;
    const gidStr = String(gid);
    setActionPending((prev) => new Map(prev).set(gidStr, 'retrying'));
    pendingOverridesRef.current.set(gidStr, { status: 'active' });
    setDownloads((prev) =>
      prev.map((d) => (String(d.gid) === gidStr ? { ...d, status: 'active', errorMessage: '' } : d))
    );

    try {
      let recovered = false;
      // 1. If not direct-only, try aria2 native retry first
      if (!item.isDirectSync) {
        try {
          const retriedGid = await aria2Engine.retry(gid);
          if (retriedGid) {
            recovered = true;
            pendingOverridesRef.current.delete(gidStr);
            pendingOverridesRef.current.set(String(retriedGid), { status: 'active' });
          }
        } catch (e) {
          console.warn('Aria2 retry returned error, attempting fallback:', e);
        }
      }

      // 2. If aria2 retry did not recover it, check directGames for source URL to re-add
      if (!recovered) {
        const games = getDirectGames();
        const match = games.find((g) => {
          if (item.appId && Number(g.appId) === Number(item.appId)) return true;
          if (g.gid && String(g.gid) === gidStr) return true;
          return false;
        });

        if (match?.downloadUrl) {
          const newGid = await aria2Engine.addDownload({
            urls: [match.downloadUrl],
            destination: match.installPath || item.dir || null,
            fileName: null,
          });
          if (newGid) {
            recovered = true;
            saveDirectGame({
              appId: Number(match.appId),
              gid: newGid,
              status: 'downloading',
            });
            pendingOverridesRef.current.delete(gidStr);
            pendingOverridesRef.current.set(String(newGid), { status: 'active' });
          }
        } else if (!item.isDirectSync) {
          await aria2Engine.resume(gid);
          recovered = true;
        }
      }

      await fetchDownloads();
    } catch (err) {
      console.error('All retry attempts failed for download:', err);
      pendingOverridesRef.current.delete(gidStr);
      await fetchDownloads();
    } finally {
      setActionPending((prev) => {
        const next = new Map(prev);
        next.delete(gidStr);
        return next;
      });
    }
  };

  const handleCancelOrRemove = async (item) => {
    const gid = item.gid;
    const gidStr = String(gid);
    setActionPending((prev) => new Map(prev).set(gidStr, 'canceling'));
    pendingOverridesRef.current.set(gidStr, { status: 'removed' });
    if (Array.isArray(item.followedBy)) {
      item.followedBy.forEach((f) => pendingOverridesRef.current.set(String(f), { status: 'removed' }));
    }
    if (item.following) {
      pendingOverridesRef.current.set(String(item.following), { status: 'removed' });
    }

    setDownloads((prev) =>
      prev.filter(
        (d) =>
          String(d.gid) !== gidStr &&
          (!Array.isArray(d.followedBy) || !d.followedBy.map(String).includes(gidStr)) &&
          String(d.following) !== gidStr
      )
    );

    // Also remove from directGames if tracked
    try {
      const games = getDirectGames();
      const match = games.find((g) => {
        if (item.appId && Number(g.appId) === Number(item.appId)) return true;
        if (g.gid && String(g.gid) === gidStr) return true;
        if (g.gid && item.following && String(g.gid) === String(item.following)) return true;
        if (g.gid && Array.isArray(item.followedBy) && item.followedBy.map(String).includes(String(g.gid))) return true;
        return false;
      });
      if (match?.appId) {
        removeDirectGame(match.appId);
      }
    } catch (e) {
      console.warn('Failed to clean directGames entry:', e);
    }

    try {
      if (!item.isDirectSync) {
        await aria2Engine.cancel(gid, true);
        await aria2Engine.removeResult(gid);
      }
      await fetchDownloads();
    } catch (err) {
      console.error('Failed to cancel or remove download:', err);
      await fetchDownloads();
    } finally {
      pendingOverridesRef.current.delete(gidStr);
      setActionPending((prev) => {
        const next = new Map(prev);
        next.delete(gidStr);
        return next;
      });
    }
  };

  const handlePauseAll = async () => {
    try {
      await aria2Engine.pauseAll();
      await fetchDownloads();
    } catch (err) {
      console.warn('Failed to pause all downloads:', err);
    }
  };

  const handleResumeAll = async () => {
    try {
      await aria2Engine.resumeAll();
      await fetchDownloads();
    } catch (err) {
      console.warn('Failed to resume all downloads:', err);
    }
  };

  const handleClearCompleted = async () => {
    try {
      await aria2Engine.purgeCompleted();
      await fetchDownloads();
    } catch (err) {
      console.warn('Failed to purge completed:', err);
    }
  };

  const handleOpenFolder = async (customPath = null) => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      if (customPath) {
        await invoke('open_game_folder', {
          appId: 0,
          steamFolder: null,
          customPath,
        });
      } else {
        await aria2Engine.openDownloadDirectory();
      }
    } catch (err) {
      console.warn('Failed to open directory:', err);
    }
  };

  // Compute aggregate totals
  const totalDownloadSpeed = useMemo(() => {
    return downloads.reduce(
      (acc, d) => acc + (d.status === 'active' ? Number(d.downloadSpeed || 0) : 0),
      0
    );
  }, [downloads]);

  // Separate downloads into Active (Hero), Queued, and Completed
  const { activeItem, queuedItems, completedItems, visibleDownloadsCount } = useMemo(() => {
    // 1. Filter out parent metadata tasks that spawned a child download,
    // and finished 0-byte or metadata placeholder downloads that are not real completed games
    const visibleDownloads = downloads.filter((d) => {
      // If this task spawned a followed child task, only hide the parent if the child download is ACTUALLY present in the list;
      // never hide prematurely or the entire download page will vanish!
      const hasFollowedBy = Array.isArray(d.followedBy) && d.followedBy.length > 0;
      if (hasFollowedBy) {
        const childExists = downloads.some((c) =>
          d.followedBy.map(String).includes(String(c.gid))
        );
        if (childExists) {
          return false;
        }
        // If child doesn't exist yet, keep parent alive so the download page doesn't vanish
        return true;
      }

      // Detect if an HTTP direct download completed with an error HTML page or tiny invalid response
      if (d.status === 'complete' && !d.bittorrent) {
        const total = Number(d.totalLength || 0);
        const filePath = d.files?.[0]?.path ? d.files[0].path.toLowerCase() : '';
        if (total < 10 * 1024 * 1024 && (filePath.endsWith('/error') || filePath.endsWith('\\error') || filePath.endsWith('.html') || filePath.endsWith('.htm') || total < 100 * 1024)) {
          d.status = 'error';
          d.errorCode = d.errorCode || '28';
          d.errorMessage = d.errorMessage || 'Mirror link expired or blocked (Referrer required). Try another mirror or torrent.';
        }
      }

      if (d.status === 'complete') {
        const total = Number(d.totalLength || 0);
        const completed = Number(d.completedLength || 0);
        if (total === 0 || completed === 0) {
          return false;
        }
        const name = d.bittorrent?.info?.name || '';
        if (name.includes('[METADATA]') || name.includes('[MEMORY]') || isJunkName(name)) {
          if (total < 50 * 1024 * 1024) return false;
        }
      }
      return true;
    });

    // 2. Prevent duplicate entries: Deduplicate by GID
    const uniqueDownloads = [];
    const seenGids = new Set();
    for (const d of visibleDownloads) {
      const gidStr = String(d.gid);
      if (!seenGids.has(gidStr)) {
        seenGids.add(gidStr);
        uniqueDownloads.push(d);
      }
    }

    // Pick Hero:
    // 1. Prefer active download that has real payload size (>0)
    // 2. Next prefer any active download (e.g. resolving metadata)
    // 3. Next prefer first waiting or paused or error item
    let hero = null;
    const activeWithPayload = uniqueDownloads.find((d) => d.status === 'active' && Number(d.totalLength || 0) > 0);
    const activeAny = uniqueDownloads.find((d) => d.status === 'active');
    const waitingOrPaused = uniqueDownloads.find(
      (d) => d.status === 'waiting' || d.status === 'paused' || d.status === 'error'
    );

    hero = activeWithPayload || activeAny || waitingOrPaused || null;

    const queued = [];
    const completed = [];

    for (const d of uniqueDownloads) {
      if (hero && String(d.gid) === String(hero.gid)) continue;
      if (d.status === 'complete') {
        completed.push(d);
      } else if (
        d.status === 'waiting' ||
        d.status === 'paused' ||
        d.status === 'error' ||
        d.status === 'active'
      ) {
        queued.push(d);
      }
    }

    return {
      activeItem: hero,
      queuedItems: queued,
      completedItems: completed,
      visibleDownloadsCount: uniqueDownloads.length,
    };
  }, [downloads]);

  const chartData = useMemo(() => {
    return speedHistory.map((networkSpeed, index) => {
      const diskSpeed = diskHistory[index] || 0;
      return {
        point: index,
        time: index === speedHistory.length - 1 ? 'Now' : `-${speedHistory.length - 1 - index}s`,
        network: networkSpeed,
        disk: diskSpeed,
      };
    });
  }, [speedHistory, diskHistory]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div
        ref={pageScrollRef}
        style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined}
        className="h-full overflow-y-auto overscroll-y-none px-4 pt-12 sm:px-8 sm:pt-14 lg:px-12"
      >
        <div className="mx-auto max-w-[1200px] flex flex-col gap-6 pb-36 sm:pb-44">
          {/* Top Header - High-end control bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className={`${typeClass('display')} text-white tracking-tight`}>Downloads</h1>
                {downloads.filter((d) => d.status === 'active').length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-xs font-medium text-cyan-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-pulse" />
                    {downloads.filter((d) => d.status === 'active').length} active
                  </span>
                )}
                {queuedItems.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-0.5 text-xs font-medium text-gray-300">
                    {queuedItems.length} queued
                  </span>
                )}
                {completedItems.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                    {completedItems.length} finished
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-400 font-normal">
                High-performance manager for BitTorrent repacks, direct game streams, and storage writes.
              </p>
            </div>

            {/* Quick Action Toolbar */}
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={() => handleOpenFolder()}
                className="h-8 px-3 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white flex items-center gap-1.5 text-xs font-medium transition-colors"
                title="Open Downloads Directory in File Explorer"
              >
                <FolderOpen size={13} />
                <span>Folder</span>
              </button>

              {downloads.some((d) => d.status === 'active') && (
                <button
                  type="button"
                  onClick={handlePauseAll}
                  className="h-8 px-3 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white flex items-center gap-1.5 text-xs font-medium transition-colors active:scale-95"
                  title="Pause all downloads"
                >
                  <Pause size={13} />
                  <span>Pause All</span>
                </button>
              )}

              {downloads.some((d) => d.status === 'paused' || d.status === 'waiting') && (
                <button
                  type="button"
                  onClick={handleResumeAll}
                  className="h-8 px-3 rounded-lg bg-white text-black hover:bg-gray-200 flex items-center gap-1.5 text-xs font-medium transition-all active:scale-95 shadow-sm"
                  title="Resume all downloads"
                >
                  <Play size={13} fill="currentColor" />
                  <span>Resume All</span>
                </button>
              )}

              {completedItems.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearCompleted}
                  className="h-8 px-3 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-gray-400 hover:text-white flex items-center gap-1.5 text-xs font-medium transition-colors"
                  title="Clear completed downloads from list"
                >
                  <CheckCheck size={13} />
                  <span>Clear Finished</span>
                </button>
              )}
            </div>
          </div>

          {/* Network & Disk Activity Graph using Recharts Gradient Area Chart */}
          {downloads.length > 0 && visibleDownloadsCount > 0 && (
            <Card className="border-white/10 bg-[#1e1f20]/60 backdrop-blur-sm">
              <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pb-2">
                <div className="grid gap-0.5">
                  <CardTitle className="text-sm font-medium text-white tracking-tight">
                    Network & Disk Activity
                  </CardTitle>
                  <CardDescription className="text-xs text-gray-400 font-normal">
                    Real-time download and storage write throughput
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  {/* Network legend (Cyan/Blue) */}
                  <div className="flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.6)]" />
                    <span className="text-gray-400 font-normal">Network:</span>
                    <span className="font-semibold text-white tabular-nums">
                      {formatSpeed(totalDownloadSpeed)}
                    </span>
                  </div>

                  {/* Disk legend (Green) */}
                  <div className="flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]" />
                    <span className="text-gray-400 font-normal">Disk:</span>
                    <span className="font-semibold text-gray-300 tabular-nums">
                      {formatSpeed(currentDiskSpeed)}
                    </span>
                  </div>

                  {peakSpeedRef.current > 0 && (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-400 sm:border-l sm:border-white/10 sm:pl-3">
                      <span className="font-normal">Peak:</span>
                      <span className="font-medium text-gray-300 tabular-nums">
                        {formatSpeed(peakSpeedRef.current)}
                      </span>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent className="pt-2">
                <ChartContainer config={chartConfig} className="h-[130px] w-full">
                  <AreaChart
                    accessibilityLayer
                    data={chartData}
                    margin={{
                      left: 0,
                      right: 0,
                      top: 5,
                      bottom: 0,
                    }}
                  >
                    <CartesianGrid vertical={false} stroke="rgba(255, 255, 255, 0.05)" />
                    <XAxis
                      dataKey="time"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={6}
                      tick={{ fill: '#737373', fontSize: 10 }}
                      interval={5}
                    />
                    <ChartTooltip
                      cursor={{ stroke: 'rgba(255, 255, 255, 0.15)', strokeDasharray: '3 3' }}
                      content={<ChartTooltipContent formatter={(val) => formatSpeed(val)} />}
                    />
                    <defs>
                      <linearGradient id="fillNetwork" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.4} />
                        <stop offset="95%" stopColor="#38bdf8" stopOpacity={0.0} />
                      </linearGradient>
                      <linearGradient id="fillDisk" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <Area
                      dataKey="disk"
                      type="natural"
                      fill="url(#fillDisk)"
                      stroke="#10b981"
                      strokeWidth={1.5}
                      isAnimationActive={false}
                    />
                    <Area
                      dataKey="network"
                      type="natural"
                      fill="url(#fillNetwork)"
                      stroke="#38bdf8"
                      strokeWidth={1.5}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ChartContainer>
              </CardContent>
            </Card>
          )}

          {/* MAIN CONTENT */}
          {downloads.length > 0 && visibleDownloadsCount > 0 ? (
            <div className="flex flex-col gap-6">
              {/* 1. ACTIVE / HERO CARD (Currently Downloading on Top) */}
              {activeItem && (
                <div className="border border-white/10 rounded-xl bg-[#1b1c1d]/90 backdrop-blur-md p-5 sm:p-6 shadow-2xl flex flex-col gap-5">
                  {(() => {
                    const name = getDownloadName(activeItem, directGames);
                    const total = Number(activeItem.totalLength || 0);
                    const completed = Number(activeItem.completedLength || 0);
                    const speed = Number(activeItem.downloadSpeed || 0);
                    const percent =
                      total > 0 ? Math.min(100, (completed / total) * 100).toFixed(1) : '0';
                    const pendingAction = actionPending.get(String(activeItem.gid));
                    const isPending = Boolean(pendingAction);
                    const isResolvingMetadata =
                      activeItem.status === 'active' && Boolean(activeItem.bittorrent) && total === 0;
                    const etaText =
                      speed > 0 && total > completed ? formatETA((total - completed) / speed) : '';
                    const isTorrent = Boolean(activeItem.bittorrent);

                    return (
                      <>
                        {/* Top Meta Row */}
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                            {isResolvingMetadata ? (
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300 tracking-wider uppercase">
                                <Radio size={11} className="text-cyan-400 animate-pulse" />
                                Resolving Metadata
                              </span>
                            ) : activeItem.status === 'active' ? (
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300 tracking-wider uppercase">
                                <ArrowDownCircle size={11} className="text-cyan-300 animate-bounce" />
                                Downloading
                              </span>
                            ) : activeItem.status === 'error' ? (
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-red-500/20 bg-red-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-red-300 tracking-wider uppercase">
                                <AlertCircle size={11} />
                                Interrupted
                              </span>
                            ) : activeItem.status === 'paused' ? (
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/20 bg-amber-400/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 tracking-wider uppercase">
                                <Pause size={11} />
                                Paused
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-0.5 text-[11px] font-semibold text-gray-400 tracking-wider uppercase">
                                <Clock size={11} />
                                Queued
                              </span>
                            )}

                            {/* Protocol Badge */}
                            <span className="inline-flex items-center rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium text-gray-400 uppercase tracking-wider">
                              {isTorrent ? '⚡ BitTorrent P2P' : '🚀 Direct CDN'}
                            </span>

                            {/* Speed readout */}
                            {speed > 0 && (
                              <>
                                <span className="text-gray-600 select-none">•</span>
                                <span className="text-xs font-semibold tabular-nums text-white">
                                  {formatSpeed(speed)}
                                </span>
                              </>
                            )}

                            {/* Peers / Seeds */}
                            {Number(activeItem.connections || 0) > 0 && (
                              <>
                                <span className="text-gray-600 select-none">•</span>
                                <span className="text-xs text-gray-400 font-normal">
                                  {activeItem.connections} {Number(activeItem.connections) === 1 ? 'peer' : 'peers'}
                                  {Number(activeItem.numSeeders || 0) > 0 ? ` (${activeItem.numSeeders} seed)` : ''}
                                </span>
                              </>
                            )}
                          </div>

                          {/* Hero Action Buttons */}
                          <div className="flex items-center gap-2 shrink-0">
                            {pendingAction === 'pausing' ? (
                              <button
                                type="button"
                                disabled
                                className="h-8 bg-white/[0.08] border border-white/10 text-white/80 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-wait"
                              >
                                <Loader2 size={13} className="animate-spin text-amber-300" />
                                <span>Pausing…</span>
                              </button>
                            ) : pendingAction === 'resuming' ? (
                              <button
                                type="button"
                                disabled
                                className="h-8 bg-white text-black px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-wait shadow-sm"
                              >
                                <Loader2 size={13} className="animate-spin text-black" />
                                <span>Resuming…</span>
                              </button>
                            ) : pendingAction === 'retrying' ? (
                              <button
                                type="button"
                                disabled
                                className="h-8 bg-red-500/20 border border-red-500/30 text-red-200 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-wait"
                              >
                                <Loader2 size={13} className="animate-spin text-red-300" />
                                <span>Retrying…</span>
                              </button>
                            ) : activeItem.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => handlePause(activeItem.gid)}
                                disabled={isPending}
                                className="h-8 bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white/90 hover:text-white px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors active:scale-95"
                              >
                                <Pause size={13} />
                                <span>Pause</span>
                              </button>
                            ) : activeItem.status === 'error' ? (
                              <button
                                type="button"
                                onClick={() => handleRetryDownload(activeItem)}
                                disabled={isPending}
                                className="h-8 bg-red-500/20 hover:bg-red-500/30 border border-red-500/30 text-red-200 active:scale-95 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all shadow-sm"
                              >
                                <RotateCcw size={13} />
                                <span>Retry</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleResume(activeItem.gid)}
                                disabled={isPending}
                                className="h-8 bg-white text-black hover:bg-gray-200 active:scale-95 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all shadow-sm"
                              >
                                <Play size={13} fill="currentColor" />
                                <span>Resume</span>
                              </button>
                            )}

                            {/* Open containing folder button */}
                            {activeItem.dir && (
                              <button
                                type="button"
                                onClick={() => handleOpenFolder(activeItem.dir)}
                                className="h-8 w-8 border border-white/10 text-gray-400 hover:text-white hover:bg-white/[0.08] rounded-lg flex items-center justify-center transition-colors"
                                title="Open Game Folder"
                              >
                                <FolderOpen size={13} />
                              </button>
                            )}

                            {/* Cancel button */}
                            <button
                              type="button"
                              onClick={() => handleCancelOrRemove(activeItem)}
                              disabled={isPending}
                              className="h-8 w-8 border border-white/10 text-gray-400 hover:text-red-400 hover:border-red-500/20 hover:bg-red-500/10 rounded-lg flex items-center justify-center transition-colors disabled:opacity-40"
                              title="Cancel download"
                            >
                              {pendingAction === 'canceling' ? (
                                <Loader2 size={13} className="animate-spin text-gray-300" />
                              ) : (
                                <Trash2 size={13} />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Title & Clickable Path */}
                        <div className="flex flex-col gap-1 min-w-0">
                          <h2 className="text-base sm:text-lg font-semibold text-white tracking-tight leading-snug truncate">
                            {name}
                          </h2>
                          {activeItem.dir && (
                            <button
                              type="button"
                              onClick={() => handleOpenFolder(activeItem.dir)}
                              className="text-xs text-gray-400 hover:text-cyan-300 transition-colors flex items-center gap-1.5 truncate text-left group w-fit"
                              title="Click to reveal in Windows Explorer"
                            >
                              <FolderOpen size={12} className="shrink-0 text-gray-500 group-hover:text-cyan-400" />
                              <span className="truncate underline decoration-white/20 underline-offset-2 group-hover:decoration-cyan-400">{activeItem.dir}</span>
                            </button>
                          )}
                          {activeItem.status === 'error' && (
                            <div className="mt-1 flex items-center gap-2 p-2.5 rounded-lg border border-red-500/25 bg-red-500/10 text-red-200 text-xs">
                              <AlertCircle size={14} className="shrink-0 text-red-400" />
                              <span className="truncate">{getDownloadErrorMessage(activeItem)}</span>
                            </div>
                          )}
                        </div>

                        {/* Telemetry Bento Chips & Progress Bar */}
                        <div className="flex flex-col gap-3 pt-1">
                          {/* Bento Chips Grid */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                            <div className="border border-white/5 bg-white/[0.02] rounded-lg p-2.5 flex flex-col gap-0.5">
                              <span className="text-[11px] text-gray-500 font-normal">Downloaded</span>
                              <span className="text-white font-medium tabular-nums truncate">
                                {isResolvingMetadata ? 'Resolving…' : `${formatBytes(completed)} / ${total > 0 ? formatBytes(total) : 'Unknown'}`}
                              </span>
                            </div>
                            <div className="border border-white/5 bg-white/[0.02] rounded-lg p-2.5 flex flex-col gap-0.5">
                              <span className="text-[11px] text-gray-500 font-normal">Remaining</span>
                              <span className="text-gray-300 font-medium tabular-nums truncate">
                                {isResolvingMetadata ? '—' : total > completed ? formatBytes(total - completed) : '0 B'}
                              </span>
                            </div>
                            <div className="border border-white/5 bg-white/[0.02] rounded-lg p-2.5 flex flex-col gap-0.5">
                              <span className="text-[11px] text-gray-500 font-normal">Progress</span>
                              <span className="text-cyan-300 font-semibold tabular-nums">
                                {isResolvingMetadata ? 'Handshake' : `${percent}%`}
                              </span>
                            </div>
                            <div className="border border-white/5 bg-white/[0.02] rounded-lg p-2.5 flex flex-col gap-0.5">
                              <span className="text-[11px] text-gray-500 font-normal">Time Left</span>
                              <span className="text-gray-300 font-medium tabular-nums truncate">
                                {isResolvingMetadata ? 'Resolving…' : etaText || 'Estimating…'}
                              </span>
                            </div>
                          </div>

                          {/* Progress Bar */}
                          <div className="h-2.5 w-full overflow-hidden rounded-full bg-black/50 border border-white/10 p-0.5">
                            <div
                              className={`h-full transition-all duration-300 rounded-full ${
                                activeItem.status === 'error'
                                  ? 'bg-red-500'
                                  : activeItem.status === 'paused'
                                  ? 'bg-amber-400'
                                  : isResolvingMetadata
                                  ? 'bg-gradient-to-r from-cyan-500/50 via-cyan-400 to-cyan-500/50 animate-pulse'
                                  : 'bg-gradient-to-r from-cyan-400 via-blue-500 to-indigo-500 shadow-[0_0_12px_rgba(56,189,248,0.5)]'
                              }`}
                              style={{ width: isResolvingMetadata ? '100%' : `${percent}%` }}
                            />
                          </div>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {/* 2. QUEUED / INTERRUPTED ITEMS LIST */}
              {queuedItems.length > 0 && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <h3 className="text-xs font-semibold text-gray-200 tracking-wide uppercase">
                        Queue & Transfers
                      </h3>
                      <span className="text-xs font-normal text-gray-400">
                        ({queuedItems.length})
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    {queuedItems.map((item) => {
                      const name = getDownloadName(item, directGames);
                      const total = Number(item.totalLength || 0);
                      const completed = Number(item.completedLength || 0);
                      const percent = total > 0 ? Math.min(100, (completed / total) * 100).toFixed(1) : '0';
                      const itemPendingAction = actionPending.get(String(item.gid));
                      const isItemPending = Boolean(itemPendingAction);
                      const speed = Number(item.downloadSpeed || 0);

                      return (
                        <div
                          key={item.gid}
                          className="border border-white/10 rounded-xl p-3.5 sm:p-4 bg-[#1f2021]/60 hover:bg-[#252627] transition-colors flex items-center justify-between gap-4"
                        >
                          <div className="flex flex-col gap-1 min-w-0 flex-1">
                            <h4 className="text-sm font-medium text-white/95 truncate">
                              {name}
                            </h4>
                            <div className="flex items-center gap-2 text-[11px] text-gray-400 font-normal">
                              <span>{total > 0 ? formatBytes(total) : 'Unknown size'}</span>
                              <span>•</span>
                              {item.status === 'active' ? (
                                <span className="text-cyan-300 font-medium flex items-center gap-1.5">
                                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                                  <span>Active</span>
                                  {speed > 0 && <span className="text-gray-400 font-normal tabular-nums">({formatSpeed(speed)})</span>}
                                </span>
                              ) : item.status === 'error' ? (
                                <span className="text-red-400 font-medium">Interrupted</span>
                              ) : item.status === 'paused' ? (
                                <span className="text-amber-300 font-medium">Paused</span>
                              ) : (
                                <span className="text-gray-400">Queued</span>
                              )}
                              {Number(percent) > 0 && Number(percent) < 100 && (
                                <>
                                  <span>•</span>
                                  <span className="text-gray-300 font-medium tabular-nums">{percent}%</span>
                                </>
                              )}
                              {item.status === 'error' && (
                                <>
                                  <span>•</span>
                                  <span className="text-red-300/80 truncate max-w-sm">
                                    {getDownloadErrorMessage(item)}
                                  </span>
                                </>
                              )}
                            </div>
                            {Number(percent) > 0 && Number(percent) < 100 && (
                              <div className="h-1 w-full max-w-md bg-white/10 rounded-full overflow-hidden mt-1">
                                <div className="h-full bg-cyan-400 rounded-full" style={{ width: `${percent}%` }} />
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {itemPendingAction === 'retrying' ? (
                              <button
                                type="button"
                                disabled
                                className="h-8 px-2.5 rounded-lg border border-red-500/20 bg-red-500/10 text-red-200 flex items-center gap-1.5 text-xs font-medium cursor-wait"
                              >
                                <Loader2 size={12} className="animate-spin text-red-300" />
                                <span>Retrying…</span>
                              </button>
                            ) : itemPendingAction === 'pausing' ? (
                              <button
                                type="button"
                                disabled
                                className="h-8 w-8 rounded-lg border border-white/10 bg-white/[0.06] text-white flex items-center justify-center cursor-wait"
                              >
                                <Loader2 size={13} className="animate-spin" />
                              </button>
                            ) : itemPendingAction === 'resuming' ? (
                              <button
                                type="button"
                                disabled
                                className="h-8 w-8 rounded-lg bg-white text-black flex items-center justify-center cursor-wait"
                              >
                                <Loader2 size={13} className="animate-spin text-black" />
                              </button>
                            ) : item.status === 'error' ? (
                              <button
                                type="button"
                                onClick={() => handleRetryDownload(item)}
                                disabled={isItemPending}
                                className="h-8 px-2.5 rounded-lg border border-red-500/20 bg-red-500/10 text-red-200 hover:bg-red-500/20 flex items-center gap-1.5 text-xs font-medium transition-colors"
                                title="Retry download"
                              >
                                <RotateCcw size={12} />
                                <span>Retry</span>
                              </button>
                            ) : item.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => handlePause(item.gid)}
                                disabled={isItemPending}
                                className="h-8 w-8 rounded-lg border border-white/10 bg-white/[0.06] text-white hover:bg-white/[0.12] flex items-center justify-center transition-colors active:scale-95"
                                title="Pause download"
                              >
                                <Pause size={13} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handlePrioritize(item.gid)}
                                disabled={isItemPending}
                                className="h-8 w-8 rounded-lg bg-white text-black hover:bg-gray-200 flex items-center justify-center transition-colors active:scale-95"
                                title="Download now"
                              >
                                <Play size={13} fill="currentColor" />
                              </button>
                            )}

                            {item.dir && (
                              <button
                                type="button"
                                onClick={() => handleOpenFolder(item.dir)}
                                className="h-8 w-8 rounded-lg border border-white/10 text-gray-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center transition-colors"
                                title="Open Game Folder"
                              >
                                <FolderOpen size={12} />
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => handleCancelOrRemove(item)}
                              disabled={isItemPending}
                              className="h-8 w-8 rounded-lg border border-white/10 text-gray-400 hover:text-red-400 hover:border-red-500/20 hover:bg-red-500/10 flex items-center justify-center transition-colors disabled:opacity-40"
                              title="Cancel / Remove"
                            >
                              {itemPendingAction === 'canceling' ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : (
                                <Trash2 size={12} />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 3. COMPLETED ITEMS LIST */}
              {completedItems.length > 0 && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <h3 className="text-xs font-semibold text-gray-200 tracking-wide uppercase">
                        Completed Downloads
                      </h3>
                      <span className="text-xs font-normal text-gray-400">
                        ({completedItems.length})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleClearCompleted}
                      className="text-xs text-gray-400 hover:text-white transition-colors flex items-center gap-1"
                    >
                      <CheckCheck size={12} />
                      <span>Clear All</span>
                    </button>
                  </div>

                  <div className="flex flex-col gap-2">
                    {completedItems.map((item) => {
                      const name = getDownloadName(item, directGames);
                      const total = Number(item.totalLength || 0);

                      return (
                        <div
                          key={item.gid}
                          className="border border-white/10 rounded-xl p-3 sm:p-3.5 bg-[#1f2021]/40 hover:bg-[#252627] transition-colors flex items-center justify-between gap-4"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className="w-8 h-8 rounded-lg border border-emerald-500/20 bg-emerald-500/10 flex items-center justify-center shrink-0 text-emerald-400">
                              <CheckCircle2 size={15} strokeWidth={2} />
                            </div>
                            <div className="flex flex-col min-w-0 flex-1">
                              <h4 className="text-sm font-medium text-white/90 truncate">
                                {name}
                              </h4>
                              <p className="text-[11px] text-gray-400 font-normal truncate">
                                {total > 0 ? formatBytes(total) : 'Complete'}
                                {item.dir && ` • ${item.dir}`}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {item.dir && (
                              <button
                                type="button"
                                onClick={() => handleOpenFolder(item.dir)}
                                className="h-8 px-2.5 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white flex items-center gap-1.5 text-xs font-medium transition-colors"
                                title="Open containing folder in Explorer"
                              >
                                <FolderOpen size={13} />
                                <span>Open folder</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleCancelOrRemove(item)}
                              className="h-8 w-8 rounded-lg border border-white/10 text-gray-400 hover:text-red-400 hover:border-red-500/20 hover:bg-red-500/10 flex items-center justify-center transition-colors"
                              title="Dismiss from list"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* EMPTY STATE */
            <div className="flex min-h-[55vh] flex-col items-center justify-center text-center py-16 px-4 select-none">
              <div className="w-16 h-16 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center mb-5 text-gray-400 shadow-xl">
                <Download size={32} strokeWidth={1.5} className="text-cyan-400" />
              </div>
              <h3 className="text-lg font-semibold text-white tracking-tight">No active downloads</h3>
              <p className="text-xs text-gray-400 mt-1.5 max-w-sm leading-relaxed">
                Games and repacks you download from the catalog or direct mirrors will appear and be managed here.
              </p>
              <div className="flex items-center gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => onNavigate?.('catalog')}
                  className="h-9 px-4 rounded-lg bg-white text-black hover:bg-gray-200 font-semibold text-xs transition-all active:scale-95 shadow-sm flex items-center gap-2"
                >
                  <Compass size={14} />
                  <span>Discover Games</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenFolder()}
                  className="h-9 px-4 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white font-medium text-xs transition-colors flex items-center gap-2"
                >
                  <FolderOpen size={14} />
                  <span>Open Downloads Folder</span>
                </button>
              </div>
            </div>
          )}

          {/* Bottom clearance spacer ensuring full scroll reach past window borders */}
          <div className="h-20 shrink-0 w-full select-none" aria-hidden="true" />
        </div>
      </div>
      <OverlayScrollbar
        trackRef={overlayScrollbar.trackRef}
        thumbRef={overlayScrollbar.thumbRef}
        onThumbPointerDown={overlayScrollbar.onThumbPointerDown}
      />
    </div>
  );
};
