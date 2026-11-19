import { useState, useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import {
  FolderOpen,
  RefreshCw,
  Check,
  CheckCircle2,
  AlertCircle,
  X,
  Minus,
  ArrowRight,
  Sparkles,
  LoaderCircle,
  FolderDown,
} from 'lucide-react';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';

export const InstallerView = ({ onFinish }) => {
  const [steamPath, setSteamPath] = useState('');
  const [isSteamValid, setIsSteamValid] = useState(false);
  const [isDetectingSteam, setIsDetectingSteam] = useState(false);
  const [steamError, setSteamError] = useState('');

  const [installPath, setInstallPath] = useState('');
  const [defaultInstallPath, setDefaultInstallPath] = useState('');

  // Toggles
  const [showInstalledGames, setShowInstalledGames] = useState(true);
  const [installBetterSteamTools, setInstallBetterSteamTools] = useState(true);
  const [createDesktopShortcut, setCreateDesktopShortcut] = useState(true);
  const [createStartMenuShortcut, setCreateStartMenuShortcut] = useState(true);
  const [launchOnFinish, setLaunchOnFinish] = useState(true);

  // Install State
  const [phase, setPhase] = useState('config'); // 'config' | 'installing' | 'completed' | 'error'
  const [progressPercent, setProgressPercent] = useState(0);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [installError, setInstallError] = useState('');

  const steps = [
    { id: 'steam', label: 'Configuring Steam installation directory' },
    { id: 'library', label: 'Applying library display preferences' },
    { id: 'tools', label: 'Deploying BetterSteamTools integration' },
    { id: 'shortcuts', label: 'Creating Desktop & Start Menu shortcuts' },
    { id: 'uninstaller', label: 'Registering Windows application entries' },
  ];

  // Initialize paths and auto-detect
  useEffect(() => {
    let isMounted = true;
    (async () => {
      try {
        const paths = await invoke('get_installer_default_paths');
        if (isMounted && paths) {
          setDefaultInstallPath(paths.defaultInstallDir || '');
          setInstallPath(paths.defaultInstallDir || '');
          if (paths.detectedSteamDir) {
            setSteamPath(paths.detectedSteamDir);
            setIsSteamValid(true);
          } else {
            handleAutoDetectSteam();
          }
        }
      } catch (e) {
        console.error('Error fetching default installer paths:', e);
        handleAutoDetectSteam();
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  const validateSteamPath = async (candidatePath) => {
    if (!candidatePath || !candidatePath.trim()) {
      setIsSteamValid(false);
      setSteamError('Please provide your Steam folder path.');
      return false;
    }
    try {
      const validated = await invoke('validate_steam_folder', { path: candidatePath.trim() });
      if (validated) {
        setIsSteamValid(true);
        setSteamError('');
        return true;
      }
    } catch (err) {
      setIsSteamValid(false);
      setSteamError('Folder does not contain steamapps or steam.exe');
      return false;
    }
    return false;
  };

  const handleBrowseSteam = async () => {
    try {
      const picked = await invoke('pick_steam_folder');
      if (picked) {
        setSteamPath(picked);
        await validateSteamPath(picked);
      }
    } catch (err) {
      console.error('Failed to browse steam folder:', err);
    }
  };

  const handleAutoDetectSteam = async () => {
    setIsDetectingSteam(true);
    setSteamError('');
    try {
      const detected = await invoke('detect_steam_folder');
      if (detected) {
        setSteamPath(detected);
        await validateSteamPath(detected);
      } else {
        setIsSteamValid(false);
        setSteamError('Steam installation not auto-detected on this system');
      }
    } catch {
      setIsSteamValid(false);
      setSteamError('Could not auto-detect Steam folder');
    } finally {
      setIsDetectingSteam(false);
    }
  };

  const handleBrowseInstallPath = async () => {
    try {
      const picked = await invoke('pick_install_directory', { defaultPath: installPath });
      if (picked) {
        setInstallPath(picked);
      }
    } catch (err) {
      console.error('Failed to pick install folder:', err);
    }
  };

  const handleStartInstallation = async () => {
    setPhase('installing');
    setInstallError('');
    setProgressPercent(10);
    setCurrentStepIndex(0);

    try {
      // Step 1: Save Steam folder
      if (steamPath && isSteamValid) {
        await invoke('set_steam_folder_registry', { path: steamPath.trim() }).catch(() => {});
      }
      setProgressPercent(30);
      setCurrentStepIndex(1);
      await new Promise((r) => setTimeout(r, 250));

      // Step 2: Set library preference
      await invoke('set_show_installed_games_preference', { enabled: showInstalledGames }).catch(() => {});
      setProgressPercent(50);
      setCurrentStepIndex(2);
      await new Promise((r) => setTimeout(r, 250));

      // Step 3: Install BetterSteamTools if opted in
      if (installBetterSteamTools && steamPath) {
        await invoke('install_better_steam_tools', { steamFolder: steamPath.trim(), zipUrl: null }).catch((e) => {
          console.warn('BetterSteamTools notice:', e);
        });
      }
      setProgressPercent(75);
      setCurrentStepIndex(3);
      await new Promise((r) => setTimeout(r, 250));

      // Step 4: Create shortcuts
      if (createDesktopShortcut || createStartMenuShortcut) {
        await invoke('create_app_shortcuts', {
          desktop: createDesktopShortcut,
          startMenu: createStartMenuShortcut,
        }).catch((e) => {
          console.warn('Shortcut creation notice:', e);
        });
      }
      setProgressPercent(90);
      setCurrentStepIndex(4);
      await new Promise((r) => setTimeout(r, 250));

      // Step 5: Register Windows Uninstaller
      await invoke('register_app_uninstaller', {
        installDir: installPath || defaultInstallPath,
      }).catch((e) => {
        console.warn('Uninstaller registration notice:', e);
      });

      try {
        localStorage.setItem('deadsteam_setup_completed', 'true');
      } catch {}

      setProgressPercent(100);
      setCurrentStepIndex(5);
      await new Promise((r) => setTimeout(r, 400));

      setPhase('completed');

      if (launchOnFinish) {
        await new Promise((r) => setTimeout(r, 600));
        onFinish?.();
      }
    } catch (err) {
      console.error('Installation error:', err);
      setInstallError(String(err?.message || err || 'Installation encountered an issue.'));
      setPhase('error');
    }
  };

  return (
    <div className="relative flex h-screen w-screen select-none flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#161616] text-gray-200 shadow-2xl shadow-black/90">
      {/* Titlebar Header */}
      <div
        data-tauri-drag-region
        className="relative z-50 flex h-9 w-full flex-shrink-0 items-center justify-between border-b border-white/5 bg-[#1a1a1a]/80 px-3 backdrop-blur-md"
      >
        <div data-tauri-drag-region className="flex items-center gap-2">
          <img
            src="/deadsteam-logo.png"
            alt="DeadSteam"
            data-tauri-drag-region
            className="h-4 w-4 object-contain pointer-events-none"
          />
          <span data-tauri-drag-region className="text-xs font-bold tracking-tight text-white/90">
            DeadSteam
          </span>
          <span
            data-tauri-drag-region
            className="rounded border border-white/10 bg-white/5 px-1.5 py-0.2 text-[10px] font-semibold text-gray-400"
          >
            Setup
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => getCurrentWindow().minimize()}
            title="Minimize"
            className="flex h-6 w-6 items-center justify-center rounded text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            onClick={() => getCurrentWindow().close()}
            title="Close"
            className="flex h-6 w-6 items-center justify-center rounded text-gray-400 transition-colors hover:bg-red-500/80 hover:text-white"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="relative flex flex-1 flex-col overflow-y-auto px-6 py-5">
        {/* Subtle Ambient Glow */}
        <div className="pointer-events-none absolute -top-12 left-1/2 h-36 w-80 -translate-x-1/2 rounded-full bg-cyan-500/10 blur-3xl" />

        {/* Branding Hero */}
        <div className="relative z-10 flex flex-col items-center text-center pb-4">
          <div className="relative mb-2 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-[#202121] shadow-lg shadow-black/50">
            <img
              src="/deadsteam-logo.png"
              alt="DeadSteam Emblem"
              className="h-10 w-10 object-contain drop-shadow"
            />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-white">DeadSteam Setup</h1>
          <p className="mt-0.5 text-xs text-gray-400">
            Discover games, sync manifests, and configure your Steam library.
          </p>
        </div>

        {/* Phase: Configuration */}
        {phase === 'config' && (
          <div className="space-y-4">
            {/* Section 1: Steam Directory */}
            <div className="rounded-xl border border-white/5 bg-[#202121] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-gray-200">Steam Directory</span>
                {isDetectingSteam ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-gray-400">
                    <LoaderCircle size={11} className="animate-spin text-cyan-400" />
                    Detecting...
                  </span>
                ) : isSteamValid ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                    <Check size={12} /> Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-400">
                    <AlertCircle size={12} /> Requires Steam
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={steamPath}
                  onChange={(e) => {
                    setSteamPath(e.target.value);
                    validateSteamPath(e.target.value);
                  }}
                  placeholder="C:\Program Files (x86)\Steam"
                  className="h-9 flex-1 rounded-lg border border-white/10 bg-[#161616] px-3 font-mono text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-cyan-500/60"
                  spellCheck="false"
                />
                <button
                  type="button"
                  onClick={handleBrowseSteam}
                  title="Browse Steam Folder"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs font-semibold text-gray-200 transition-colors hover:bg-white/[0.12] hover:text-white"
                >
                  <FolderOpen size={14} />
                  Browse
                </button>
                <button
                  type="button"
                  onClick={handleAutoDetectSteam}
                  disabled={isDetectingSteam}
                  title="Auto-Detect Steam"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/[0.06] text-gray-300 transition-colors hover:bg-white/[0.12] hover:text-white disabled:opacity-40"
                >
                  <RefreshCw size={13} className={isDetectingSteam ? 'animate-spin' : ''} />
                </button>
              </div>

              {steamError && (
                <p className="text-[11px] text-amber-400/90 leading-tight">{steamError}</p>
              )}
            </div>

            {/* Section 2: Preferences & Toggles */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-400 px-1">
                Installation Options
              </span>

              <div className="divide-y divide-white/5 rounded-xl border border-white/5 bg-[#202121]">
                {/* Toggle 1: Show installed Steam games */}
                <div className="flex items-center justify-between p-3 transition-colors hover:bg-white/[0.02]">
                  <div className="pr-4">
                    <p className="text-xs font-semibold text-gray-200">
                      Show installed Steam games in library
                    </p>
                    <p className="text-[11px] text-gray-400 leading-tight mt-0.5">
                      Display games already installed in your Steam account.
                    </p>
                  </div>
                  <ToggleSwitch
                    label="Show installed games"
                    checked={showInstalledGames}
                    onChange={setShowInstalledGames}
                  />
                </div>

                {/* Toggle 2: BetterSteamTools */}
                <div className="flex items-center justify-between p-3 transition-colors hover:bg-white/[0.02]">
                  <div className="pr-4">
                    <p className="text-xs font-semibold text-gray-200">
                      Deploy BetterSteamTools integration
                    </p>
                    <p className="text-[11px] text-gray-400 leading-tight mt-0.5">
                      Automatically installs SmokeAPI and Steam manifest hooks.
                    </p>
                  </div>
                  <ToggleSwitch
                    label="BetterSteamTools"
                    checked={installBetterSteamTools}
                    onChange={setInstallBetterSteamTools}
                  />
                </div>

                {/* Toggle 3: Desktop shortcut */}
                <div className="flex items-center justify-between p-3 transition-colors hover:bg-white/[0.02]">
                  <div className="pr-4">
                    <p className="text-xs font-semibold text-gray-200">Create Desktop shortcut</p>
                    <p className="text-[11px] text-gray-400 leading-tight mt-0.5">
                      Add a shortcut icon to your Windows desktop.
                    </p>
                  </div>
                  <ToggleSwitch
                    label="Desktop shortcut"
                    checked={createDesktopShortcut}
                    onChange={setCreateDesktopShortcut}
                  />
                </div>

                {/* Toggle 4: Start menu shortcut */}
                <div className="flex items-center justify-between p-3 transition-colors hover:bg-white/[0.02]">
                  <div className="pr-4">
                    <p className="text-xs font-semibold text-gray-200">Create Start Menu shortcut</p>
                    <p className="text-[11px] text-gray-400 leading-tight mt-0.5">
                      Pin DeadSteam to your Windows Start Menu & Apps.
                    </p>
                  </div>
                  <ToggleSwitch
                    label="Start Menu shortcut"
                    checked={createStartMenuShortcut}
                    onChange={setCreateStartMenuShortcut}
                  />
                </div>

                {/* Toggle 5: Launch on Finish */}
                <div className="flex items-center justify-between p-3 transition-colors hover:bg-white/[0.02]">
                  <div className="pr-4">
                    <p className="text-xs font-semibold text-gray-200">
                      Launch DeadSteam when finished
                    </p>
                    <p className="text-[11px] text-gray-400 leading-tight mt-0.5">
                      Open the app right after setup completes.
                    </p>
                  </div>
                  <ToggleSwitch
                    label="Launch on finish"
                    checked={launchOnFinish}
                    onChange={setLaunchOnFinish}
                  />
                </div>
              </div>
            </div>

            {/* Section 3: Install Location */}
            <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[#202121] px-3.5 py-2.5">
              <div className="flex items-center gap-2 overflow-hidden pr-3">
                <FolderDown size={15} className="flex-shrink-0 text-gray-400" />
                <div className="overflow-hidden truncate">
                  <p className="text-[10px] uppercase font-bold tracking-wider text-gray-400">
                    Install Location
                  </p>
                  <p className="truncate font-mono text-[11px] text-gray-300">
                    {installPath || defaultInstallPath}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleBrowseInstallPath}
                className="flex-shrink-0 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-gray-300 hover:bg-white/10 hover:text-white"
              >
                Change
              </button>
            </div>

            {/* Install Button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={handleStartInstallation}
                className="group relative flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-white text-xs font-bold text-black shadow-lg shadow-white/5 transition-all duration-150 hover:bg-gray-200 active:scale-[0.99]"
              >
                <span>Install DeadSteam</span>
                <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>
          </div>
        )}

        {/* Phase: Installing */}
        {phase === 'installing' && (
          <div className="flex flex-1 flex-col items-center justify-center space-y-6 py-4 animate-in fade-in duration-200">
            <div className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-[#202121] shadow-xl">
              <LoaderCircle size={32} className="animate-spin text-emerald-400" />
            </div>

            <div className="text-center">
              <h2 className="text-base font-bold text-white">Installing DeadSteam</h2>
              <p className="text-xs text-gray-400 mt-1">Configuring files and system integration...</p>
            </div>

            {/* Progress Bar */}
            <div className="w-full max-w-sm space-y-2">
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-300 ease-out"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className="flex justify-between text-[11px] font-mono text-gray-400">
                <span>Setting up...</span>
                <span>{progressPercent}%</span>
              </div>
            </div>

            {/* Steps Checklist */}
            <div className="w-full max-w-sm space-y-2 rounded-xl border border-white/5 bg-[#202121] p-4 text-xs">
              {steps.map((step, idx) => {
                const isDone = currentStepIndex > idx;
                const isCurrent = currentStepIndex === idx;
                return (
                  <div key={step.id} className="flex items-center gap-2.5">
                    {isDone ? (
                      <CheckCircle2 size={15} className="text-emerald-400 flex-shrink-0" />
                    ) : isCurrent ? (
                      <LoaderCircle
                        size={15}
                        className="animate-spin text-cyan-400 flex-shrink-0"
                      />
                    ) : (
                      <span className="h-3.5 w-3.5 rounded-full border border-white/20 flex-shrink-0" />
                    )}
                    <span
                      className={`truncate ${
                        isDone
                          ? 'text-gray-400 line-through'
                          : isCurrent
                          ? 'font-medium text-white'
                          : 'text-gray-500'
                      }`}
                    >
                      {step.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Phase: Completed */}
        {phase === 'completed' && (
          <div className="flex flex-1 flex-col items-center justify-center space-y-5 text-center animate-in zoom-in-95 duration-200">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-400 shadow-xl shadow-emerald-500/10">
              <Check size={32} />
            </div>

            <div>
              <h2 className="text-lg font-bold text-white">Installation Complete!</h2>
              <p className="mt-1 text-xs text-gray-400">
                DeadSteam has been configured and is ready to play.
              </p>
            </div>

            <div className="pt-4">
              <button
                type="button"
                onClick={() => onFinish?.()}
                className="group inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-white px-6 text-xs font-bold text-black shadow-lg transition-all hover:bg-gray-200 active:scale-[0.99]"
              >
                <Sparkles size={14} className="text-black" />
                <span>Launch DeadSteam</span>
              </button>
            </div>
          </div>
        )}

        {/* Phase: Error */}
        {phase === 'error' && (
          <div className="flex flex-1 flex-col items-center justify-center space-y-4 text-center animate-in fade-in duration-150">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-red-500/20 bg-red-500/10 text-red-400">
              <AlertCircle size={28} />
            </div>

            <div>
              <h2 className="text-base font-bold text-white">Setup Notice</h2>
              <p className="mt-1 max-w-xs text-xs text-red-300/90">{installError}</p>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPhase('config')}
                className="rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-gray-300 hover:bg-white/10 hover:text-white"
              >
                Back to Settings
              </button>
              <button
                type="button"
                onClick={() => onFinish?.()}
                className="rounded-lg bg-white px-4 py-2 text-xs font-bold text-black hover:bg-gray-200"
              >
                Continue to App
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
