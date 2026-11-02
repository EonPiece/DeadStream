import { useState, useEffect } from 'react';
import { Square, X, Minus, Copy } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { loadBooleanPreference } from '../lib/preferences';
import { gameMediaUrl, handleGameImageError } from '../lib/gameMedia';

export const ManageGameWindow = ({ game, backendApiUrl }) => {
  const [section, setSection] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('section');
    return requested === 'updates' ? 'updates' : 'general';
  });
  const updateKey = `deadsteam:auto-update:${game.appId}`;
  const [autoUpdate, setAutoUpdate] = useState(() => loadBooleanPreference(updateKey, true));
  const [overlayEnabled, setOverlayEnabled] = useState(() => loadBooleanPreference(`deadsteam:overlay:${game.appId}`, true));
  const [cloudSavesEnabled, setCloudSavesEnabled] = useState(() => loadBooleanPreference(`deadsteam:cloud-saves:${game.appId}`, true));
  const [isMaximized, setIsMaximized] = useState(false);
  const [launchOptions, setLaunchOptions] = useState(() => {
    try { return window.localStorage.getItem(`deadsteam:launch-options:${game.appId}`) || ''; }
    catch { return ''; }
  });
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let active = true;
    let unlisten;
    appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); }).catch(() => {});
    appWindow.onResized(() => {
      appWindow.isMaximized().then((maximized) => { if (active) setIsMaximized(maximized); }).catch(() => {});
    }).then((dispose) => {
      if (active) unlisten = dispose;
      else dispose();
    }).catch(() => {});
    return () => { active = false; unlisten?.(); };
  }, []);

  const persistBoolean = (key, setter, enabled) => {
    setter(enabled);
    try { window.localStorage.setItem(key, String(enabled)); } catch { /* Keep the setting available for this session. */ }
  };
  const saveLaunchOptions = () => {
    try { window.localStorage.setItem(`deadsteam:launch-options:${game.appId}`, launchOptions); }
    catch { /* Keep the text available for this session. */ }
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
  ];
  const sectionTitle = navItems.find((item) => item.id === section)?.label || 'General';
  const backgroundImage = gameMediaUrl(game, 'hero', backendApiUrl);

  return (
    <main className="manage-game-window relative flex h-screen w-screen items-center justify-center overflow-hidden rounded-[16px] bg-[#161616] text-gray-200">
      <img src={backgroundImage} onError={(event) => handleGameImageError(event, game, 'hero', backendApiUrl)} alt="" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-70 blur-2xl" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[#161616]/40 backdrop-blur-[3px]" />
      <div data-tauri-drag-region aria-hidden="true" className="absolute inset-x-0 top-0 z-20 h-10 cursor-move" />
      <div className="absolute right-0 top-0 z-30 flex h-10 items-center">
        <button type="button" onClick={() => getCurrentWindow().minimize()} aria-label="Minimize" className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white"><Minus size={15} strokeWidth={1.8} /></button>
        <button type="button" onClick={toggleMaximize} aria-label={isMaximized ? 'Restore' : 'Maximize'} className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-white/10 hover:text-white">{isMaximized ? <Copy size={14} strokeWidth={1.8} /> : <Square size={14} strokeWidth={1.8} />}</button>
        <button type="button" onClick={() => getCurrentWindow().close()} aria-label="Close" className="flex h-10 w-11 items-center justify-center text-gray-400 transition-colors hover:bg-red-500 hover:text-white"><X size={15} strokeWidth={1.8} /></button>
      </div>
      <section className="relative z-10 grid h-full w-full min-h-0 grid-cols-1 overflow-hidden rounded-[16px] bg-[#161616] sm:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="min-h-0 overflow-y-auto bg-[#2F3030] px-4 pb-5 pt-8 sm:px-4 sm:pt-9" aria-label="Game properties sidebar">
          <h1 className="mb-7 break-words px-3 text-xl font-bold leading-tight text-white">{game.title}</h1>
          <nav aria-label="Game properties sections" className="flex gap-1 sm:flex-col">
            {navItems.map(({ id, label }) => (
              <button key={id} type="button" aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)} className={`flex min-h-10 flex-1 items-center rounded-md px-4 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:flex-none ${section === id ? 'bg-white/[0.12] text-white' : 'text-gray-400 hover:bg-white/[0.06] hover:text-gray-200'}`}>
                {label}
              </button>
            ))}
          </nav>
        </aside>

        <section className="relative flex min-h-0 flex-col overflow-hidden bg-[#161616]">
          <header className="relative flex h-[82px] flex-shrink-0 items-center px-6 pr-16 sm:px-10 sm:pr-20">
            <h2 className="pointer-events-none relative z-10 text-2xl font-bold text-white">{sectionTitle}</h2>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 sm:px-10">
            {section === 'general' && (
              <div className="max-w-[680px]">
                <div className="space-y-5">
                  <label className="flex cursor-pointer items-center gap-3 text-[15px] text-gray-300">
                    <input type="checkbox" checked={overlayEnabled} onChange={(event) => persistBoolean(`deadsteam:overlay:${game.appId}`, setOverlayEnabled, event.target.checked)} className="h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70" />
                    <span>Enable the DeadSteam Overlay while in-game</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-3 text-[15px] text-gray-300">
                    <input type="checkbox" checked={cloudSavesEnabled} onChange={(event) => persistBoolean(`deadsteam:cloud-saves:${game.appId}`, setCloudSavesEnabled, event.target.checked)} className="h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70" />
                    <span>Keep game saves in the DeadSteam Cloud</span>
                  </label>
                </div>

                <div className="my-7 h-px w-full bg-white/[0.08]" />
                <label className="block">
                  <span className="text-sm font-semibold uppercase tracking-[0.08em] text-gray-400">Launch Options</span>
                  <span className="mt-3 block text-sm leading-relaxed text-gray-500">Advanced users may choose to enter modifications to their launch options.</span>
                  <input type="text" value={launchOptions} onChange={(event) => setLaunchOptions(event.target.value)} onBlur={saveLaunchOptions} placeholder="e.g. -novid -console" aria-label={`${game.title} launch options`} className="mt-4 h-[54px] w-full rounded-lg border border-white/[0.1] bg-black/45 px-3 text-[15px] text-gray-200 outline-none transition-colors placeholder:text-gray-500 focus:border-white/25 focus:ring-1 focus:ring-white/20" />
                </label>
              </div>
            )}

            {section === 'updates' && (
              <div className="max-w-[680px]">
                <p className="text-sm text-gray-400">Choose how this game should receive updates.</p>
                <label className="mt-6 flex cursor-pointer items-start gap-3 text-[15px] text-gray-300">
                  <input type="checkbox" checked={autoUpdate} onChange={(event) => persistBoolean(updateKey, setAutoUpdate, event.target.checked)} className="mt-0.5 h-[21px] w-[21px] flex-shrink-0 cursor-pointer accent-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70" />
                  <span>Keep this game updated<span className="mt-1 block text-sm text-gray-500">Automatically keep the game up to date when update support is available.</span></span>
                </label>
              </div>
            )}

          </div>
        </section>
      </section>
    </main>
  );
};
