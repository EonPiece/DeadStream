import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Activity,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Folder,
  FolderGit2,
  FolderOpen,
  Gamepad2,
  Hammer,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { DialogShell } from '../components/modals/DialogShell';
import gta6HeroImg from '../assets/gta6-hero.jpg';
import gta6LogoSvg from '../assets/gta6-logo.svg';

const DEFAULT_CUSTOM_RUNNER = {
  name: '',
  gitUrl: '',
  branch: '',
  exePath: '',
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
  const [section, setSection] = useState('launch'); // 'launch' | 'mods' | 'portwatch' | 'logs'
  const [errorMsg, setErrorMsg] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [runnerProgress, setRunnerProgress] = useState(null);
  const [interruptedRunnerName, setInterruptedRunnerName] = useState('');

  // Setup wizard state
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupStep, setSetupStep] = useState(1);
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

  const refreshState = useCallback(
    async (syncDrafts = false) => {
      if (!window.__TAURI_INTERNALS__) {
        setLoading(false);
        return;
      }
      try {
        const next = await invoke('gta6_get_state');
        setState(next);
        if (next?.interruptedInstallRunner) {
          setInterruptedRunnerName(next.interruptedInstallRunner);
        }
        if (syncDrafts) syncDraftsFromState(next);
        invoke('gta6_get_vodka_runtime_status')
          .then((items) => setVodkaRuntimes(Array.isArray(items) ? items : []))
          .catch(() => {});
      } catch (err) {
        setErrorMsg(String(err?.message || err || 'Failed loading GTA VI state.'));
      } finally {
        setLoading(false);
      }
    },
    [syncDraftsFromState]
  );

  useEffect(() => {
    refreshState(true);
  }, [refreshState]);

  useEffect(() => {
    if (!isActive) return;
    refreshState(false);
  }, [isActive, refreshState]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let unlistenLog = null;
    let unlistenProgress = null;
    listen('gta6-log', (event) => {
      const payload = event?.payload;
      if (!payload?.line) return;
      setLogs((prev) => [
        ...prev.slice(-240),
        { text: payload.line, level: payload.level || 'info' },
      ]);
    })
      .then((fn) => {
        unlistenLog = fn;
      })
      .catch(() => {});
    listen('gta6-runner-progress', (event) => {
      const payload = event?.payload;
      if (!payload?.runnerId) return;
      setRunnerProgress(payload);
    })
      .then((fn) => {
        unlistenProgress = fn;
      })
      .catch(() => {});
    return () => {
      unlistenLog?.();
      unlistenProgress?.();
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
    if (section === 'mods' && communitySaves.length === 0 && !loadingSaves) {
      loadCommunitySaves();
    }
    if (section === 'portwatch' && !portwatch && !loadingPortwatch) {
      loadPortwatch();
    }
  }, [
    section,
    communitySaves.length,
    loadingSaves,
    loadCommunitySaves,
    portwatch,
    loadingPortwatch,
    loadPortwatch,
  ]);

  const activeRunner = useMemo(() => {
    if (!state?.runners?.length) return null;
    return (
      state.runners.find((r) => r.id === state.config?.selectedRunnerId) ||
      state.runners.find((r) => r.id === draftRunnerId) ||
      null
    );
  }, [state, draftRunnerId]);

  const saveConfigPatch = async (patch) => {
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
        await saveConfigPatch({ gameFolder: selected }, 'Game folder updated');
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
        await saveConfigPatch(
          { gameFolder: nextFolder, gameExe: selected },
          'Game executable updated'
        );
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
    setRunnerProgress({
      runnerId,
      stage: 'Starting...',
      percent: 2,
      detail: 'Preparing runner setup...',
    });
    setErrorMsg('');
    try {
      const next = await invoke('gta6_setup_runner_from_repo', { runnerId });
      setState(next);
      syncDraftsFromState(next);
      if (setupOpen && next.isSetupComplete) {
        setSetupStep(3);
      }
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Runner build failed.'));
    } finally {
      setBusyAction('');
      setRunnerProgress(null);
    }
  };

  const handleSelectRunner = async (runnerId, runnerName) => {
    setDraftRunnerId(runnerId);
    const next = await saveConfigPatch({ selectedRunnerId: runnerId }, `Selected ${runnerName}`);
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

  const handleUninstallRunner = async (runnerId, removeCustom = false) => {
    if (!window.__TAURI_INTERNALS__) return;
    setBusyAction(`uninstall:${runnerId}`);
    setErrorMsg('');
    try {
      const next = await invoke('gta6_uninstall_runner', {
        runnerId,
        removeCustom,
      });
      setState(next);
      syncDraftsFromState(next);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed uninstalling runner.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleAddCustomRunner = async (e) => {
    e.preventDefault();
    const name = customDraft.name.trim();
    if (!name) return;
    const gitUrl = customDraft.gitUrl.trim();
    const exePath = customDraft.exePath.trim();
    if (!gitUrl && !exePath) {
      setErrorMsg('Provide a GitHub repository URL (or a local .exe path).');
      return;
    }
    const id = `custom-${
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || Date.now()
    }`;
    const nextRunner = {
      id,
      name,
      exePath,
      gitUrl,
      branch: customDraft.branch.trim(),
      launchArgs: customDraft.launchArgs.trim() || 'run "{gameExe}" --execute',
      notes: customDraft.notes.trim() || (gitUrl ? 'Custom GitHub runner' : 'Custom user runner'),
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
      `${name} added`
    );
    if (next) {
      setCustomDraft(DEFAULT_CUSTOM_RUNNER);
      setCustomModalOpen(false);
      if (gitUrl && !exePath) {
        await handleBuildRunner(id);
      } else if (setupOpen && next.isSetupComplete) {
        setSetupStep(3);
      }
    }
  };

  const handleInstallVodkaRuntimes = async (componentKey = null) => {
    if (!window.__TAURI_INTERNALS__) return;
    setInstallingRuntime(componentKey || 'all');
    setErrorMsg('');
    try {
      const updated = await invoke('gta6_install_vodka_runtimes', {
        components: componentKey ? [componentKey] : null,
      });
      setVodkaRuntimes(Array.isArray(updated) ? updated : []);
    } catch (err) {
      setErrorMsg(String(err?.message || err || 'Failed installing Vodka runtime DLLs.'));
    } finally {
      setInstallingRuntime('');
    }
  };

  const handleInstallCommunitySave = async (fileName) => {
    if (!window.__TAURI_INTERNALS__) return;
    setInstallingSave(fileName);
    setErrorMsg('');
    try {
      const next = await invoke('gta6_install_community_save', { fileName });
      setState(next);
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

  const copyText = (text) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
  };

  const openSetupWizard = () => {
    syncDraftsFromState(state);
    setSetupStep(state?.config?.gameExe ? 2 : 1);
    setSetupOpen(true);
  };

  const renderRunnerProgress = () => {
    if (!runnerProgress) return null;
    const pct = Math.max(0, Math.min(100, Number(runnerProgress.percent || 0)));
    return (
      <div className="rounded-xl border border-[#323236] bg-[#1a1a1c] p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-zinc-100">
            <LoaderCircle className="w-3.5 h-3.5 animate-spin text-zinc-300" />
            <span>{runnerProgress.stage || 'Installing runner...'}</span>
          </div>
          <span className="font-mono text-[11px] text-zinc-400">{pct}%</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#2a2a2d]">
          <div
            className="h-full rounded-full bg-white transition-all duration-300 ease-out"
            style={{ width: `${pct}%` }}
          />
        </div>
        {runnerProgress.detail && (
          <p className="truncate font-mono text-[11px] text-zinc-400">
            {runnerProgress.detail}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616] text-zinc-100">
      <div ref={scrollRef} className="h-full w-full overflow-y-auto no-scrollbar">
        {/* Full-Bleed Edge-to-Edge Hero Wallpaper */}
        <header className="relative w-full h-[38vw] min-h-[290px] max-h-[480px] overflow-hidden select-none">
          <img
            src={gta6HeroImg}
            alt="Grand Theft Auto VI Artwork"
            draggable={false}
            className="w-full h-full object-cover object-top"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#161616] via-[#161616]/35 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#161616]/60 via-transparent to-transparent" />

          {/* Wordmark & Action Bar Aligned with Content Grid */}
          <div className="absolute inset-x-0 bottom-0">
            <div className="max-w-4xl mx-auto px-5 sm:px-8 pb-6 space-y-5">
              <div>
                <img
                  src={gta6LogoSvg}
                  alt="Grand Theft Auto VI"
                  draggable={false}
                  className="h-20 sm:h-24 w-auto object-contain drop-shadow-[0_6px_24px_rgba(0,0,0,0.9)]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleLaunchOrStop}
                    disabled={loading || busyAction === 'launch' || busyAction === 'stop'}
                    className={`group inline-flex items-center justify-center gap-2.5 px-7 py-2.5 rounded-[5px] border font-semibold text-sm tracking-wide uppercase active:scale-[0.99] transition-all shadow-lg shadow-black/40 disabled:opacity-50 ${
                      state?.isRunning
                        ? 'bg-red-600 hover:bg-red-700 border-red-400/60 text-white'
                        : state?.isSetupComplete
                        ? 'bg-[#197236] hover:bg-[#1e833f] border-[#3aa35b] text-white'
                        : 'bg-white hover:bg-zinc-200 border-white text-[#161616]'
                    }`}
                  >
                    {busyAction === 'launch' || busyAction === 'stop' ? (
                      <LoaderCircle className="w-4 h-4 animate-spin" />
                    ) : state?.isRunning ? (
                      <Square className="w-3.5 h-3.5 fill-white text-white" />
                    ) : state?.isSetupComplete ? (
                      <Play className="w-4 h-4 fill-white text-white" />
                    ) : (
                      <Wrench className="w-4 h-4" />
                    )}
                    <span>
                      {state?.isRunning
                        ? 'STOP'
                        : state?.isSetupComplete
                        ? 'LAUNCH'
                        : 'SETUP RUNNER & GAME FILES'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={openSetupWizard}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[5px] bg-[#222324]/90 backdrop-blur-sm hover:bg-[#2d2e30] text-zinc-200 hover:text-white border border-[#38383c] text-sm font-medium transition-colors"
                  >
                    <SlidersHorizontal className="w-4 h-4 text-zinc-300" />
                    <span>Setup / Runners</span>
                  </button>
                </div>

                {state?.config?.selectedRunnerId && activeRunner?.isInstalled && (
                  <div className="hidden sm:flex items-center gap-2 text-xs text-zinc-400">
                    <span className="text-zinc-500">Runner:</span>
                    <span className="font-medium text-zinc-200">{activeRunner.name}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* Main Centered Container */}
        <main className="w-full max-w-4xl mx-auto px-5 sm:px-8 pt-2 pb-12">
          {errorMsg && (
            <div className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-red-400/25 bg-red-500/10 px-4 py-3 text-xs text-red-200">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg('')}
                className="text-red-200/70 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Clean Navigation Tabs */}
          <div className="border-b border-[#2e2e32] mb-8">
            <nav
              className="-mb-px flex items-center gap-6 sm:gap-8 overflow-x-auto no-scrollbar"
              aria-label="Tabs"
            >
              {[
                { id: 'launch', label: 'Launch & Runners', icon: Gamepad2 },
                { id: 'mods', label: 'Mods & Saves', icon: FolderGit2 },
                { id: 'portwatch', label: 'Portwatch VI', icon: Activity },
                { id: 'logs', label: 'Logs', icon: Terminal, badge: logs.length },
              ].map((tab) => {
                const Icon = tab.icon;
                const isActiveTab = section === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSection(tab.id)}
                    className={`py-3 text-sm font-medium whitespace-nowrap flex items-center gap-2 border-b-2 transition-colors ${
                      isActiveTab
                        ? 'border-white text-white'
                        : 'border-transparent text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${isActiveTab ? 'text-zinc-200' : ''}`} />
                    <span>{tab.label}</span>
                    {tab.id === 'logs' && (
                      <span className="px-1.5 py-0.5 text-[11px] rounded-md bg-[#28282b] text-zinc-300 font-mono">
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* TAB 1: LAUNCH & RUNNERS */}
          {section === 'launch' && (
            <div className="space-y-9">
              {/* Group 1: Game Files & Launch */}
              <div className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h2 className="text-sm font-medium text-zinc-100">Game Files & Launch</h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Point DeadStream at your local unpacked game files.
                    </p>
                  </div>
                  {state?.config?.gameFolder && (
                    <button
                      type="button"
                      onClick={() => handleOpenFolder('game')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white bg-[#28282b] hover:bg-[#313135] border border-[#38383c] transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-zinc-300" />
                      <span>Open Folder</span>
                    </button>
                  )}
                </div>

                <div className="rounded-xl bg-[#222324] border border-[#323236] divide-y divide-[#323236]">
                  {/* Row 1: Game Folder */}
                  <div className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-zinc-100">Game Folder</div>
                      <div className="flex items-center gap-2 mt-1">
                        <code className="text-xs font-mono text-zinc-400 truncate block">
                          {state?.config?.gameFolder || 'Not selected'}
                        </code>
                        {state?.config?.gameFolder && (
                          <button
                            type="button"
                            onClick={() => copyText(state.config.gameFolder)}
                            className="text-zinc-500 hover:text-zinc-300 transition-colors shrink-0"
                            title="Copy path"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handlePickGameFolder}
                      className="shrink-0 self-start sm:self-center inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white bg-[#2a2a2d] hover:bg-[#333337] border border-[#3b3b40] transition-colors"
                    >
                      <Folder className="w-3.5 h-3.5 text-zinc-300" />
                      <span>Browse Folder</span>
                    </button>
                  </div>

                  {/* Row 2: Game Executable */}
                  <div className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-zinc-100">Game Executable (.exe)</div>
                      <div className="flex items-center gap-2 mt-1">
                        <code className="text-xs font-mono text-zinc-400 truncate block">
                          {state?.config?.gameExe || 'Not selected'}
                        </code>
                        {state?.config?.gameExe && (
                          <button
                            type="button"
                            onClick={() => copyText(state.config.gameExe)}
                            className="text-zinc-500 hover:text-zinc-300 transition-colors shrink-0"
                            title="Copy path"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handlePickGameExe}
                      className="shrink-0 self-start sm:self-center inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white bg-[#2a2a2d] hover:bg-[#333337] border border-[#3b3b40] transition-colors"
                    >
                      <FileCode className="w-3.5 h-3.5 text-zinc-300" />
                      <span>Browse .exe</span>
                    </button>
                  </div>

                  {/* Row 3: Disable Mods Toggle */}
                  <div className="p-4 sm:px-5 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-zinc-100">Disable Mods on Launch</div>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Launches without loading mods across all runners.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(state?.config?.disableMods)}
                      onClick={() => {
                        const nextVal = !state?.config?.disableMods;
                        saveConfigPatch(
                          { disableMods: nextVal },
                          nextVal
                            ? 'Mods disabled on launch (LARP_NO_MODS=1)'
                            : 'Mods enabled on launch'
                        );
                      }}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        state?.config?.disableMods ? 'bg-white' : 'bg-[#333337]'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full shadow ring-0 transition duration-200 ease-in-out ${
                          state?.config?.disableMods
                            ? 'translate-x-4 bg-[#161616]'
                            : 'translate-x-0 bg-zinc-400'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </div>

              {/* Group 2: Compatibility Runners */}
              <div className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h2 className="text-sm font-medium text-zinc-100">Compatibility Runners</h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Select a built-in runner, link an existing .exe, or add your own.
                    </p>
                  </div>
                  {!busyAction && !runnerProgress && (
                    <button
                      type="button"
                      onClick={() => setCustomModalOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white bg-[#28282b] hover:bg-[#313135] border border-[#38383c] transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5 text-zinc-300" />
                      <span>Add Custom Runner</span>
                    </button>
                  )}
                </div>

                {renderRunnerProgress()}

                <div className="rounded-xl bg-[#222324] border border-[#323236] divide-y divide-[#323236]">
                  {(state?.runners || []).map((runner) => {
                    const isSelected = state?.config?.selectedRunnerId === runner.id;
                    const isBuilding = busyAction === `build:${runner.id}`;
                    const isLinking = busyAction === `link:${runner.id}`;
                    const isUninstalling = busyAction === `uninstall:${runner.id}`;
                    return (
                      <div
                        key={runner.id}
                        onClick={() => handleSelectRunner(runner.id, runner.name)}
                        className={`cursor-pointer p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                          isSelected ? 'bg-[#27282a]' : 'hover:bg-[#27282a]'
                        }`}
                      >
                        <div className="flex items-start gap-3.5 min-w-0">
                          <div
                            className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                              isSelected ? 'border-white' : 'border-zinc-500'
                            }`}
                          >
                            <div
                              className={`w-2 h-2 rounded-full ${
                                isSelected ? 'bg-white' : 'bg-transparent'
                              }`}
                            />
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className={`text-sm font-medium ${
                                  isSelected ? 'text-white' : 'text-zinc-200'
                                }`}
                              >
                                {runner.name}
                              </span>
                              {runner.isInstalled ? (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-400">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                                  Ready
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#2e2e32] text-zinc-400">
                                  Not set up
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-zinc-400">{runner.notes}</p>
                            {runner.exePath && (
                              <code className="text-[11px] font-mono text-zinc-400/80 truncate block pt-0.5">
                                {runner.exePath}
                              </code>
                            )}
                          </div>
                        </div>

                        <div
                          className="flex flex-wrap items-center gap-2 shrink-0 pl-7 sm:pl-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => handleLinkRunnerExe(runner.id)}
                            disabled={Boolean(busyAction)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white bg-[#2a2a2d] hover:bg-[#333337] border border-[#3b3b40] transition-colors disabled:opacity-50"
                          >
                            {isLinking ? (
                              <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Folder className="w-3.5 h-3.5 text-zinc-300" />
                            )}
                            <span>Browse .exe</span>
                          </button>

                          {runner.canBuildFromSource && (
                            <button
                              type="button"
                              onClick={() => handleBuildRunner(runner.id)}
                              disabled={Boolean(busyAction)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-50 ${
                                runner.isInstalled
                                  ? 'bg-white hover:bg-zinc-200 text-[#161616]'
                                  : 'text-zinc-200 hover:text-white bg-[#2a2a2d] hover:bg-[#333337] border border-[#3b3b40]'
                              }`}
                            >
                              {isBuilding ? (
                                <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                              ) : runner.isInstalled ? (
                                <RefreshCw className="w-3.5 h-3.5" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )}
                              <span>{runner.isInstalled ? 'Update' : 'Install'}</span>
                            </button>
                          )}

                          {runner.isInstalled && (
                            <button
                              type="button"
                              onClick={() => handleUninstallRunner(runner.id, false)}
                              disabled={Boolean(busyAction)}
                              title="Uninstall runner files"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-red-300 hover:text-red-200 bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 transition-colors disabled:opacity-50"
                            >
                              {isUninstalling ? (
                                <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                              <span>Uninstall</span>
                            </button>
                          )}

                          {runner.isCustom && (
                            <button
                              type="button"
                              onClick={() => handleUninstallRunner(runner.id, true)}
                              disabled={Boolean(busyAction)}
                              title="Remove custom runner"
                              className="inline-flex items-center justify-center p-1.5 rounded-lg text-zinc-400 hover:text-red-300 bg-[#2a2a2d] hover:bg-red-500/15 border border-[#3b3b40] hover:border-red-500/25 transition-colors disabled:opacity-50"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Group 3: Vodka Runtime DLLs (only shown when Vodka is selected) */}
              {state?.config?.selectedRunnerId === 'vodka' && (
              <div className="space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center justify-between px-1">
                  <div>
                    <h2 className="text-sm font-medium text-zinc-100">Vodka Runtime DLLs</h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      DLSS, Streamline, FSR, XeSS, D3D12, and MFG-Unlocker (
                      {vodkaRuntimes.filter((r) => r.installed).length}/{vodkaRuntimes.length} ready).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleInstallVodkaRuntimes(null)}
                    disabled={Boolean(installingRuntime) || Boolean(busyAction)}
                    className="inline-flex self-start sm:self-center items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-200 text-[#161616] transition-colors disabled:opacity-50"
                  >
                    {installingRuntime === 'all' ? (
                      <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>Install All Runtimes</span>
                  </button>
                </div>

                <div className="rounded-xl bg-[#222324] border border-[#323236] grid grid-cols-1 sm:grid-cols-2 gap-px bg-[#323236] overflow-hidden">
                  {vodkaRuntimes.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-3 bg-[#222324] p-4 sm:px-5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-zinc-100">{item.label}</span>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                              item.installed
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-[#2e2e32] text-zinc-400'
                            }`}
                          >
                            {item.installed ? 'Ready' : 'Missing'}
                          </span>
                        </div>
                        <div className="truncate font-mono text-[11px] text-zinc-500 mt-0.5">
                          {item.marker}
                        </div>
                      </div>
                      {!item.installed && (
                        <button
                          type="button"
                          onClick={() => handleInstallVodkaRuntimes(item.key)}
                          disabled={Boolean(installingRuntime) || Boolean(busyAction)}
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[#3b3b40] bg-[#2a2a2d] hover:bg-[#333337] px-2.5 text-[11px] font-medium text-zinc-200 disabled:opacity-50"
                        >
                          {installingRuntime === item.key ? (
                            <LoaderCircle className="w-3 h-3 animate-spin" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          <span>Install</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
              )}
            </div>
          )}

          {/* TAB 2: MODS & SAVES */}
          {section === 'mods' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* Saves Card */}
              <div className="rounded-xl bg-[#222324] border border-[#323236] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-zinc-100">Saves</div>
                    <div className="truncate font-mono text-[11px] text-zinc-500 mt-0.5">
                      {state?.savesFolder || 'Auto-created on import'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleImportLocalSave}
                      disabled={Boolean(busyAction)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-[#2a2a2d] hover:bg-[#333337] border border-[#3b3b40]"
                    >
                      <Upload className="w-3 h-3" />
                      <span>Import</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenFolder('saves')}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#3b3b40] bg-[#2a2a2d] hover:bg-[#333337] text-zinc-300"
                      title="Open Saves Folder"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between text-xs text-zinc-400">
                    <span>Community Saves (Americas Launcher)</span>
                    <button
                      type="button"
                      onClick={loadCommunitySaves}
                      disabled={loadingSaves}
                      className="hover:text-white inline-flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingSaves ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                  <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                    {communitySaves.map((fileName) => (
                      <div
                        key={fileName}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#323236] bg-[#1c1c1d] px-3 py-2"
                      >
                        <span className="truncate text-xs text-zinc-200">
                          {fileName.replace(/\.zip$/i, '')}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleInstallCommunitySave(fileName)}
                          disabled={Boolean(installingSave)}
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-[#2a2a2d] hover:bg-[#353538] border border-[#3b3b40] px-2.5 text-[11px] font-medium text-zinc-100 disabled:opacity-50"
                        >
                          {installingSave === fileName ? (
                            <LoaderCircle className="w-3 h-3 animate-spin" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          <span>Install</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="divide-y divide-[#323236] text-xs">
                  {(state?.saveFiles || []).map((entry) => (
                    <div key={entry.path} className="py-2 flex items-center justify-between">
                      <span className="truncate font-mono text-zinc-300">{entry.name}</span>
                      <span className="font-mono text-zinc-500">
                        {entry.isDir ? 'Folder' : formatFileSize(entry.size)}
                      </span>
                    </div>
                  ))}
                  {(state?.saveFiles || []).length === 0 && (
                    <div className="py-2 text-zinc-500">No local save files yet.</div>
                  )}
                </div>
              </div>

              {/* Mods Card */}
              <div className="rounded-xl bg-[#222324] border border-[#323236] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-zinc-100">Active Mods</div>
                    <div className="truncate font-mono text-[11px] text-zinc-500 mt-0.5">
                      {state?.modsFolder || 'Auto-created on import'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleImportMod}
                      disabled={Boolean(busyAction)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-200 text-[#161616]"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Mod</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenFolder('mods')}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#3b3b40] bg-[#2a2a2d] hover:bg-[#333337] text-zinc-300"
                      title="Open Mods Folder"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-[#323236] text-xs">
                  {(state?.modFiles || []).map((entry) => (
                    <div key={entry.path} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-mono text-zinc-200">{entry.name}</div>
                        <div className="text-zinc-500 mt-0.5">
                          {entry.isDir ? 'Folder' : formatFileSize(entry.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteMod(entry.path)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                        title="Remove mod"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {(state?.modFiles || []).length === 0 && (
                    <div className="py-8 text-center text-zinc-500">
                      No mods installed yet. Click Add Mod to import a .zip, .asi, or .dll file.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: PORTWATCH VI */}
          {section === 'portwatch' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between px-1">
                <div>
                  <h2 className="text-sm font-medium text-zinc-100">Portwatch VI Live Progress</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Community runner compatibility rankings from portwatch-vi.xyz
                    {portwatch?.updatedAt ? ` · Updated ${portwatch.updatedAt}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadPortwatch}
                  disabled={loadingPortwatch}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-[#28282b] hover:bg-[#313135] border border-[#38383c]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingPortwatch ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {portwatch && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="p-5 rounded-xl bg-[#222324] border border-[#323236]">
                    <div className="text-xs text-zinc-400">Leading Runner</div>
                    <div className="mt-1 flex items-baseline justify-between">
                      <span className="text-base font-medium text-white">
                        {portwatch.leader?.name || '—'}
                      </span>
                      <span className="font-mono text-sm font-semibold text-emerald-400">
                        {portwatch.leader?.scoreText || '—'}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-zinc-400">
                      Reached: {portwatch.leader?.reached || '—'} · {portwatch.leader?.fpsText || '—'}
                    </div>
                  </div>
                  <div className="p-5 rounded-xl bg-[#222324] border border-[#323236]">
                    <div className="text-xs text-zinc-400">Top 3 Average Score</div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-white">
                      {portwatch.top3Average ? `${portwatch.top3Average.toFixed(1)}%` : '—'}
                    </div>
                    <div className="mt-1 text-xs text-zinc-400">
                      Based on {portwatch.race?.length || 0} verified builds
                    </div>
                  </div>
                </div>
              )}

              <div className="rounded-xl bg-[#222324] border border-[#323236] divide-y divide-[#323236]">
                {(portwatch?.race || []).map((entry) => (
                  <div
                    key={`${entry.rank}-${entry.name}`}
                    className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      <span className="w-6 shrink-0 font-mono text-xs text-zinc-500">
                        #{entry.rank}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-zinc-100">{entry.name}</div>
                        <div className="text-xs text-zinc-400">
                          Reached: {entry.reached} · {entry.fpsText} · {entry.gpuText}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="rounded-md bg-[#2e2e32] px-2.5 py-0.5 font-mono text-xs text-zinc-100">
                        {entry.scoreText}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          invoke('open_external_url', { url: entry.reportUrl }).catch(() => {})
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#3b3b40] bg-[#2a2a2d] hover:bg-[#333337] px-2.5 text-[11px] text-zinc-200"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Report</span>
                      </button>
                    </div>
                  </div>
                ))}
                {!loadingPortwatch && (!portwatch?.race || portwatch.race.length === 0) && (
                  <div className="p-6 text-center text-xs text-zinc-500">
                    No Portwatch VI entries available right now.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: LOGS */}
          {section === 'logs' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs text-zinc-400">Session diagnostic output</span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      navigator.clipboard
                        ?.writeText(logs.map((l) => l.text).join('\n'))
                        .catch(() => {})
                    }
                    className="text-xs text-zinc-400 hover:text-white transition-colors"
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogs([])}
                    className="text-xs text-zinc-400 hover:text-white transition-colors"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="p-4 rounded-xl bg-[#222324] border border-[#323236] font-mono text-xs space-y-1.5 text-zinc-300 h-80 overflow-y-auto">
                {logs.length === 0 ? (
                  <div className="text-zinc-500">
                    No logs yet. Install a runner or launch GTA VI to view output.
                  </div>
                ) : (
                  logs.map((entry, idx) => (
                    <div
                      key={idx}
                      className={entry.level === 'warn' ? 'text-amber-300/90' : 'text-zinc-300'}
                    >
                      {entry.text}
                    </div>
                  ))
                )}
                <div ref={logsEndRef} />
              </div>
            </div>
          )}
        </main>
      </div>
      <OverlayScrollbar {...overlayScrollbar} />

      {/* 2-STEP SETUP WIZARD MODAL */}
      <DialogShell
        open={setupOpen}
        onDismiss={() => setSetupOpen(false)}
        labelledBy="gta6-setup-title"
        className="w-full max-w-2xl rounded-xl border border-white/[0.08] bg-[#222324] shadow-2xl shadow-black/60 overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-white/[0.07] px-6 py-4">
          <div>
            <h2 id="gta6-setup-title" className="text-base font-semibold text-white">Setup GTA VI</h2>
            <p className="text-xs text-gray-400 mt-0.5">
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
            className="text-gray-400 hover:text-white p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
              {setupStep === 1 && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                      Game Folder
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draftFolder}
                        onChange={(e) => setDraftFolder(e.target.value)}
                        onBlur={() => saveConfigPatch({ gameFolder: draftFolder })}
                        placeholder="e.g. D:\Games\Grand Theft Auto VI"
                        className="flex-1 px-3 py-2 rounded-lg bg-[#161616] border border-[#353538] text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                      />
                      <button
                        type="button"
                        onClick={handlePickGameFolder}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-zinc-200 bg-[#2a2a2d] hover:bg-[#333337] border border-[#3b3b40]"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>Browse</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                      Game Executable (.exe)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draftExe}
                        onChange={(e) => setDraftExe(e.target.value)}
                        onBlur={() => saveConfigPatch({ gameExe: draftExe })}
                        placeholder="e.g. D:\Games\Grand Theft Auto VI\game.exe"
                        className="flex-1 px-3 py-2 rounded-lg bg-[#161616] border border-[#353538] text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                      />
                      <button
                        type="button"
                        onClick={handlePickGameExe}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-zinc-200 bg-[#2a2a2d] hover:bg-[#333337] border border-[#3b3b40]"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>Browse</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await saveConfigPatch({ gameFolder: draftFolder, gameExe: draftExe });
                        setSetupStep(2);
                      }}
                      disabled={!draftExe.trim()}
                      className="px-5 py-2 rounded-lg text-xs font-medium bg-white text-[#161616] hover:bg-zinc-200 disabled:opacity-40"
                    >
                      Next: Choose Runner
                    </button>
                  </div>
                </div>
              )}

              {setupStep === 2 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-300">Available Runners</span>
                    {!busyAction && !runnerProgress && (
                      <button
                        type="button"
                        onClick={() => setCustomModalOpen(true)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-white hover:underline"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Custom Runner</span>
                      </button>
                    )}
                  </div>

                  {renderRunnerProgress()}

                  <div className="max-h-72 overflow-y-auto rounded-xl bg-[#1a1a1c] border border-[#323236] divide-y divide-[#323236]">
                    {(state?.runners || []).map((runner) => {
                      const isBuilding = busyAction === `build:${runner.id}`;
                      return (
                        <div
                          key={runner.id}
                          onClick={() => handleSelectRunner(runner.id, runner.name)}
                          className="flex cursor-pointer flex-col gap-2 px-4 py-3 transition-colors hover:bg-[#232426] sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-white">{runner.name}</span>
                              {runner.isInstalled && (
                                <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-400">
                                  Ready
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-400">{runner.notes}</p>
                          </div>

                          <div
                            className="flex items-center gap-2 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => handleLinkRunnerExe(runner.id)}
                              disabled={Boolean(busyAction)}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#3b3b40] bg-[#2a2a2d] hover:bg-[#333337] px-2.5 text-[11px] text-zinc-200"
                            >
                              <Folder className="w-3 h-3" />
                              <span>Browse .exe</span>
                            </button>
                            {runner.canBuildFromSource && (
                              <button
                                type="button"
                                onClick={() => handleBuildRunner(runner.id)}
                                disabled={Boolean(busyAction)}
                                className="inline-flex h-7 items-center gap-1 rounded-md bg-white hover:bg-zinc-200 px-2.5 text-[11px] font-medium text-[#161616] disabled:opacity-50"
                              >
                                {isBuilding ? (
                                  <LoaderCircle className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Hammer className="w-3 h-3" />
                                )}
                                <span>{runner.isInstalled ? 'Update' : 'Install'}</span>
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
                      className="text-xs text-zinc-400 hover:text-white"
                    >
                      Back
                    </button>
                    {state?.isSetupComplete && (
                      <button
                        type="button"
                        onClick={() => setSetupStep(3)}
                        className="px-5 py-2 rounded-lg text-xs font-medium bg-white text-[#161616] hover:bg-zinc-200"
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
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-lg font-semibold text-white">GTA 6 Setup successful!</h3>
                    <p className="text-xs text-zinc-400">
                      Ready to launch using {activeRunner?.name || 'selected runner'}.
                    </p>
                  </div>
                  <div className="flex justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setSetupOpen(false)}
                      className="px-4 py-2 rounded-lg border border-[#38383c] text-xs font-medium text-zinc-300 hover:text-white"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={handleLaunchOrStop}
                      className="inline-flex items-center gap-2 px-6 py-2 rounded-[5px] bg-[#197236] hover:bg-[#1e833f] border border-[#3aa35b] text-xs font-semibold uppercase text-white"
                    >
                      <Play className="w-3.5 h-3.5 fill-white" />
                      <span>LAUNCH</span>
                    </button>
                  </div>
                </div>
              )}
        </div>
      </DialogShell>

      {/* Custom Runner Minimal Modal */}
      <DialogShell
        open={customModalOpen}
        onDismiss={() => setCustomModalOpen(false)}
        labelledBy="gta6-custom-runner-title"
        className="w-full max-w-md rounded-xl border border-white/[0.08] bg-[#222324] p-6 shadow-2xl shadow-black/60"
      >
        <form onSubmit={handleAddCustomRunner} className="space-y-5">
            <div className="flex items-center justify-between">
              <h3 id="gta6-custom-runner-title" className="text-base font-semibold text-white">Add Custom Runner</h3>
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">Runner Name</label>
                <input
                  type="text"
                  required
                  value={customDraft.name}
                  onChange={(e) => setCustomDraft((p) => ({ ...p, name: e.target.value }))}
                  placeholder="e.g., My Custom Runner"
                  className="w-full px-3 py-2 rounded-lg bg-[#161616] border border-[#353538] text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  GitHub Repository URL
                </label>
                <input
                  type="text"
                  required={!customDraft.exePath.trim()}
                  value={customDraft.gitUrl}
                  onChange={(e) => setCustomDraft((p) => ({ ...p, gitUrl: e.target.value }))}
                  placeholder="https://github.com/owner/runner-repo"
                  className="w-full px-3 py-2 rounded-lg bg-[#161616] border border-[#353538] text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                />
                <p className="mt-1 text-[11px] text-zinc-500">
                  DeadStream clones, builds with Cargo, and auto-detects the runner .exe.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Branch (optional)
                  </label>
                  <input
                    type="text"
                    value={customDraft.branch}
                    onChange={(e) => setCustomDraft((p) => ({ ...p, branch: e.target.value }))}
                    placeholder="main"
                    className="w-full px-3 py-2 rounded-lg bg-[#161616] border border-[#353538] text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Launch Arguments
                  </label>
                  <input
                    type="text"
                    value={customDraft.launchArgs}
                    onChange={(e) => setCustomDraft((p) => ({ ...p, launchArgs: e.target.value }))}
                    className="w-full px-3 py-2 rounded-lg bg-[#161616] border border-[#353538] text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                  Local Executable (.exe) (optional override)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={customDraft.exePath}
                    onChange={(e) => setCustomDraft((p) => ({ ...p, exePath: e.target.value }))}
                    placeholder="Only needed for pre-built local .exe"
                    className="flex-1 px-3 py-2 rounded-lg bg-[#161616] border border-[#353538] text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const picked = await invoke('pick_game_executable', {
                        defaultPath: null,
                      }).catch(() => null);
                      if (picked) setCustomDraft((p) => ({ ...p, exePath: picked }));
                    }}
                    className="px-3 py-2 rounded-lg border border-[#3b3b40] bg-[#2a2a2d] hover:bg-[#333337] text-xs text-zinc-200"
                  >
                    Browse
                  </button>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-400 hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg text-xs font-medium bg-white text-[#161616] hover:bg-zinc-200 transition-colors"
              >
                {customDraft.gitUrl.trim() && !customDraft.exePath.trim() ? 'Add & Build' : 'Add Runner'}
              </button>
            </div>
        </form>
      </DialogShell>

      {/* Interrupted Runner Install Dialog */}
      <DialogShell
        open={Boolean(interruptedRunnerName)}
        onDismiss={() => setInterruptedRunnerName('')}
        labelledBy="gta6-interrupted-install-title"
        className="w-full max-w-md rounded-xl border border-white/[0.08] bg-[#222324] p-6 shadow-2xl shadow-black/60"
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 id="gta6-interrupted-install-title" className="text-base font-semibold text-white">
              Installing runner failed
            </h3>
            <button
              type="button"
              onClick={() => setInterruptedRunnerName('')}
              className="text-gray-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs leading-relaxed text-zinc-300">
            Installing <span className="font-medium text-white">{interruptedRunnerName}</span> was
            interrupted before it finished. Any partial files have been uninstalled — please restart
            the installation.
          </p>
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => setInterruptedRunnerName('')}
              className="px-4 py-2 rounded-lg text-xs font-medium bg-white text-[#161616] hover:bg-zinc-200 transition-colors"
            >
              OK
            </button>
          </div>
        </div>
      </DialogShell>
    </div>
  );
}
