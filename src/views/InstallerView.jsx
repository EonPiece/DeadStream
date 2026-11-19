import { useState, useEffect, useRef } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';

export const InstallerView = ({ onFinish }) => {
  const [view, setView] = useState('setup'); // 'setup' | 'installing' | 'complete'
  const [targetPath, setTargetPath] = useState('C:\\Program Files\\DeadSteam');
  const [sourceDir, setSourceDir] = useState('');
  const [steamPath, setSteamPath] = useState('');
  const [isSteamValid, setIsSteamValid] = useState(false);

  // Options & Toggles
  const [createDesktopShortcut, setCreateDesktopShortcut] = useState(true);
  const [createStartMenuShortcut, setCreateStartMenuShortcut] = useState(true);
  const [showInstalledGames, setShowInstalledGames] = useState(true);
  const [installBetterSteamTools, setInstallBetterSteamTools] = useState(true);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);

  // Progress state
  const [progress, setProgress] = useState(0);
  const [statusLabel, setStatusLabel] = useState('Preparing installation...');
  const [fileLabel, setFileLabel] = useState('deadsteam-runtime.bin');

  // Toast message
  const [toastMessage, setToastMessage] = useState('');
  const toastTimeoutRef = useRef(null);

  const showToast = (msg) => {
    setToastMessage(msg);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage('');
    }, 2200);
  };

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const paths = await invoke('get_installer_default_paths');
        if (mounted && paths) {
          if (paths.defaultInstallDir) {
            setTargetPath(paths.defaultInstallDir);
          }
          if (paths.sourceDir) {
            setSourceDir(paths.sourceDir);
          }
          if (paths.detectedSteamDir) {
            setSteamPath(paths.detectedSteamDir);
            setIsSteamValid(true);
          }
        }
      } catch (err) {
        console.warn('Error reading installer default paths:', err);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const handleBrowseTarget = async () => {
    try {
      const picked = await invoke('pick_install_directory', { defaultPath: targetPath });
      if (picked) {
        setTargetPath(picked);
      }
    } catch (err) {
      console.warn('Folder selection notice:', err);
    }
  };

  const handleBrowseSteam = async () => {
    try {
      const picked = await invoke('pick_steam_folder');
      if (picked) {
        setSteamPath(picked);
        const valid = await invoke('validate_steam_folder', { path: picked }).catch(() => null);
        setIsSteamValid(Boolean(valid));
        if (valid) {
          showToast('Steam directory verified');
        } else {
          showToast('Warning: missing steamapps folder');
        }
      }
    } catch (err) {
      console.warn('Steam folder browse notice:', err);
    }
  };

  const handleStartInstall = async () => {
    setView('installing');
    setProgress(5);
    setStatusLabel('Preparing destination...');
    setFileLabel('directories.manifest');

    const stages = [
      { p: 20, status: 'Copying application binaries...', file: 'deadsteam.exe' },
      { p: 45, status: 'Unpacking core resources...', file: 'resources/aria2c.exe' },
      { p: 70, status: 'Configuring Steam library hooks...', file: 'better-steam-tools.dll' },
      { p: 90, status: 'Creating system shortcuts...', file: 'DeadSteam.lnk' },
      { p: 100, status: 'Finishing up...', file: 'registry-keys' },
    ];

    let currentProgress = 5;
    const progressInterval = setInterval(() => {
      currentProgress += Math.floor(Math.random() * 8) + 4;
      if (currentProgress > 90) {
        currentProgress = 90;
        clearInterval(progressInterval);
      }
      setProgress(currentProgress);
      const stage = stages.find((s) => currentProgress <= s.p) || stages[stages.length - 1];
      setStatusLabel(stage.status);
      setFileLabel(stage.file);
    }, 100);

    try {
      await invoke('perform_installation', {
        payload: {
          targetDir: targetPath,
          sourceDir: sourceDir || null,
          steamPath: steamPath || null,
          showInstalledGames,
          installBetterSteamTools,
          createDesktopShortcut,
          createStartMenuShortcut,
        },
      });

      clearInterval(progressInterval);
      setProgress(100);
      setStatusLabel('Installation complete!');
      setFileLabel('done');

      setTimeout(() => {
        setView('complete');
      }, 350);
    } catch (err) {
      clearInterval(progressInterval);
      console.error('Installation failed:', err);
      showToast('Install error: ' + String(err));
      setView('setup');
    }
  };

  const handleLaunch = async () => {
    showToast('Launching DeadSteam...');
    try {
      await invoke('launch_installed_app', { targetDir: targetPath });
    } catch {
      onFinish?.();
    }
  };

  const handleDone = () => {
    try {
      getCurrentWindow().close();
    } catch {
      onFinish?.();
    }
  };

  return (
    <div className="relative flex h-screen w-screen items-center justify-center bg-transparent p-2 select-none font-sans">
      {/* Compact, Balanced Installer Window in #2F3030 */}
      <div className="w-full max-w-[440px] bg-[#2F3030] border border-[#3f4040] rounded-xl shadow-2xl overflow-hidden flex flex-col justify-between">
        {/* Minimal Seamless Top Window Bar */}
        <div data-tauri-drag-region className="h-8 px-3 flex items-center justify-end shrink-0 cursor-move">
          {/* Minimal Windows-style Controls */}
          <div className="flex items-center gap-1.5 text-[#8a8a8a]">
            <button
              type="button"
              onClick={() => getCurrentWindow().minimize()}
              className="hover:text-white transition-colors p-1 rounded"
              title="Minimize"
            >
              <svg className="w-3 h-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3">
                <line x1="2" y1="6" x2="10" y2="6" />
              </svg>
            </button>
            <button
              type="button"
              onClick={handleDone}
              className="hover:text-white transition-colors p-1 rounded"
              title="Close"
            >
              <svg className="w-3 h-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3">
                <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
              </svg>
            </button>
          </div>
        </div>

        {/* Main Installer Content Area */}
        <div className="px-7 pb-6 pt-0 flex-1 flex flex-col justify-between">
          {/* VIEW 1: READY TO INSTALL */}
          {view === 'setup' && (
            <div className="flex-1 flex flex-col items-center justify-between gap-4">
              {/* Centered Crisp DeadSteam Emblem & Title */}
              <div className="flex flex-col items-center justify-center text-center">
                <svg className="w-14 h-14 text-white mb-2.5" viewBox="0 0 64 64" fill="none">
                  {/* Clean Geometric D-Piston Emblem */}
                  <path
                    d="M17 12H35C45.5 12 52 19.5 52 32C52 44.5 45.5 52 35 52H17L23 45.5H34.5C41.2 45.5 45.5 40.5 45.5 32C45.5 23.5 41.2 18.5 34.5 18.5H23L17 12Z"
                    fill="currentColor"
                  />
                  <path d="M17 12L24.5 18.5V45.5L17 52L20.5 38V26L17 12Z" fill="currentColor" />
                  <line x1="18" y1="30" x2="30" y2="38" stroke="currentColor" stroke-width="3.8" stroke-linecap="round" />
                  <line x1="30" y1="38" x2="41.5" y2="26.5" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" />
                  <circle cx="30" cy="38" r="5" fill="#2F3030" stroke="currentColor" stroke-width="2.8" />
                  <circle cx="41.5" cy="26.5" r="6" fill="#2F3030" stroke="currentColor" stroke-width="2.8" />
                  <circle cx="41.5" cy="26.5" r="2" fill="currentColor" />
                </svg>
                <h1 className="text-[24px] font-bold text-white tracking-tight leading-none">DeadSteam</h1>
              </div>

              {/* Aligned Full-Width Controls */}
              <div className="w-full space-y-2.5">
                {/* Minimal Directory Input */}
                <div>
                  <div className="flex items-center bg-[#262727] rounded-lg p-1 border border-[#3e3f3f] focus-within:border-[#585959] transition-colors">
                    <input
                      type="text"
                      value={targetPath}
                      onChange={(e) => setTargetPath(e.target.value)}
                      className="bg-transparent text-xs text-[#f0f0f0] px-2.5 py-1.5 w-full focus:outline-none font-mono"
                      spellCheck="false"
                    />
                    <button
                      type="button"
                      onClick={handleBrowseTarget}
                      className="px-3 py-1.5 rounded-md bg-[#3c3d3d] hover:bg-[#484949] text-[11px] font-medium text-white transition-colors shrink-0"
                    >
                      Change
                    </button>
                  </div>
                </div>

                {/* Steam Directory Row (Auto-detected & minimal) */}
                <div className="flex items-center bg-[#262727] rounded-lg p-1 border border-[#3e3f3f] focus-within:border-[#585959] transition-colors">
                  <input
                    type="text"
                    value={steamPath}
                    onChange={(e) => setSteamPath(e.target.value)}
                    placeholder="Steam installation directory"
                    className="bg-transparent text-xs text-[#f0f0f0] px-2.5 py-1.5 w-full focus:outline-none font-mono"
                    spellCheck="false"
                  />
                  <div className="flex items-center gap-1.5 pr-1 shrink-0">
                    {isSteamValid && (
                      <span className="text-[10px] text-emerald-400 font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20">
                        ✓ Steam
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleBrowseSteam}
                      className="px-2.5 py-1.5 rounded-md bg-[#3c3d3d] hover:bg-[#484949] text-[11px] font-medium text-white transition-colors shrink-0"
                    >
                      Browse
                    </button>
                  </div>
                </div>

                {/* Options & Toggles */}
                <div className="pt-0.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={createDesktopShortcut}
                        onChange={(e) => setCreateDesktopShortcut(e.target.checked)}
                        className="w-3.5 h-3.5 rounded bg-[#262727] border-[#454646] accent-[#e5e5e5] cursor-pointer"
                      />
                      <span className="text-xs text-[#a0a0a0]">Desktop shortcut</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => setShowAdvancedOptions(!showAdvancedOptions)}
                      className="text-[11px] text-[#8a8a8a] hover:text-white transition-colors underline underline-offset-2"
                    >
                      {showAdvancedOptions ? 'Less options' : 'More options'}
                    </button>
                  </div>

                  {/* Expandable Options Drawer */}
                  {showAdvancedOptions && (
                    <div className="pt-1.5 pb-1 space-y-1.5 text-xs text-[#a0a0a0] border-t border-[#3e3f3f]/50 animate-in fade-in duration-150">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={createStartMenuShortcut}
                          onChange={(e) => setCreateStartMenuShortcut(e.target.checked)}
                          className="w-3.5 h-3.5 rounded bg-[#262727] border-[#454646] accent-[#e5e5e5] cursor-pointer"
                        />
                        <span>Start Menu shortcut</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={showInstalledGames}
                          onChange={(e) => setShowInstalledGames(e.target.checked)}
                          className="w-3.5 h-3.5 rounded bg-[#262727] border-[#454646] accent-[#e5e5e5] cursor-pointer"
                        />
                        <span>Show installed Steam games in library</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={installBetterSteamTools}
                          onChange={(e) => setInstallBetterSteamTools(e.target.checked)}
                          className="w-3.5 h-3.5 rounded bg-[#262727] border-[#454646] accent-[#e5e5e5] cursor-pointer"
                        />
                        <span>Deploy BetterSteamTools integration</span>
                      </label>
                    </div>
                  )}
                </div>

                {/* Full-width Grey Install Button */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleStartInstall}
                    className="w-full py-2.5 rounded-md bg-[#6b6c6c] hover:bg-[#787979] text-white text-xs font-semibold tracking-wide uppercase transition-colors shadow-sm active:scale-[0.99]"
                  >
                    Install
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* VIEW 2: INSTALLING / PROGRESS */}
          {view === 'installing' && (
            <div className="flex-1 flex flex-col justify-between py-6 space-y-6 animate-in fade-in duration-150">
              <div className="flex flex-col items-center justify-center text-center">
                <svg className="w-12 h-12 text-white mb-3 animate-pulse" viewBox="0 0 64 64" fill="none">
                  <path
                    d="M17 12H35C45.5 12 52 19.5 52 32C52 44.5 45.5 52 35 52H17L23 45.5H34.5C41.2 45.5 45.5 40.5 45.5 32C45.5 23.5 41.2 18.5 34.5 18.5H23L17 12Z"
                    fill="currentColor"
                  />
                  <line x1="18" y1="30" x2="30" y2="38" stroke="currentColor" stroke-width="3.8" stroke-linecap="round" />
                  <line x1="30" y1="38" x2="41.5" y2="26.5" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" />
                  <circle cx="30" cy="38" r="5" fill="#2F3030" stroke="currentColor" stroke-width="2.8" />
                  <circle cx="41.5" cy="26.5" r="6" fill="#2F3030" stroke="currentColor" stroke-width="2.8" />
                </svg>
                <p className="text-xs text-[#f0f0f0] font-medium">{statusLabel}</p>
                <p className="text-[11px] text-[#8a8a8a] font-mono mt-0.5">{fileLabel}</p>
              </div>

              <div className="w-full space-y-2">
                <div className="w-full bg-[#262727] h-2 rounded-full overflow-hidden border border-[#3e3f3f]">
                  <div
                    className="bg-[#b5b6b6] h-full transition-all duration-150"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <div className="flex justify-between text-[11px] text-[#8a8a8a] font-mono">
                  <span>Installing DeadSteam...</span>
                  <span>{progress}%</span>
                </div>
              </div>
            </div>
          )}

          {/* VIEW 3: COMPLETE */}
          {view === 'complete' && (
            <div className="flex-1 flex flex-col justify-between py-6 space-y-5 animate-in fade-in duration-150">
              <div className="flex flex-col items-center justify-center text-center">
                <div className="w-12 h-12 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mb-3">
                  <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </div>
                <h2 className="text-[20px] font-bold text-white tracking-tight leading-none mb-1.5">
                  DeadSteam Installed
                </h2>
                <p className="text-xs text-[#8a8a8a] font-mono break-all px-2">Ready in {targetPath}</p>
              </div>

              <div className="w-full flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={handleDone}
                  className="px-4 py-2 rounded-md bg-[#262727] hover:bg-[#363737] border border-[#3e3f3f] text-[#b5b6b6] hover:text-white text-xs font-medium transition-colors"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={handleLaunch}
                  className="px-6 py-2 rounded-md bg-[#6b6c6c] hover:bg-[#787979] text-white text-xs font-semibold tracking-wide uppercase transition-colors"
                >
                  Launch
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Subtle Status Toast */}
      {toastMessage && (
        <div className="fixed bottom-5 bg-[#2F3030] border border-[#454646] text-[#f0f0f0] text-xs px-3.5 py-2 rounded-lg shadow-lg pointer-events-none transition-opacity duration-200 animate-in fade-in slide-in-from-bottom-2">
          {toastMessage}
        </div>
      )}
    </div>
  );
};
