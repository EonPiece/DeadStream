import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  Hammer,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  Square,
  Terminal,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { typeClass } from '../components/ui/Button';

const DEFAULT_CUSTOM_RUNNER = {
  name: '',
  exePath: '',
  gitUrl: '',
  launchArgs: 'run "{gameExe}" --execute',
  notes: '',
};

const formatFileSize = (bytes) => {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

export function Gta6View({ isActive = false }) {
  const scrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(scrollRef);

  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState('overview'); // 'overview' | 'mods_saves' | 'logs'
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [busyAction, setBusyAction] = useState('');

  // Setup wizard state
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupStep, setSetupStep] = useState(1); // 1: Game Files, 2: Runners, 3: Success
  const [draftFolder, setDraftFolder] = useState('');
  const [draftExe, setDraftExe] = useState('');
  const [draftRunnerId, setDraftRunnerId] = useState('vodka');

  // Custom runner modal
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState(DEFAULT_CUSTOM_RUNNER);

  // Community saves, Vodka runtimes, Portwatch & logs
  const [communitySaves, setCommunitySaves] = useState([]);
  const [loadingSaves, setLoadingSaves] = useState(false);
  const [installingSave, setInstallingSave] = useState('');
  const [vodkaRuntimes, setVodkaRuntimes] = useState([]);
  const [installingRuntime, setInstallingRuntime] = useState('');
  const [portwatch, setPortwatch] = useState(null);
  const [loadingPortwatch, setLoadingPortwatch] = useState(false);
  const [logs, setLogs] = useState([]);
  const logsEndRef = useRef(null);

  const syncDraftsFromState = useCallback((nextState) => {
    if (!nextState?.config) return;
    setDraftFolder(nextState.config.gameFolder || '');
    setDraftExe(nextState.config.gameExe || '');
    setDraftRunnerId(nextState.config.selectedRunnerId || 'vodka');
  }, []);

  const refreshState = useCallback(async (syncDrafts = false) => {
    if (!window.__TAURI_INTERNALS__) {
      setLoading(false);
      return;
    }
    try {
      const next = await invoke('gta6_get_state');
      setState(next);
      if (syncDrafts) syncDraftsFromState(next);
      invoke('gta6_get_vodka_runtime_status')
        .then((items) => setVodkaRuntimes(Array.isArray(items) ? items : []))
        .catch(() => {});
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed loading GTA VI state.'));
    } finally {
      setLoading(false);
    }
  }, [syncDraftsFromState]);

  useEffect(() => {
    refreshState(true);
  }, [refreshState]);

  useEffect(() => {
    if (!isActive) return;
    refreshState(false);
  }, [isActive, refreshState]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let unlisten = null;
    listen('gta6-log', (event) => {
      const payload = event?.payload;
      if (!payload?.line) return;
      setLogs((prev) => [...prev.slice(-240), { text: payload.line, level: payload.level || 'info' }]);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!state?.isRunning) return undefined;
    const timer = window.setInterval(() => {
      refreshState(false);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [state?.isRunning, refreshState]);

  useEffect(() => {
    if (section === 'logs' && logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, section]);

  const loadCommunitySaves = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    setLoadingSaves(true);
    try {
      const list = await invoke('gta6_list_community_saves');
      setCommunitySaves(Array.isArray(list) ? list : []);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Could not load community saves.'));
    } finally {
      setLoadingSaves(false);
    }
  }, []);

  const loadPortwatch = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    setLoadingPortwatch(true);
    try {
      const report = await invoke('gta6_fetch_portwatch');
      setPortwatch(report);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Could not load Portwatch VI data.'));
    } finally {
      setLoadingPortwatch(false);
    }
  }, []);

  useEffect(() => {
    if (section === 'mods_saves' && communitySaves.length === 0 && !loadingSaves) {
      loadCommunitySaves();
    }
    if (section === 'portwatch' && !portwatch && !loadingPortwatch) {
      loadPortwatch();
    }
  }, [section, communitySaves.length, loadingSaves, loadCommunitySaves, portwatch, loadingPortwatch, loadPortwatch]);

  const handleInstallVodkaRuntimes = async (componentKey = null) => {
    if (!window.__TAURI_INTERNALS__) return;
    setInstallingRuntime(componentKey || 'all');
    setErrorMsg('');
    try {
      const updated = await invoke('gta6_install_vodka_runtimes', {
        components: componentKey ? [componentKey] : null,
      });
      setVodkaRuntimes(Array.isArray(updated) ? updated : []);
      setStatusMsg(componentKey ? `Installed ${componentKey} runtime.` : 'Vodka runtime DLLs installed.');
      setTimeout(() => setStatusMsg(''), 3500);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed installing Vodka runtime DLLs.'));
    } finally {
      setInstallingRuntime('');
    }
  };

  const activeRunner = useMemo(() => {
    if (!state?.runners?.length) return null;
    return (
      state.runners.find((r) => r.id === state.config?.selectedRunnerId) ||
      state.runners.find((r) => r.id === draftRunnerId) ||
      null
    );
  }, [state, draftRunnerId]);

  const saveConfigPatch = async (patch, successText = '') => {
    if (!window.__TAURI_INTERNALS__ || !state?.config) return null;
    setErrorMsg('');
    try {
      const next = await invoke('gta6_save_config', {
        config: {
          ...state.config,
          ...patch,
        },
      });
      setState(next);
      syncDraftsFromState(next);
      if (successText) {
        setStatusMsg(successText);
        setTimeout(() => setStatusMsg(''), 3500);
      }
      return next;
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed saving configuration.'));
      return null;
    }
  };

  const handlePickGameFolder = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const selected = await invoke('pick_game_directory', {
        defaultPath: draftFolder || null,
      });
      if (selected) {
        setDraftFolder(selected);
        await saveConfigPatch({ gameFolder: selected });
      }
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Could not pick folder.'));
    }
  };

  const handlePickGameExe = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const selected = await invoke('pick_game_executable', {
        defaultPath: draftExe || draftFolder || null,
      });
      if (selected) {
        setDraftExe(selected);
        let nextFolder = draftFolder;
        if (!nextFolder) {
          const idx = selected.replace(/\//g, '\\').lastIndexOf('\\');
          if (idx > 0) nextFolder = selected.slice(0, idx);
          setDraftFolder(nextFolder);
        }
        await saveConfigPatch({ gameFolder: nextFolder, gameExe: selected });
      }
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Could not pick executable.'));
    }
  };

  const handleLinkRunnerExe = async (runnerId) => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const selected = await invoke('pick_game_executable', {
        defaultPath: null,
      });
      if (!selected) return;
      setBusyAction(`link:${runnerId}`);
      setErrorMsg('');
      const next = await invoke('gta6_link_runner_exe', {
        runnerId,
        exePath: selected,
      });
      setState(next);
      syncDraftsFromState(next);
      setStatusMsg('Runner linked and selected.');
      setTimeout(() => setStatusMsg(''), 3500);
      if (setupOpen && next.isSetupComplete) {
        setSetupStep(3);
      }
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed linking runner executable.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleBuildRunner = async (runnerId) => {
    if (!window.__TAURI_INTERNALS__) return;
    setBusyAction(`build:${runnerId}`);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const next = await invoke('gta6_setup_runner_from_repo', { runnerId });
      setState(next);
      syncDraftsFromState(next);
      setStatusMsg('Runner built and ready.');
      setTimeout(() => setStatusMsg(''), 3500);
      if (setupOpen && next.isSetupComplete) {
        setSetupStep(3);
      }
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Runner build failed.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleSelectRunner = async (runnerId) => {
    setDraftRunnerId(runnerId);
    const next = await saveConfigPatch({ selectedRunnerId: runnerId });
    if (setupOpen && next?.isSetupComplete) {
      setSetupStep(3);
    }
  };

  const handleLaunchOrStop = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    setErrorMsg('');
    if (state?.isRunning) {
      setBusyAction('stop');
      try {
        const next = await invoke('gta6_stop_game');
        setState(next);
      } catch (err) {
        setErrorMsg(String(err?.message || err || 'Failed stopping game.'));
      } finally {
        setBusyAction('');
      }
      return;
    }

    if (!state?.isSetupComplete) {
      setSetupStep(state?.config?.gameExe ? 2 : 1);
      setSetupOpen(true);
      return;
    }

    setBusyAction('launch');
    try {
      const next = await invoke('gta6_launch_game');
      setState(next);
      setSetupOpen(false);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed launching GTA VI.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleAddCustomRunner = async (e) => {
    e.preventDefault();
    const name = customDraft.name.trim();
    if (!name) return;
    if (!customDraft.exePath.trim() && !customDraft.gitUrl.trim()) {
      setErrorMsg('Provide either a local runner .exe path or a GitHub repo URL.');
      return;
    }
    const id = `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Date.now()}`;
    const nextRunner = {
      id,
      name,
      exePath: customDraft.exePath.trim(),
      gitUrl: customDraft.gitUrl.trim(),
      branch: '',
      launchArgs: customDraft.launchArgs.trim() || 'run "{gameExe}" --execute',
      notes: customDraft.notes.trim() || 'Custom user runner',
    };
    const nextCustomList = [...(state?.config?.customRunners || []), nextRunner];
    const nextOverrides = { ...(state?.config?.runnerExeOverrides || {}) };
    if (nextRunner.exePath) nextOverrides[id] = nextRunner.exePath;

    const next = await saveConfigPatch(
      {
        customRunners: nextCustomList,
        runnerExeOverrides: nextOverrides,
        selectedRunnerId: id,
      },
      `${name} added.`
    );
    if (next) {
      setCustomDraft(DEFAULT_CUSTOM_RUNNER);
      setCustomModalOpen(false);
      if (setupOpen && next.isSetupComplete) setSetupStep(3);
    }
  };

  const handleInstallCommunitySave = async (fileName) => {
    if (!window.__TAURI_INTERNALS__) return;
    setInstallingSave(fileName);
    setErrorMsg('');
    try {
      const next = await invoke('gta6_install_community_save', { fileName });
      setState(next);
      setStatusMsg(`Installed save: ${fileName.replace(/\.zip$/i, '')}`);
      setTimeout(() => setStatusMsg(''), 3500);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed installing save.'));
    } finally {
      setInstallingSave('');
    }
  };

  const handleImportLocalSave = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    setBusyAction('import-save');
    setErrorMsg('');
    try {
      const next = await invoke('gta6_import_local_save');
      setState(next);
      setStatusMsg('Save imported.');
      setTimeout(() => setStatusMsg(''), 3500);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed importing save.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleImportMod = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    setBusyAction('import-mod');
    setErrorMsg('');
    try {
      const next = await invoke('gta6_import_mod');
      setState(next);
      setStatusMsg('Mod added.');
      setTimeout(() => setStatusMsg(''), 3500);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed adding mod.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleDeleteMod = async (modPath) => {
    if (!window.__TAURI_INTERNALS__) return;
    setBusyAction(`del:${modPath}`);
    try {
      const next = await invoke('gta6_delete_mod', { path: modPath });
      setState(next);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed removing mod.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleOpenFolder = async (kind) => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      await invoke('gta6_open_folder', { kind });
    } catch (err) {
      setErrorMsg(String(err?.message || err || `Could not open ${kind} folder.`));
    }
  };

  const openSetupWizard = () => {
    syncDraftsFromState(state);
    setSetupStep(state?.config?.gameExe ? 2 : 1);
    setSetupOpen(true);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div
        ref={scrollRef}
        className="h-full w-full overflow-y-auto px-6 pb-12 pt-6 sm:px-10 no-scrollbar"
      >
        <div className="mx-auto max-w-5xl space-y-6">
          {/* Hero Banner */}
          <div className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-[#1c1d1e]">
            <div
              className="absolute inset-0 bg-gradient-to-br from-[#2b2030]/85 via-[#1a1c24]/92 to-[#161616]"
              aria-hidden="true"
            />
            <div
              className="absolute -right-24 -top-24 h-72 w-72 rounded-full bg-white/[0.04] blur-3xl"
              aria-hidden="true"
            />

            <div className="relative z-10 flex flex-col justify-between gap-6 p-7 sm:flex-row sm:items-end sm:p-8">
              <div className="max-w-xl space-y-3">
                <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1 text-[11px] font-medium text-gray-200">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      state?.isRunning
                        ? 'bg-[#98E650] animate-pulse'
                        : state?.isSetupComplete
                        ? 'bg-emerald-400'
                        : 'bg-amber-400'
                    }`}
                  />
                  <span>
                    {state?.isRunning
                      ? 'Running'
                      : state?.isSetupComplete
                      ? `Ready · ${activeRunner?.name || 'Runner configured'}`
                      : 'Setup required'}
                  </span>
                </div>

                <h1 className={`${typeClass('display')} text-3xl font-bold tracking-tight text-white sm:text-4xl`}>
                  Grand Theft Auto VI
                </h1>
                <p className="text-sm leading-relaxed text-gray-300">
                  Manage your local game files, compatibility runners, saves, and mods in one place.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={handleLaunchOrStop}
                  disabled={loading || busyAction === 'launch' || busyAction === 'stop'}
                  className={`inline-flex h-11 items-center justify-center gap-2.5 rounded-full px-6 text-sm font-semibold transition-all disabled:opacity-50 ${
                    state?.isRunning
                      ? 'bg-red-500 text-white hover:bg-red-600'
                      : 'bg-white text-black hover:bg-gray-200'
                  }`}
                >
                  {busyAction === 'launch' || busyAction === 'stop' ? (
                    <LoaderCircle size={17} className="animate-spin" />
                  ) : state?.isRunning ? (
                    <Square size={15} fill="currentColor" />
                  ) : state?.isSetupComplete ? (
                    <Play size={16} fill="currentColor" />
                  ) : (
                    <Wrench size={16} />
                  )}
                  <span>
                    {state?.isRunning
                      ? 'Stop'
                      : state?.isSetupComplete
                      ? 'Launch'
                      : 'Setup Runner & Game Files'}
                  </span>
                </button>

                {state?.isSetupComplete && (
                  <button
                    type="button"
                    onClick={openSetupWizard}
                    className="inline-flex h-11 items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-gray-200 transition-colors hover:bg-white/[0.12] hover:text-white"
                  >
                    <Settings2 size={15} />
                    <span>Setup / Runners</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Alerts */}
          {errorMsg && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-red-400/25 bg-red-500/10 px-4 py-3 text-xs text-red-200">
              <span>{errorMsg}</span>
              <button type="button" onClick={() => setErrorMsg('')} className="text-red-200/70 hover:text-white">
                <X size={14} />
              </button>
            </div>
          )}
          {statusMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
              <CheckCircle2 size={14} />
              <span>{statusMsg}</span>
            </div>
          )}

          {/* Section Switcher */}
          <div className="flex flex-wrap items-center gap-1 border-b border-white/[0.07] pb-3">
            {[
              { id: 'overview', label: 'Launch & Runners', icon: Gamepad2 },
              { id: 'mods_saves', label: 'Mods & Saves', icon: FolderOpen },
              { id: 'portwatch', label: 'Portwatch VI', icon: Activity },
              { id: 'logs', label: `Logs${logs.length ? ` (${logs.length})` : ''}`, icon: Terminal },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = section === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSection(tab.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-white/10 text-white'
                      : 'text-gray-400 hover:bg-white/[0.05] hover:text-gray-200'
                  }`}
                >
                  <Icon size={14} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* TAB 1: LAUNCH & RUNNERS */}
          {section === 'overview' && (
            <div className="space-y-6">
              {/* Game Files & Settings */}
              <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Game Files & Launch</h2>
                    <p className="text-xs text-gray-400">Point DeadStream at your local unpacked game files.</p>
                  </div>
                  {state?.config?.gameFolder && (
                    <button
                      type="button"
                      onClick={() => handleOpenFolder('game')}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 hover:bg-white/[0.1]"
                    >
                      <ExternalLink size={13} />
                      <span>Open Folder</span>
                    </button>
                  )}
                </div>

                <div className="divide-y divide-white/[0.06] px-5">
                  <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-gray-200">Game Folder</div>
                      <div className="mt-0.5 truncate font-mono text-xs text-gray-400">
                        {state?.config?.gameFolder || 'Not selected'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handlePickGameFolder}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 hover:bg-white/[0.1]"
                    >
                      <FolderOpen size={13} />
                      <span>Browse Folder</span>
                    </button>
                  </div>

                  <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-gray-200">Game Executable (.exe)</div>
                      <div className="mt-0.5 truncate font-mono text-xs text-gray-400">
                        {state?.config?.gameExe || 'Not selected'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handlePickGameExe}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 hover:bg-white/[0.1]"
                    >
                      <FolderOpen size={13} />
                      <span>Browse .exe</span>
                    </button>
                  </div>

                  <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="text-xs font-medium text-gray-200">Disable Mods on Launch</div>
                      <div className="text-xs text-gray-400">Sets LARP_NO_MODS=1 when launching with Vodka.</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(state?.config?.disableMods)}
                      onChange={(e) => saveConfigPatch({ disableMods: e.target.checked })}
                      className="h-4 w-4 accent-white cursor-pointer"
                    />
                  </div>
                </div>
              </div>

              {/* Runners List */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Compatibility Runners</h2>
                    <p className="text-xs text-gray-400">Select a built-in runner, link an existing .exe, or add your own.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCustomModalOpen(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-white hover:bg-white/[0.12]"
                  >
                    <Plus size={13} />
                    <span>Add Custom Runner</span>
                  </button>
                </div>

                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324] divide-y divide-white/[0.06]">
                  {(state?.runners || []).map((runner) => {
                    const isSelected = state?.config?.selectedRunnerId === runner.id;
                    const isBuilding = busyAction === `build:${runner.id}`;
                    const isLinking = busyAction === `link:${runner.id}`;
                    return (
                      <div
                        key={runner.id}
                        className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-white">{runner.name}</span>
                            {isSelected && (
                              <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-medium text-white">
                                Selected
                              </span>
                            )}
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                runner.isInstalled
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-white/[0.06] text-gray-400'
                              }`}
                            >
                              {runner.isInstalled ? 'Ready' : 'Not set up'}
                            </span>
                          </div>
                          <p className="text-xs text-gray-400">{runner.notes}</p>
                          {runner.exePath && (
                            <p className="truncate font-mono text-[11px] text-gray-500">{runner.exePath}</p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {!isSelected && (
                            <button
                              type="button"
                              onClick={() => handleSelectRunner(runner.id)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 hover:bg-white/[0.1]"
                            >
                              <Check size={13} />
                              <span>Select</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleLinkRunnerExe(runner.id)}
                            disabled={Boolean(busyAction)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 hover:bg-white/[0.1] disabled:opacity-50"
                          >
                            {isLinking ? <LoaderCircle size={13} className="animate-spin" /> : <FolderOpen size={13} />}
                            <span>Browse .exe</span>
                          </button>
                          {runner.canBuildFromSource && (
                            <button
                              type="button"
                              onClick={() => handleBuildRunner(runner.id)}
                              disabled={Boolean(busyAction)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-black hover:bg-gray-200 disabled:opacity-50"
                            >
                              {isBuilding ? <LoaderCircle size={13} className="animate-spin" /> : <Hammer size={13} />}
                              <span>{runner.isInstalled ? 'Update' : 'Build'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Vodka Runtime DLLs */}
              <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                <div className="flex flex-col gap-2 border-b border-white/[0.06] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Vodka Runtime DLLs</h2>
                    <p className="text-xs text-gray-400">
                      Download DLSS, Streamline, FSR, XeSS, D3D12, and MFG-Unlocker ({vodkaRuntimes.filter((r) => r.installed).length}/{vodkaRuntimes.length} ready).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleInstallVodkaRuntimes(null)}
                    disabled={Boolean(installingRuntime) || Boolean(busyAction)}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-black hover:bg-gray-200 disabled:opacity-50"
                  >
                    {installingRuntime === 'all' ? (
                      <LoaderCircle size={13} className="animate-spin" />
                    ) : (
                      <Download size={13} />
                    )}
                    <span>Install All Runtimes</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 divide-y divide-white/[0.06] sm:grid-cols-2 sm:divide-y-0 sm:gap-px sm:bg-white/[0.06]">
                  {vodkaRuntimes.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-3 bg-[#222324] px-5 py-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-gray-200">{item.label}</span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                              item.installed
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-white/[0.06] text-gray-400'
                            }`}
                          >
                            {item.installed ? 'Installed' : 'Missing'}
                          </span>
                        </div>
                        <div className="truncate font-mono text-[11px] text-gray-500">{item.marker}</div>
                      </div>
                      {!item.installed && (
                        <button
                          type="button"
                          onClick={() => handleInstallVodkaRuntimes(item.key)}
                          disabled={Boolean(installingRuntime) || Boolean(busyAction)}
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-2.5 text-[11px] text-gray-200 hover:bg-white/[0.1] disabled:opacity-50"
                        >
                          {installingRuntime === item.key ? (
                            <LoaderCircle size={11} className="animate-spin" />
                          ) : (
                            <Download size={11} />
                          )}
                          <span>Install</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB: PORTWATCH VI */}
          {section === 'portwatch' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">Portwatch VI Live Progress</h2>
                  <p className="text-xs text-gray-400">
                    Community runner compatibility rankings from portwatch-vi.xyz
                    {portwatch?.updatedAt ? ` · Updated ${portwatch.updatedAt}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadPortwatch}
                  disabled={loadingPortwatch}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 hover:bg-white/[0.1]"
                >
                  <RefreshCw size={12} className={loadingPortwatch ? 'animate-spin' : ''} />
                  <span>Refresh</span>
                </button>
              </div>

              {portwatch && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-lg border border-white/[0.07] bg-[#222324] p-4">
                    <div className="text-xs text-gray-400">Leading Runner</div>
                    <div className="mt-1 flex items-baseline justify-between">
                      <span className="text-base font-semibold text-white">
                        {portwatch.leader?.name || '—'}
                      </span>
                      <span className="font-mono text-sm font-semibold text-emerald-300">
                        {portwatch.leader?.scoreText || '—'}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-gray-400">
                      Reached: {portwatch.leader?.reached || '—'} · {portwatch.leader?.fpsText || '—'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.07] bg-[#222324] p-4">
                    <div className="text-xs text-gray-400">Top 3 Average Score</div>
                    <div className="mt-1 font-mono text-2xl font-bold text-white">
                      {portwatch.top3Average ? `${portwatch.top3Average.toFixed(1)}%` : '—'}
                    </div>
                    <div className="mt-1 text-xs text-gray-400">
                      Based on {portwatch.race?.length || 0} verified builds
                    </div>
                  </div>
                </div>
              )}

              <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324] divide-y divide-white/[0.06]">
                {(portwatch?.race || []).map((entry) => (
                  <div
                    key={`${entry.rank}-${entry.name}`}
                    className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      <span className="w-6 shrink-0 font-mono text-xs text-gray-500">#{entry.rank}</span>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-white">{entry.name}</div>
                        <div className="text-xs text-gray-400">
                          Reached: {entry.reached} · {entry.fpsText} · {entry.gpuText}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="rounded-full bg-white/[0.08] px-2.5 py-0.5 font-mono text-xs font-semibold text-white">
                        {entry.scoreText}
                      </span>
                      <button
                        type="button"
                        onClick={() => invoke('open_external_url', { url: entry.reportUrl }).catch(() => {})}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] text-gray-300 hover:text-white"
                      >
                        <ExternalLink size={11} />
                        <span>Report</span>
                      </button>
                    </div>
                  </div>
                ))}
                {!loadingPortwatch && (!portwatch?.race || portwatch.race.length === 0) && (
                  <div className="p-6 text-center text-xs text-gray-400">
                    No Portwatch VI entries available right now.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: MODS & SAVES */}
          {section === 'mods_saves' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* Saves Card */}
              <div className="flex flex-col overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-white">Saves</h2>
                    <p className="truncate font-mono text-[11px] text-gray-400">
                      {state?.savesFolder || 'Saves folder auto-created on import'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleImportLocalSave}
                      disabled={Boolean(busyAction)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-white hover:bg-white/[0.12]"
                    >
                      <Upload size={13} />
                      <span>Import</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenFolder('saves')}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-gray-200 hover:bg-white/[0.1]"
                      title="Open Saves Folder"
                    >
                      <ExternalLink size={13} />
                    </button>
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-medium text-gray-300">Community Saves (Americas Launcher)</span>
                      <button
                        type="button"
                        onClick={loadCommunitySaves}
                        disabled={loadingSaves}
                        className="text-xs text-gray-400 hover:text-white inline-flex items-center gap-1"
                      >
                        <RefreshCw size={11} className={loadingSaves ? 'animate-spin' : ''} />
                        <span>Refresh</span>
                      </button>
                    </div>
                    <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                      {communitySaves.map((fileName) => (
                        <div
                          key={fileName}
                          className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#1c1d1e] px-3 py-2"
                        >
                          <span className="truncate text-xs text-gray-200">
                            {fileName.replace(/\.zip$/i, '')}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleInstallCommunitySave(fileName)}
                            disabled={Boolean(installingSave)}
                            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-white/[0.08] px-2.5 text-[11px] font-medium text-white hover:bg-white/[0.16] disabled:opacity-50"
                          >
                            {installingSave === fileName ? (
                              <LoaderCircle size={12} className="animate-spin" />
                            ) : (
                              <Download size={12} />
                            )}
                            <span>Install</span>
                          </button>
                        </div>
                      ))}
                      {!loadingSaves && communitySaves.length === 0 && (
                        <p className="text-xs text-gray-500">No community saves loaded yet.</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="mb-2 text-xs font-medium text-gray-300">
                      Local Save Files ({state?.saveFiles?.length || 0})
                    </div>
                    <div className="max-h-36 space-y-1 overflow-y-auto">
                      {(state?.saveFiles || []).map((entry) => (
                        <div
                          key={entry.path}
                          className="flex items-center justify-between rounded-md bg-[#1c1d1e] px-3 py-1.5 text-xs text-gray-300"
                        >
                          <span className="truncate font-mono">{entry.name}</span>
                          <span className="shrink-0 font-mono text-[11px] text-gray-500">
                            {entry.isDir ? 'Folder' : formatFileSize(entry.size)}
                          </span>
                        </div>
                      ))}
                      {(state?.saveFiles || []).length === 0 && (
                        <p className="text-xs text-gray-500">No local save files found yet.</p>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Mods Card */}
              <div className="flex flex-col overflow-hidden rounded-lg border border-white/[0.07] bg-[#222324]">
                <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-white">Mods</h2>
                    <p className="truncate font-mono text-[11px] text-gray-400">
                      {state?.modsFolder || 'Mods folder auto-created on import'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleImportMod}
                      disabled={Boolean(busyAction)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-black hover:bg-gray-200"
                    >
                      <Plus size={13} />
                      <span>Add Mod</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenFolder('mods')}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-gray-200 hover:bg-white/[0.1]"
                      title="Open Mods Folder"
                    >
                      <ExternalLink size={13} />
                    </button>
                  </div>
                </div>

                <div className="p-5 space-y-2">
                  {(state?.modFiles || []).map((entry) => (
                    <div
                      key={entry.path}
                      className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#1c1d1e] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs text-gray-200">{entry.name}</div>
                        <div className="text-[11px] text-gray-500">
                          {entry.isDir ? 'Folder' : formatFileSize(entry.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteMod(entry.path)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-400 hover:bg-red-500/15 hover:text-red-300"
                        title="Remove mod"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  {(state?.modFiles || []).length === 0 && (
                    <div className="rounded-lg border border-dashed border-white/10 py-10 text-center text-xs text-gray-400">
                      No mods installed yet. Click Add Mod to import a .zip, .asi, or .dll file.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: LOGS */}
          {section === 'logs' && (
            <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#1c1d1e]">
              <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-2.5">
                <span className="text-xs font-medium text-gray-300">Runner & Setup Console</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigator.clipboard?.writeText(logs.map((l) => l.text).join('\n'))}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] text-gray-300 hover:text-white"
                  >
                    <Copy size={12} />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogs([])}
                    className="inline-flex h-7 items-center rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] text-gray-300 hover:text-white"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="h-80 overflow-y-auto p-4 font-mono text-xs leading-relaxed">
                {logs.length === 0 ? (
                  <p className="text-gray-500">No logs yet. Build a runner or launch GTA VI to view output.</p>
                ) : (
                  logs.map((entry, idx) => (
                    <div
                      key={idx}
                      className={entry.level === 'warn' ? 'text-amber-300/90' : 'text-gray-300'}
                    >
                      {entry.text}
                    </div>
                  ))
                )}
                <div ref={logsEndRef} />
              </div>
            </div>
          )}
        </div>
      </div>
      <OverlayScrollbar {...overlayScrollbar} />

      {/* 2-STEP SETUP WIZARD MODAL */}
      {setupOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-white/10 bg-[#1e1f20] shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.07] px-6 py-4">
              <div>
                <h2 className="text-base font-semibold text-white">Setup GTA VI</h2>
                <p className="text-xs text-gray-400">
                  {setupStep === 1
                    ? 'Step 1 of 2 · Select your local game folder and executable'
                    : setupStep === 2
                    ? 'Step 2 of 2 · Choose or add a compatibility runner'
                    : 'Setup complete'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSetupOpen(false)}
                className="rounded-lg p-1.5 text-gray-400 hover:bg-white/10 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-6 space-y-5">
              {setupStep === 1 && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-gray-200">Game Folder</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draftFolder}
                        onChange={(e) => setDraftFolder(e.target.value)}
                        onBlur={() => saveConfigPatch({ gameFolder: draftFolder })}
                        placeholder="e.g. D:\Games\Grand Theft Auto VI"
                        className="h-9 flex-1 rounded-lg border border-white/10 bg-[#161616] px-3 font-mono text-xs text-gray-200 outline-none focus:border-white/30"
                      />
                      <button
                        type="button"
                        onClick={handlePickGameFolder}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-3.5 text-xs font-medium text-white hover:bg-white/[0.12]"
                      >
                        <FolderOpen size={14} />
                        <span>Browse</span>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-gray-200">Game Executable (.exe)</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draftExe}
                        onChange={(e) => setDraftExe(e.target.value)}
                        onBlur={() => saveConfigPatch({ gameExe: draftExe })}
                        placeholder="e.g. D:\Games\Grand Theft Auto VI\game.exe"
                        className="h-9 flex-1 rounded-lg border border-white/10 bg-[#161616] px-3 font-mono text-xs text-gray-200 outline-none focus:border-white/30"
                      />
                      <button
                        type="button"
                        onClick={handlePickGameExe}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-3.5 text-xs font-medium text-white hover:bg-white/[0.12]"
                      >
                        <FolderOpen size={14} />
                        <span>Browse</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await saveConfigPatch({ gameFolder: draftFolder, gameExe: draftExe });
                        setSetupStep(2);
                      }}
                      disabled={!draftExe.trim()}
                      className="inline-flex h-9 items-center rounded-full bg-white px-5 text-xs font-semibold text-black hover:bg-gray-200 disabled:opacity-40"
                    >
                      Next: Choose Runner
                    </button>
                  </div>
                </div>
              )}

              {setupStep === 2 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-gray-300">Available Runners</span>
                    <button
                      type="button"
                      onClick={() => setCustomModalOpen(true)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-white hover:underline"
                    >
                      <Plus size={13} />
                      <span>Add Custom Runner</span>
                    </button>
                  </div>

                  <div className="max-h-72 overflow-y-auto rounded-lg border border-white/[0.07] bg-[#18191a] divide-y divide-white/[0.06]">
                    {(state?.runners || []).map((runner) => {
                      const selected = draftRunnerId === runner.id;
                      const isBuilding = busyAction === `build:${runner.id}`;
                      return (
                        <div
                          key={runner.id}
                          onClick={() => handleSelectRunner(runner.id)}
                          className={`flex cursor-pointer flex-col gap-2 px-4 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                            selected ? 'bg-white/[0.06]' : 'hover:bg-white/[0.03]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-white">{runner.name}</span>
                              {runner.isInstalled && (
                                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
                                  Ready
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-gray-400">{runner.notes}</p>
                          </div>

                          <div
                            className="flex items-center gap-2 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => handleLinkRunnerExe(runner.id)}
                              disabled={Boolean(busyAction)}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-2.5 text-[11px] text-gray-200 hover:bg-white/[0.1]"
                            >
                              <FolderOpen size={12} />
                              <span>Browse .exe</span>
                            </button>
                            {runner.canBuildFromSource && (
                              <button
                                type="button"
                                onClick={() => handleBuildRunner(runner.id)}
                                disabled={Boolean(busyAction)}
                                className="inline-flex h-7 items-center gap-1 rounded-md bg-white px-2.5 text-[11px] font-semibold text-black hover:bg-gray-200 disabled:opacity-50"
                              >
                                {isBuilding ? <LoaderCircle size={12} className="animate-spin" /> : <Hammer size={12} />}
                                <span>{runner.isInstalled ? 'Rebuild' : 'Build'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={() => setSetupStep(1)}
                      className="text-xs text-gray-400 hover:text-white"
                    >
                      Back
                    </button>
                    {state?.isSetupComplete && (
                      <button
                        type="button"
                        onClick={() => setSetupStep(3)}
                        className="inline-flex h-9 items-center rounded-full bg-white px-5 text-xs font-semibold text-black hover:bg-gray-200"
                      >
                        Finish
                      </button>
                    )}
                  </div>
                </div>
              )}

              {setupStep === 3 && (
                <div className="py-4 text-center space-y-4">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
                    <CheckCircle2 size={24} />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-lg font-semibold text-white">GTA 6 Setup successful!</h3>
                    <p className="text-xs text-gray-400">
                      Ready to launch using {activeRunner?.name || 'selected runner'}.
                    </p>
                  </div>
                  <div className="flex justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setSetupOpen(false)}
                      className="inline-flex h-10 items-center rounded-full border border-white/15 px-5 text-xs font-medium text-gray-200 hover:bg-white/[0.08]"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={handleLaunchOrStop}
                      className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-6 text-xs font-semibold text-black hover:bg-gray-200"
                    >
                      <Play size={14} fill="currentColor" />
                      <span>Launch Game</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ADD CUSTOM RUNNER MODAL */}
      {customModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleAddCustomRunner}
            className="w-full max-w-md overflow-hidden rounded-xl border border-white/10 bg-[#1e1f20] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Add Custom Runner</h3>
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="text-gray-400 hover:text-white"
              >
                <X size={15} />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-gray-300">Runner Name</label>
                <input
                  type="text"
                  required
                  value={customDraft.name}
                  onChange={(e) => setCustomDraft((p) => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. My Custom Runner"
                  className="mt-1 h-9 w-full rounded-lg border border-white/10 bg-[#161616] px-3 text-xs text-gray-200 outline-none focus:border-white/30"
                />
              </div>
              <div>
                <label className="text-xs text-gray-300">Runner Executable (.exe)</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="text"
                    value={customDraft.exePath}
                    onChange={(e) => setCustomDraft((p) => ({ ...p, exePath: e.target.value }))}
                    placeholder="Optional if building from GitHub"
                    className="h-9 flex-1 rounded-lg border border-white/10 bg-[#161616] px-3 font-mono text-xs text-gray-200 outline-none focus:border-white/30"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const picked = await invoke('pick_game_executable', { defaultPath: null }).catch(() => null);
                      if (picked) setCustomDraft((p) => ({ ...p, exePath: picked }));
                    }}
                    className="h-9 rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs text-white hover:bg-white/[0.12]"
                  >
                    Browse
                  </button>
                </div>
              </div>
              <div>
                <label className="text-xs text-gray-300">GitHub Repo URL (optional)</label>
                <input
                  type="text"
                  value={customDraft.gitUrl}
                  onChange={(e) => setCustomDraft((p) => ({ ...p, gitUrl: e.target.value }))}
                  placeholder="https://github.com/..."
                  className="mt-1 h-9 w-full rounded-lg border border-white/10 bg-[#161616] px-3 font-mono text-xs text-gray-200 outline-none focus:border-white/30"
                />
              </div>
              <div>
                <label className="text-xs text-gray-300">Launch Arguments</label>
                <input
                  type="text"
                  value={customDraft.launchArgs}
                  onChange={(e) => setCustomDraft((p) => ({ ...p, launchArgs: e.target.value }))}
                  className="mt-1 h-9 w-full rounded-lg border border-white/10 bg-[#161616] px-3 font-mono text-xs text-gray-200 outline-none focus:border-white/30"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="h-9 rounded-lg border border-white/10 px-4 text-xs text-gray-300 hover:bg-white/[0.06]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-9 rounded-lg bg-white px-4 text-xs font-semibold text-black hover:bg-gray-200"
              >
                Save Runner
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
