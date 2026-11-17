import { useState, useEffect, useCallback } from 'react';
import { Square, X, Minus, Copy, ShieldAlert, CheckCircle2, RefreshCw, Trash2, Download } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { loadBooleanPreference, loadCustomSteamFolder } from '../lib/preferences';
import { getDirectGamePath } from '../lib/directGames';
import { gameMediaUrl, handleGameImageError } from '../lib/gameMedia';

export const ManageGameWindow = ({ game, backendApiUrl }) => {
  const [section, setSection] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('section');
    return requested === 'updates' || requested === 'bypass' ? requested : 'general';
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
              </div>
            )}

            {section === 'bypass' && (
              <div className="max-w-[680px] space-y-6">
                <div>
                  <p className="text-sm text-gray-400 leading-relaxed">
                    Deploy, re-apply, or manage Steam DRM bypass files for this game installation.
                  </p>
                </div>

                {/* Status Card */}
                <div className="rounded-xl border border-white/10 bg-black/35 p-6 backdrop-blur-sm">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-xs uppercase tracking-wider text-gray-500 font-semibold block mb-1">
                        Current Status
                      </span>
                      {checkingBypass ? (
                        <div className="flex items-center gap-2 text-sm text-gray-400">
                          <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-gray-400 border-r-transparent" />
                          <span>Checking status…</span>
                        </div>
                      ) : isBypassApplied ? (
                        <div className="flex items-center gap-2">
                          <span className="inline-block w-2.5 h-2.5 rounded-full bg-cyan-400 shadow-[0_0_8px_#00F0FF]" />
                          <span className="text-base font-semibold text-white">Bypass Deployed</span>
                        </div>
                      ) : bypassInfo?.success && bypassInfo?.files?.length > 0 ? (
                        <div className="flex items-center gap-2">
                          <span className="inline-block w-2.5 h-2.5 rounded-full bg-blue-400 shadow-[0_0_8px_#38bdf8]" />
                          <span className="text-base font-semibold text-white">Bypass Available</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="inline-block w-2.5 h-2.5 rounded-full bg-gray-500" />
                          <span className="text-base font-medium text-gray-400">No Bypass Required / Available</span>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={checkBypassState}
                      disabled={checkingBypass || actionLoading}
                      title="Refresh status"
                      className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white transition-colors disabled:opacity-40"
                    >
                      <RefreshCw size={15} className={checkingBypass ? 'animate-spin' : ''} />
                    </button>
                  </div>

                  {/* Informational description */}
                  <div className="mt-4 pt-4 border-t border-white/5 text-xs text-gray-400 leading-relaxed">
                    {isBypassApplied ? (
                      <p>
                        The bypass is currently applied to the local game directory. If Steam verified or updated the game files and broke launch, you can re-apply the bypass below.
                      </p>
                    ) : bypassInfo?.success && bypassInfo?.files?.length > 0 ? (
                      <p>
                        A game bypass with {bypassInfo.files.length} file(s) is available to download and install.
                      </p>
                    ) : (
                      <p>
                        No community bypass package is registered for App ID {game.appId}.
                      </p>
                    )}
                  </div>
                </div>

                {/* Live Progress Bar during Action */}
                {actionLoading && (
                  <div className="rounded-xl border border-cyan-500/20 bg-black/40 p-5 transition-all animate-fade-in">
                    <div className="flex items-center justify-between text-xs mb-2">
                      <span className="text-cyan-400 font-medium truncate max-w-[80%]">
                        {actionProgress?.message || 'Processing bypass deployment…'}
                      </span>
                      <span className="text-gray-400 font-mono">
                        {actionProgress?.percent != null ? `${actionProgress.percent}%` : ''}
                      </span>
                    </div>
                    <div className="h-2 w-full bg-white/10 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-cyan-400 transition-all duration-200 shadow-[0_0_10px_#00F0FF]"
                        style={{ width: `${actionProgress?.percent || (actionProgress?.phase === 'extracting' ? 100 : 10)}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Status Messages */}
                {actionMessage.text && (
                  <div
                    className={`rounded-lg p-3 text-xs flex items-center gap-2 ${
                      actionMessage.type === 'error'
                        ? 'bg-red-500/15 border border-red-500/30 text-red-300'
                        : 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300'
                    }`}
                  >
                    {actionMessage.type === 'error' ? <ShieldAlert size={16} /> : <CheckCircle2 size={16} />}
                    <span>{actionMessage.text}</span>
                  </div>
                )}

                {/* Actions */}
                <div className="pt-2 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleApplyBypass}
                    disabled={actionLoading || checkingBypass}
                    className="flex items-center gap-2 rounded-lg bg-white text-black hover:bg-gray-100 active:scale-95 px-5 py-2 text-sm font-semibold transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {actionLoading ? (
                      <>
                        <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-black border-r-transparent" />
                        <span>Applying…</span>
                      </>
                    ) : (
                      <>
                        <Download size={15} />
                        <span>{isBypassApplied ? 'Re-apply Game Bypass' : 'Apply Game Bypass'}</span>
                      </>
                    )}
                  </button>

                  {isBypassApplied && (
                    <button
                      type="button"
                      onClick={handleRemoveBypass}
                      disabled={actionLoading || checkingBypass}
                      className="flex items-center gap-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/20 px-4 py-2 text-sm font-medium transition-colors disabled:opacity-40"
                    >
                      <Trash2 size={15} />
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
