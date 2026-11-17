import { useState, useEffect, useCallback } from 'react';
import { Square, X, Minus, Copy, ShieldAlert, CheckCircle2, RefreshCw, Trash2, Download, FolderOpen, Wrench } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { loadBooleanPreference, loadCustomSteamFolder } from '../lib/preferences';
import { getDirectGamePath } from '../lib/directGames';
import { gameMediaUrl, handleGameImageError } from '../lib/gameMedia';

export const ManageGameWindow = ({ game, backendApiUrl }) => {
  const [section, setSection] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('section');
    return requested === 'updates' || requested === 'bypass' || requested === 'installed_files' ? requested : 'general';
  });

  const updateKey = `deadsteam:auto-update:${game.appId}`;
  const [autoUpdate, setAutoUpdate] = useState(() => loadBooleanPreference(updateKey, true));
  const [overlayEnabled, setOverlayEnabled] = useState(() => loadBooleanPreference(`deadsteam:overlay:${game.appId}`, true));
  const [cloudSavesEnabled, setCloudSavesEnabled] = useState(() => loadBooleanPreference(`deadsteam:cloud-saves:${game.appId}`, true));
  const [isMaximized, setIsMaximized] = useState(false);
  const [launchOptions, setLaunchOptions] = useState(() => {
    try {
      return window.localStorage.getItem(`deadsteam:launch-options:${game.appId}`) || '';
    } catch {
      return '';
    }
  });

  // Bypass state
  const [isBypassApplied, setIsBypassApplied] = useState(false);
  const [bypassInfo, setBypassInfo] = useState(null);
  const [checkingBypass, setCheckingBypass] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionProgress, setActionProgress] = useState(null);
  const [actionMessage, setActionMessage] = useState({ type: '', text: '' });

  // Download Health & Repair state
  const [repairLoading, setRepairLoading] = useState(false);
  const [repairMessage, setRepairMessage] = useState({ type: '', text: '' });

  const handleRepairDownload = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setRepairLoading(true);
    setRepairMessage({ type: '', text: '' });
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const receipt = await invoke('repair_steam_download_cache', {
        appId: Number(game.appId),
        steamFolder,
      });
      setRepairMessage({
        type: 'success',
        text: receipt?.message || 'Download cache flushed and manifests synchronized.',
      });
    } catch (err) {
      setRepairMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to repair download cache.'),
      });
    } finally {
      setRepairLoading(false);
    }
  };

  const handleOpenGameFolder = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    try {
      await invoke('open_game_folder', { appId: Number(game.appId) });
    } catch (err) {
      console.error('Failed to open game folder:', err);
    }
  };

  const checkBypassState = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setCheckingBypass(true);
    setActionMessage({ type: '', text: '' });
    const customTargetFolder = getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const [applied, info] = await Promise.all([
        invoke('is_game_bypass_applied', {
          appId: Number(game.appId),
          steamFolder,
          customTargetFolder,
        }).catch(() => false),
        invoke('check_game_bypass', { appId: Number(game.appId) }).catch(() => null),
      ]);
      setIsBypassApplied(Boolean(applied));
      setBypassInfo(info);
    } catch {
      setIsBypassApplied(false);
    } finally {
      setCheckingBypass(false);
    }
  }, [game?.appId]);

  useEffect(() => {
    checkBypassState();
  }, [checkBypassState]);

  // Listen for real-time progress events during bypass installation
  useEffect(() => {
    let unlisten;
    if (window.__TAURI_INTERNALS__) {
      listen('game-bypass-progress', (event) => {
        const payload = event?.payload;
        if (payload && (!payload.appId || Number(payload.appId) === Number(game?.appId))) {
          setActionProgress(payload);
        }
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      unlisten?.();
    };
  }, [game?.appId]);

  const handleApplyBypass = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setActionLoading(true);
    setActionMessage({ type: '', text: '' });
    setActionProgress(null);
    const customTargetFolder = getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const receipt = await invoke('install_game_bypass', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      });
      setIsBypassApplied(true);
      setActionMessage({
        type: 'success',
        text: receipt?.message || 'Game bypass applied successfully.',
      });
    } catch (err) {
      setActionMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to apply game bypass.'),
      });
    } finally {
      setActionLoading(false);
      checkBypassState();
    }
  };

  const handleRemoveBypass = async () => {
    if (!window.__TAURI_INTERNALS__ || !game?.appId) return;
    setActionLoading(true);
    setActionMessage({ type: '', text: '' });
    setActionProgress(null);
    const customTargetFolder = getDirectGamePath(game.appId) || null;
    const steamFolder = loadCustomSteamFolder() || null;
    try {
      const msg = await invoke('remove_game_bypass', {
        appId: Number(game.appId),
        steamFolder,
        customTargetFolder,
      });
      setIsBypassApplied(false);
      setActionMessage({
        type: 'success',
        text: msg || 'Bypass removed and original files restored.',
      });
    } catch (err) {
      setActionMessage({
        type: 'error',
        text: String(err?.message || err || 'Failed to remove game bypass.'),
      });
    } finally {
      setActionLoading(false);
      checkBypassState();
    }
  };

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let active = true;
    let unlisten;
    appWindow
      .isMaximized()
      .then((maximized) => {
        if (active) setIsMaximized(maximized);
      })
      .catch(() => {});
    appWindow
      .onResized(() => {
        appWindow
          .isMaximized()
          .then((maximized) => {
            if (active) setIsMaximized(maximized);
          })
          .catch(() => {});
      })
      .then((dispose) => {
        if (active) unlisten = dispose;
        else dispose();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const persistBoolean = (key, setter, enabled) => {
    setter(enabled);
    try {
      window.localStorage.setItem(key, String(enabled));
    } catch {}
  };

  const saveLaunchOptions = () => {
    try {
      window.localStorage.setItem(`deadsteam:launch-options:${game.appId}`, launchOptions);
    } catch {}
  };

  const toggleMaximize = async () => {
    try {
      const appWindow = getCurrentWindow();
      await appWindow.toggleMaximize();
      setIsMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.error('Unable to toggle properties window state:', error);
    }
  };

  const navItems = [
    { id: 'general', label: 'General' },
    { id: 'updates', label: 'Updates' },
    { id: 'installed_files', label: 'Installed Files' },
    { id: 'bypass', label: 'Game Bypass' },
  ];

  const sectionTitle = navItems.find((item) => item.id === section)?.label || 'General';
  const backgroundImage = gameMediaUrl(game, 'hero', backendApiUrl);

  return (
    <main className="manage-game-window relative flex h-screen w-screen items-center justify-center overflow-hidden rounded-[16px] bg-[#161616] text-gray-200">
      <img
        src={backgroundImage}
        onError={(event) => handleGameImageError(event, game, 'hero', backendApiUrl)}
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-70 blur-2xl"
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[#161616]/40 backdrop-blur-[3px]" />
      <div data-tauri-drag-region aria-hidden="true" className="absolute inset-x-0 top-0 z-20 h-10 cursor-move" />

      {/* Window Controls */}
      <div className="absolute right-0 top-0 z-30 flex h-10 items-center">
        <button
          type="button"
          onClick={() => getCurrentWindow().minimize()}
          aria-label="Minimize"
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Minus size={15} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          onClick={toggleMaximize}
          aria-label={isMaximized ? 'Restore' : 'Maximize'}
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          {isMaximized ? <Copy size={14} strokeWidth={1.8} /> : <Square size={14} strokeWidth={1.8} />}
        </button>
        <button
          type="button"
          onClick={() => getCurrentWindow().close()}
          aria-label="Close"
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-red-500 hover:text-white"
        >
          <X size={15} strokeWidth={1.8} />
        </button>
      </div>

      <section className="relative z-10 grid h-full w-full min-h-0 grid-cols-1 overflow-hidden rounded-[16px] bg-[#161616] sm:grid-cols-[280px_minmax(0,1fr)]">
        {/* Sidebar */}
        <aside className="min-h-0 overflow-y-auto bg-[#2F3030] px-4 pb-5 pt-8 sm:px-4 sm:pt-9" aria-label="Game properties sidebar">
          <h1 className="mb-7 break-words px-3 text-xl font-bold leading-tight text-white">{game.title}</h1>
          <nav aria-label="Game properties sections" className="flex gap-1 sm:flex-col">
            {navItems.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-current={section === id ? 'page' : undefined}
                onClick={() => setSection(id)}
                className={`flex min-h-10 flex-1 items-center rounded-md px-4 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:flex-none ${
                  section === id ? 'bg-white/[0.12] text-white' : 'text-gray-400 hover:bg-white/[0.06] hover:text-gray-200'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </aside>

        {/* Content View */}
        <section className="relative flex min-h-0 flex-col overflow-hidden bg-[#161616]">
          <header className="relative flex h-[82px] flex-shrink-0 items-center px-6 pr-16 sm:px-10 sm:pr-20">
            <h2 className="pointer-events-none relative z-10 text-2xl font-bold text-white">{sectionTitle}</h2>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 sm:px-10">
            {section === 'general' && (
              <div className="max-w-[680px]">
                <div className="space-y-5">
                  <label className="flex cursor-pointer items-center gap-3 text-[15px] text-gray-300">
                    <input
                      type="checkbox"
                      checked={overlayEnabled}
                      onChange={(event) =>
                        persistBoolean(`deadsteam:overlay:${game.appId}`, setOverlayEnabled, event.target.checked)
                      }
                      className="h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                    />
                    <span>Enable the DeadSteam Overlay while in-game</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-3 text-[15px] text-gray-300">
                    <input
                      type="checkbox"
                      checked={cloudSavesEnabled}
                      onChange={(event) =>
                        persistBoolean(`deadsteam:cloud-saves:${game.appId}`, setCloudSavesEnabled, event.target.checked)
                      }
                      className="h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                    />
                    <span>Keep game saves in the DeadSteam Cloud</span>
                  </label>
                </div>

                <div className="my-7 h-px w-full bg-white/[0.08]" />
                <label className="block">
                  <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">Launch Options</span>
                  <span className="mt-3 block text-sm leading-relaxed text-gray-500">
                    Advanced users may choose to enter modifications to their launch options.
                  </span>
                  <input
                    type="text"
                    value={launchOptions}
                    onChange={(event) => setLaunchOptions(event.target.value)}
                    onBlur={saveLaunchOptions}
                    placeholder="e.g. -novid -console"
                    aria-label={`${game.title} launch options`}
                    className="mt-4 h-[54px] w-full rounded-lg border border-white/[0.1] bg-black/45 px-3 text-[15px] text-gray-200 outline-none transition-colors placeholder:text-gray-500 focus:border-white/25 focus:ring-1 focus:ring-white/20"
                  />
                </label>
              </div>
            )}

            {section === 'updates' && (
              <div className="max-w-[680px]">
                <p className="text-sm text-gray-400">Choose how this game should receive updates.</p>
                <label className="mt-6 flex cursor-pointer items-start gap-3 text-[15px] text-gray-300">
                  <input
                    type="checkbox"
                    checked={autoUpdate}
                    onChange={(event) => persistBoolean(updateKey, setAutoUpdate, event.target.checked)}
                    className="mt-0.5 h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                  />
                  <span>
                    Keep this game updated
                    <span className="mt-1 block text-sm text-gray-500">
                      Automatically keep the game up to date when update support is available.
                    </span>
                  </span>
                </label>

                <div className="my-7 h-px w-full bg-white/[0.08]" />
                <div>
                  <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">
                    Troubleshooting
                  </span>
                  <p className="mt-2 text-xs leading-relaxed text-gray-400">
                    If updates stop or fail with <span className="font-mono text-gray-200">Content Encrypted</span>, visit the{' '}
                    <button
                      type="button"
                      onClick={() => setSection('installed_files')}
                      className="text-white underline transition-colors hover:text-gray-200"
                    >
                      Installed Files
                    </button>{' '}
                    tab to flush corrupted staging data and repair manifests.
                  </p>
                </div>
              </div>
            )}

            {section === 'installed_files' && (
              <div className="max-w-[680px]">
                <p className="text-sm leading-relaxed text-gray-400">
                  Review local game files and manage download health.
                </p>

                <div className="my-6 h-px w-full bg-white/[0.08]" />

                {/* Local Installation Directory */}
                <div>
                  <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">
                    Local Files
                  </span>
                  <div className="mt-3 flex items-center justify-between rounded-lg border border-white/[0.08] bg-black/40 p-4">
                    <div>
                      <p className="text-sm font-medium text-white">Installation Directory</p>
                      <p className="mt-1 text-xs text-gray-400">
                        Open the local folder containing this game's installation files.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleOpenGameFolder}
                      className="inline-flex h-9 items-center gap-2 rounded-md bg-white/[0.12] px-4 text-sm font-medium text-white transition-colors hover:bg-white/[0.2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                    >
                      <FolderOpen size={14} />
                      <span>Browse Files</span>
                    </button>
                  </div>
                </div>

                <div className="my-6 h-px w-full bg-white/[0.08]" />

                {/* Download Health / Fix Content Encrypted */}
                <div>
                  <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">
                    Download Health
                  </span>

                  <div className="mt-3 rounded-lg border border-white/[0.08] bg-black/40 p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1">
                        <p className="text-sm font-medium text-white">
                          Flush Staging Cache & Resync Manifests
                        </p>
                        <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                          If Steam halts with <span className="font-mono text-gray-200">Content Encrypted</span> or a download stalls in staging, flush corrupted chunks and re-sync depot manifests across all Steam library folders.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleRepairDownload}
                        disabled={repairLoading}
                        className="inline-flex h-9 shrink-0 items-center gap-2 rounded-md bg-white/[0.12] px-4 text-sm font-medium text-white transition-colors hover:bg-white/[0.2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {repairLoading ? (
                          <>
                            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                            <span>Repairing…</span>
                          </>
                        ) : (
                          <>
                            <Wrench size={14} />
                            <span>Repair Download</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Repair Feedback Message */}
                    {repairMessage.text && (
                      <div
                        className={`mt-4 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                          repairMessage.type === 'error'
                            ? 'border-red-400/20 bg-red-500/10 text-red-200'
                            : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                        }`}
                      >
                        {repairMessage.type === 'error' ? (
                          <ShieldAlert size={15} className="shrink-0 text-red-300" />
                        ) : (
                          <CheckCircle2 size={15} className="shrink-0 text-emerald-300" />
                        )}
                        <span>{repairMessage.text}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="my-6 h-px w-full bg-white/[0.08]" />

                {/* Alternative Installation */}
                <div>
                  <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">
                    Alternative Installation
                  </span>
                  <div className="mt-3 rounded-lg border border-white/[0.08] bg-black/40 p-4">
                    <p className="text-sm font-medium text-white">Unresolvable Steam Manifest Errors?</p>
                    <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                      When a game update changes online manifests on Steam and cannot be unlocked through the Steam client, switch to Direct Download to install a complete, pre-verified release directly into your library.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {section === 'bypass' && (
              <div className="max-w-[680px]">
                <p className="text-sm leading-relaxed text-gray-400">
                  Deploy, re-apply, or manage Steam DRM bypass files for this game installation.
                </p>

                <div className="my-6 h-px w-full bg-white/[0.08]" />

                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">
                      Bypass Status
                    </span>
                    <button
                      type="button"
                      onClick={checkBypassState}
                      disabled={checkingBypass || actionLoading}
                      title="Refresh status"
                      className="inline-flex h-7 items-center gap-1.5 rounded px-2 text-xs font-medium text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-gray-200 disabled:opacity-40"
                    >
                      <RefreshCw size={12} className={checkingBypass ? 'animate-spin' : ''} />
                      <span>Refresh</span>
                    </button>
                  </div>

                  <div className="mt-3 rounded-lg border border-white/[0.08] bg-black/40 p-4">
                    <div className="flex items-center gap-2.5">
                      {checkingBypass ? (
                        <>
                          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-gray-400" />
                          <span className="text-sm font-medium text-gray-300">Checking local files…</span>
                        </>
                      ) : isBypassApplied ? (
                        <>
                          <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                          <span className="text-sm font-medium text-white">Bypass Deployed</span>
                        </>
                      ) : bypassInfo?.success && bypassInfo?.files?.length > 0 ? (
                        <>
                          <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
                          <span className="text-sm font-medium text-white">Bypass Available</span>
                        </>
                      ) : (
                        <>
                          <span className="inline-block h-2 w-2 rounded-full bg-gray-500" />
                          <span className="text-sm font-medium text-gray-400">No Bypass Required / Available</span>
                        </>
                      )}
                    </div>

                    <p className="mt-2.5 text-xs leading-relaxed text-gray-400">
                      {isBypassApplied
                        ? 'The bypass is currently applied to the local game directory. If Steam verified or updated game files and broke launch, you can re-apply the bypass below.'
                        : bypassInfo?.success && bypassInfo?.files?.length > 0
                        ? `A community bypass package (${bypassInfo.files.length} file${bypassInfo.files.length === 1 ? '' : 's'}) is available to download and install.`
                        : `No community bypass package is registered for App ID ${game.appId}.`}
                    </p>
                  </div>
                </div>

                {/* Progress during download / extraction */}
                {actionLoading && (
                  <div className="mt-4 rounded-lg border border-white/[0.08] bg-black/40 p-4">
                    <div className="flex items-center justify-between text-xs text-gray-300">
                      <span className="truncate pr-3">{actionProgress?.message || 'Processing bypass deployment…'}</span>
                      <span className="font-mono text-gray-400">
                        {actionProgress?.percent != null ? `${actionProgress.percent}%` : ''}
                      </span>
                    </div>
                    <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className="h-full bg-white transition-all duration-150"
                        style={{
                          width: `${actionProgress?.percent || (actionProgress?.phase === 'extracting' ? 100 : 15)}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Status Message */}
                {actionMessage.text && (
                  <div
                    className={`mt-4 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      actionMessage.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {actionMessage.type === 'error' ? (
                      <ShieldAlert size={15} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={15} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{actionMessage.text}</span>
                  </div>
                )}

                {/* Action Buttons */}
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleApplyBypass}
                    disabled={actionLoading || checkingBypass}
                    className="inline-flex h-9 items-center gap-2 rounded-md bg-white/[0.12] px-4 text-sm font-medium text-white transition-colors hover:bg-white/[0.2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {actionLoading ? (
                      <>
                        <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                        <span>Applying…</span>
                      </>
                    ) : (
                      <>
                        <Download size={14} />
                        <span>{isBypassApplied ? 'Re-apply Game Bypass' : 'Apply Game Bypass'}</span>
                      </>
                    )}
                  </button>

                  {isBypassApplied && (
                    <button
                      type="button"
                      onClick={handleRemoveBypass}
                      disabled={actionLoading || checkingBypass}
                      className="inline-flex h-9 items-center gap-2 rounded-md border border-white/[0.1] bg-transparent px-4 text-sm font-medium text-gray-300 transition-colors hover:border-red-400/30 hover:bg-red-500/10 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 size={14} />
                      <span>Remove Bypass</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      </section>
    </main>
  );
};
