import { useState, useEffect, useCallback } from 'react';
import { Square, X, Minus, Copy, ShieldAlert, CheckCircle2, RefreshCw, Trash2, Download, FolderOpen, Wrench } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { loadBooleanPreference, loadCustomSteamFolder } from '../lib/preferences';
import { getDirectGamePath } from '../lib/directGames';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { RESIZE_HANDLES } from '../hooks/useAppSettings';

const ManageOptionRow = ({ title, description, children, last = false }) => (
  <div className={`group flex min-w-0 flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between ${last ? '' : 'border-b border-white/[0.06]'}`}>
    <div className="min-w-0 flex-1 pr-4">
      <h4 className="text-sm font-medium leading-tight text-white">{title}</h4>
      {description && <p className="mt-1 max-w-xl text-xs leading-normal text-gray-400">{description}</p>}
    </div>
    <div className="flex w-full min-w-0 items-center justify-end sm:w-auto sm:flex-shrink-0">{children}</div>
  </div>
);

export const ManageGameWindow = ({ game }) => {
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

  const startWindowResize = useCallback(async (event, direction) => {
    if (event.button !== 0 || isMaximized) return;
    event.preventDefault();
    if (!window.__TAURI_INTERNALS__) return;
    try {
      await getCurrentWindow().startResizeDragging(direction);
    } catch (error) {
      console.error('Unable to resize window:', error);
    }
  }, [isMaximized]);

  const navItems = [
    { id: 'general', label: 'General' },
    { id: 'updates', label: 'Updates' },
    { id: 'installed_files', label: 'Installed files' },
    { id: 'bypass', label: 'Game bypass' },
  ];

  const sectionTitle = navItems.find((item) => item.id === section)?.label || 'General';

  return (
    <main className="manage-game-window relative flex h-screen w-screen overflow-hidden bg-[#161616] text-gray-200 select-none">
      {/* Titlebar drag region */}
      <div data-tauri-drag-region onDoubleClick={toggleMaximize} aria-hidden="true" className="absolute inset-x-0 top-0 z-20 h-10 cursor-move" />

      {/* Window Controls */}
      <div className="absolute right-0 top-0 z-30 flex h-10 items-center">
        <button
          type="button"
          onClick={() => getCurrentWindow().minimize()}
          aria-label="Minimize"
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Minus size={14} strokeWidth={2} />
        </button>
        <button
          type="button"
          onClick={toggleMaximize}
          aria-label={isMaximized ? 'Restore' : 'Maximize'}
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          {isMaximized ? <Copy size={13} strokeWidth={2} /> : <Square size={13} strokeWidth={2} />}
        </button>
        <button
          type="button"
          onClick={() => getCurrentWindow().close()}
          aria-label="Close"
          className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-red-500 hover:text-white"
        >
          <X size={15} strokeWidth={2} />
        </button>
      </div>

      <section className="relative z-10 grid h-full w-full min-h-0 grid-cols-1 overflow-hidden bg-[#161616] sm:grid-cols-[250px_minmax(0,1fr)]">
        {/* Sidebar */}
        <aside className="min-h-0 overflow-y-auto border-r border-white/[0.06] bg-[#232426] px-4 pb-5 pt-7 sm:px-4 sm:pt-8" aria-label="Game properties sidebar">
          <h1 className="mb-6 break-words px-3 text-lg font-bold leading-snug text-white">{game.title}</h1>
          <nav aria-label="Game properties sections" className="flex gap-1 sm:flex-col">
            {navItems.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-current={section === id ? 'page' : undefined}
                onClick={() => setSection(id)}
                className={`flex min-h-9 flex-1 items-center rounded-lg px-3.5 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 sm:flex-none ${
                  section === id ? 'bg-white/[0.12] text-white' : 'text-gray-400 hover:bg-white/[0.05] hover:text-gray-200'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </aside>

        {/* Content View */}
        <section className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#161616]">
          <header className="relative flex h-16 flex-shrink-0 items-center px-6 pr-36 sm:px-10">
            <h2 className="text-xl font-bold text-white">{sectionTitle}</h2>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 sm:px-10">
            {section === 'general' && (
              <div className="max-w-[680px]">
                {/* Overlay & Cloud */}
                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Features</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="DeadSteam overlay"
                    description="Enable the DeadSteam in-game overlay and shortcuts while playing."
                  >
                    <ToggleSwitch
                      label="DeadSteam overlay"
                      checked={overlayEnabled}
                      onChange={(val) => persistBoolean(`deadsteam:overlay:${game.appId}`, setOverlayEnabled, val)}
                    />
                  </ManageOptionRow>
                  <ManageOptionRow
                    title="Cloud save synchronization"
                    description="Keep game saves and player progress synchronized with the DeadSteam Cloud."
                    last
                  >
                    <ToggleSwitch
                      label="Cloud save synchronization"
                      checked={cloudSavesEnabled}
                      onChange={(val) => persistBoolean(`deadsteam:cloud-saves:${game.appId}`, setCloudSavesEnabled, val)}
                    />
                  </ManageOptionRow>
                </div>

                {/* Launch options */}
                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Launch options</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Custom launch arguments"
                    description="Advanced users may enter modifications or custom command line flags."
                    last
                  >
                    <input
                      type="text"
                      value={launchOptions}
                      onChange={(event) => setLaunchOptions(event.target.value)}
                      onBlur={saveLaunchOptions}
                      placeholder="e.g. -novid -console"
                      aria-label={`${game.title} launch options`}
                      className="h-8 w-full min-w-0 rounded-lg border border-white/10 bg-[#1c1d1e] px-3 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus-visible:ring-1 focus-visible:ring-white/40 sm:w-64"
                    />
                  </ManageOptionRow>
                </div>
              </div>
            )}

            {section === 'updates' && (
              <div className="max-w-[680px]">
                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Automatic updates</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Keep this game updated"
                    description="Automatically check for and deploy game updates when new releases are available."
                    last
                  >
                    <ToggleSwitch
                      label="Keep this game updated"
                      checked={autoUpdate}
                      onChange={(val) => persistBoolean(updateKey, setAutoUpdate, val)}
                    />
                  </ManageOptionRow>
                </div>

                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Troubleshooting</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Staging cache & content encrypted errors"
                    description="If downloads freeze or fail with Content Encrypted, visit Installed Files to flush staging data and resync manifests."
                    last
                  >
                    <button
                      type="button"
                      onClick={() => setSection('installed_files')}
                      className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                    >
                      Go to Installed files
                    </button>
                  </ManageOptionRow>
                </div>
              </div>
            )}

            {section === 'installed_files' && (
              <div className="max-w-[680px]">
                {/* Local files */}
                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Local files</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Installation folder"
                    description="Open the local folder on disk containing this game's installed files."
                    last
                  >
                    <button
                      type="button"
                      onClick={handleOpenGameFolder}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                    >
                      <FolderOpen size={13} />
                      <span>Browse files</span>
                    </button>
                  </ManageOptionRow>
                </div>

                {/* Download health */}
                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Download health</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Flush staging cache & resync manifests"
                    description="Purge corrupted steamapps/downloading files and re-sync depot manifests across all Steam library folders."
                    last
                  >
                    <button
                      type="button"
                      onClick={handleRepairDownload}
                      disabled={repairLoading}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {repairLoading ? (
                        <>
                          <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                          <span>Repairing…</span>
                        </>
                      ) : (
                        <>
                          <Wrench size={13} />
                          <span>Repair download</span>
                        </>
                      )}
                    </button>
                  </ManageOptionRow>
                </div>

                {/* Repair message feedback */}
                {repairMessage.text && (
                  <div
                    className={`mt-2.5 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      repairMessage.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {repairMessage.type === 'error' ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{repairMessage.text}</span>
                  </div>
                )}

                {/* Alternative installation */}
                <h3 className="mb-2 mt-6 px-0.5 text-xs font-semibold text-gray-400">Alternative installation</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title="Direct download fallback"
                    description="When game updates alter online Steam manifests or trigger unresolvable DRM blocks, switch to Direct Download for a complete pre-verified build."
                    last
                  >
                    <span className="rounded-md border border-white/10 bg-white/[0.05] px-2.5 py-1 text-xs font-medium text-gray-400">
                      Available via Search
                    </span>
                  </ManageOptionRow>
                </div>
              </div>
            )}

            {section === 'bypass' && (
              <div className="max-w-[680px]">
                <h3 className="mb-2 px-0.5 text-xs font-semibold text-gray-400">Bypass status</h3>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                  <ManageOptionRow
                    title={
                      <div className="flex items-center gap-2">
                        {checkingBypass ? (
                          <>
                            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-gray-400" />
                            <span>Checking local files…</span>
                          </>
                        ) : isBypassApplied ? (
                          <>
                            <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                            <span>Bypass deployed</span>
                          </>
                        ) : bypassInfo?.success && bypassInfo?.files?.length > 0 ? (
                          <>
                            <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
                            <span>Bypass available</span>
                          </>
                        ) : (
                          <>
                            <span className="inline-block h-2 w-2 rounded-full bg-gray-500" />
                            <span>No bypass required</span>
                          </>
                        )}
                      </div>
                    }
                    description={
                      isBypassApplied
                        ? 'The bypass is currently active. If a Steam update verified files and broke launch, you can re-apply below.'
                        : bypassInfo?.success && bypassInfo?.files?.length > 0
                        ? `A community bypass package (${bypassInfo.files.length} file${bypassInfo.files.length === 1 ? '' : 's'}) is available to install.`
                        : `No community bypass package is registered for App ID ${game.appId}.`
                    }
                  >
                    <button
                      type="button"
                      onClick={checkBypassState}
                      disabled={checkingBypass || actionLoading}
                      title="Refresh bypass status"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:opacity-40"
                    >
                      <RefreshCw size={12} className={checkingBypass ? 'animate-spin' : ''} />
                      <span>Refresh</span>
                    </button>
                  </ManageOptionRow>

                  {/* Actions row */}
                  <ManageOptionRow
                    title="Manage bypass package"
                    description="Download and deploy steam_api DLL hooks or community emulator files into the local game folder."
                    last
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleApplyBypass}
                        disabled={actionLoading || checkingBypass}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.08] px-3.5 text-xs font-medium text-white transition-colors hover:border-white/20 hover:bg-white/[0.15] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {actionLoading ? (
                          <>
                            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-r-transparent" />
                            <span>Applying…</span>
                          </>
                        ) : (
                          <>
                            <Download size={13} />
                            <span>{isBypassApplied ? 'Re-apply bypass' : 'Apply bypass'}</span>
                          </>
                        )}
                      </button>

                      {isBypassApplied && (
                        <button
                          type="button"
                          onClick={handleRemoveBypass}
                          disabled={actionLoading || checkingBypass}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-3 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 hover:border-red-400/30 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 size={13} />
                          <span>Remove bypass</span>
                        </button>
                      )}
                    </div>
                  </ManageOptionRow>
                </div>

                {/* Progress bar */}
                {actionLoading && (
                  <div className="mt-3 overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324] p-3.5">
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
                    className={`mt-3 flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                      actionMessage.type === 'error'
                        ? 'border-red-400/20 bg-red-500/10 text-red-200'
                        : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {actionMessage.type === 'error' ? (
                      <ShieldAlert size={14} className="shrink-0 text-red-300" />
                    ) : (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
                    )}
                    <span>{actionMessage.text}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </section>

      {/* Window resize handles */}
      {!isMaximized && RESIZE_HANDLES.map(({ direction, edge }) => (
        <div
          key={direction}
          aria-hidden="true"
          className={`window-resize-handle window-resize-${edge}`}
          onPointerDown={(event) => startWindowResize(event, direction)}
        />
      ))}
    </main>
  );
};
