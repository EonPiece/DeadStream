import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, Award, Check, Clock, Download, Gamepad2,
  Heart, Info, Play, Settings, Square, User, X,
} from 'lucide-react';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from './fluidHover.jsx';

const Button = React.forwardRef(({
  className = '', variant = 'primary', size = 'default', loading = false,
  active = false, leadingIcon: LeadingIcon, trailingIcon: TrailingIcon,
  disabled, children, ...props
}, ref) => {
  const variants = {
    primary: 'bg-white text-black hover:bg-gray-200 active:scale-95',
    secondary: 'bg-white/10 text-white hover:bg-white/20 active:scale-95',
  };
  const sizes = {
    default: 'h-9 px-4 rounded-md text-[14px] font-medium',
    compact: 'h-7 px-3 rounded-md text-[13px] font-medium',
  };
  return (
    <button ref={ref} disabled={disabled || loading} className={'inline-flex items-center justify-center whitespace-nowrap transition-all focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 ' + (variants[variant] || variants.primary) + ' ' + (sizes[size] || sizes.default) + ' ' + (active ? 'brightness-90 scale-95 ' : '') + className} {...props}>
      {!loading && LeadingIcon && <LeadingIcon size={16} strokeWidth={2.5} className="mr-2" />}
      {children}
      {!loading && TrailingIcon && <TrailingIcon size={16} strokeWidth={2.5} className="ml-2" />}
    </button>
  );
});
Button.displayName = 'Button';

const GameDetailView = ({
  game,
  libraryGameIds,
  favoriteGameIds,
  collections,
  lastPlayedAt,
  runningGameIds,
  onBack,
  onToggleRunning,
  onToggleLibrary,
  onToggleFavorite,
  onToggleCollection,
  onCreateCollection,
  sidebarInset = false,
  useOverlayScrollbar,
  OverlayScrollbar,
  handleGameImageError,
  formatLastPlayed,
}) => {
  const pageScrollRef = useRef(null);
  const gameSettingsRef = useRef(null);
  const actionButtonsRef = useRef(null);
  const settingsActionRef = useRef(null);
  const infoActionRef = useRef(null);
  const favoriteActionRef = useRef(null);
  const actionHover = useFluidHover(actionButtonsRef, { axis: 'x' });
  useRegisterFluidHoverItem(actionHover.registerItem, 0, settingsActionRef);
  useRegisterFluidHoverItem(actionHover.registerItem, 1, infoActionRef);
  useRegisterFluidHoverItem(actionHover.registerItem, 2, favoriteActionRef);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isInfoOpen, setIsInfoOpen] = useState(false);
  const [isGameSettingsOpen, setIsGameSettingsOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [isPropertiesOpen, setIsPropertiesOpen] = useState(false);
  const [propertiesTab, setPropertiesTab] = useState('general');
  const [logoFailed, setLogoFailed] = useState(false);
  const propertiesKey = 'deadsteam:game-properties:' + game.appId;
  const [preferences, setPreferences] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(propertiesKey) || 'null');
      return {
        overlay: saved ? Boolean(saved.overlay) : true,
        cloudSaves: saved ? Boolean(saved.cloudSaves) : true,
        launchNote: saved && typeof saved.launchNote === 'string' ? saved.launchNote : '',
        updates: saved && saved.updates ? saved.updates : 'always',
        downloads: saved && saved.downloads ? saved.downloads : 'follow',
      };
    } catch {
      return { overlay: true, cloudSaves: true, launchNote: '', updates: 'always', downloads: 'follow' };
    }
  });
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const isRunning = runningGameIds.has(game.appId);
  const isInLibrary = libraryGameIds.has(game.appId);
  const isFavorite = favoriteGameIds.has(game.appId);
  const gameCollections = collections.filter((collection) => collection.gameIds.includes(game.appId));
  const capabilities = [
    ...(game.players || []).map((label) => ({ Icon: User, label })),
    ...(game.features || []).map((label) => ({ Icon: Award, label })),
    ...(game.hardware || []).map((label) => ({ Icon: Gamepad2, label })),
  ];
  const metadata = [
    { label: 'Developer', value: game.developer || 'Not listed' },
    { label: 'Publisher', value: game.publisher || 'Not listed' },
    { label: 'Franchise', value: game.franchise || 'Not listed' },
    { label: 'Release Date', value: game.releaseDate || 'Not listed' },
  ];
  const dlcItems = Array.isArray(game.dlc) && game.dlc.length ? game.dlc : [
    { id: 'dlc-placeholder-1', name: 'No add-on details available', image: game.localRecent || game.image, status: 'Not listed' },
    { id: 'dlc-placeholder-2', name: 'Additional content', image: game.localRecent || game.image, status: 'No data' },
  ];
  const gameLogo = game.logo || 'https://steamcdn-a.akamaihd.net/steam/apps/' + game.appId + '/logo.png';

  useEffect(() => {
    try { window.localStorage.setItem(propertiesKey, JSON.stringify(preferences)); }
    catch { /* Local properties remain available for this session. */ }
  }, [propertiesKey, preferences]);

  useEffect(() => {
    if (!isGameSettingsOpen && !isPropertiesOpen) return undefined;
    const onPointerDown = (event) => {
      if (isGameSettingsOpen && gameSettingsRef.current && !gameSettingsRef.current.contains(event.target)) {
        setIsGameSettingsOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (isPropertiesOpen) setIsPropertiesOpen(false);
      if (isGameSettingsOpen) setIsGameSettingsOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isGameSettingsOpen, isPropertiesOpen]);

  const setPreference = (key, value) => setPreferences((current) => ({ ...current, [key]: value }));
  const openProperties = () => {
    setIsGameSettingsOpen(false);
    setPropertiesTab('general');
    setIsPropertiesOpen(true);
  };
  const removeFromLibrary = () => {
    if (isRunning) onToggleRunning(game.appId);
    if (isInLibrary) onToggleLibrary(game.appId);
    setConfirmRemove(false);
    setIsPropertiesOpen(false);
    setIsGameSettingsOpen(false);
  };
  const handleMainAction = () => {
    if (isRunning) {
      onToggleRunning(game.appId);
      return;
    }
    if (!isInstalled) {
      setIsInstalled(true);
      return;
    }
    onToggleRunning(game.appId);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#121212]">
      <div ref={pageScrollRef} className="h-full overflow-y-auto pb-10">
        <div className="relative h-[450px] w-full flex-shrink-0 overflow-hidden">
        <section className="relative isolate h-full overflow-hidden bg-[#202020]" aria-label={game.title + ' artwork'}>
          <img
            src={game.localBackground || game.image}
            onError={(event) => handleGameImageError(event, game)}
            alt=""
            aria-hidden="true"
            fetchPriority="high"
            decoding="async"
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
          <div aria-hidden="true" className="absolute inset-0 bg-black/20 backdrop-blur-[2px]" />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-3/4 backdrop-blur-2xl"
            style={{
              WebkitMaskImage: 'linear-gradient(to top, rgba(0,0,0,0.95) 0%, transparent 100%)',
              maskImage: 'linear-gradient(to top, rgba(0,0,0,0.95) 0%, transparent 100%)',
            }}
          />
          <button
            type="button"
            onClick={onBack}
            style={sidebarInset ? { left: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined}
            className="absolute left-5 top-14 z-20 inline-flex h-9 items-center gap-2 border border-white/10 bg-[#1b1d1e]/55 px-3 text-sm font-medium text-gray-100 backdrop-blur-md transition-colors hover:bg-[#1b1d1e]/75 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:top-16"
          >
            <ArrowLeft size={16} /><span>Back to library</span>
          </button>
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center pb-12">
            {!logoFailed ? (
              <img src={gameLogo} alt={game.title} onError={() => setLogoFailed(true)} className="w-[450px] max-w-[80%] object-contain drop-shadow-2xl" />
            ) : (
              <span className="max-w-[80%] text-center text-4xl font-bold uppercase tracking-[0.1em] text-white drop-shadow-2xl sm:text-6xl">{game.title}</span>
            )}
          </div>
        </section>

        <section style={sidebarInset ? { left: 'var(--sidebar-width)', width: 'calc(100% - var(--sidebar-width))' } : undefined} className="absolute bottom-0 w-full border-t border-white/10 bg-white/5 px-4 py-3 backdrop-blur-3xl sm:px-7" aria-label={game.title + ' actions'}>
          <div className="flex flex-wrap items-center gap-4 sm:flex-nowrap">
            <button
              type="button"
              onClick={handleMainAction}
              aria-label={isRunning ? 'Stop ' + game.title : isInstalled ? 'Launch ' + game.title : 'Install ' + game.title}
              className={'flex h-[58px] flex-shrink-0 items-center justify-center gap-2 rounded-sm px-10 py-2.5 tracking-wide shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (isRunning ? 'bg-[#9c303d] text-white hover:bg-[#ad3945]' : isInstalled ? 'bg-[#77B12C] text-white hover:bg-[#88C733] font-bold' : 'bg-white text-black font-medium hover:bg-gray-200')}
            >
              {isRunning ? <Square size={16} fill="currentColor" strokeWidth={0} /> : isInstalled ? <Play size={18} fill="currentColor" /> : <Download size={18} strokeWidth={2} />}
              <span className="text-[15px] shadow-sm">{isRunning ? 'STOP' : isInstalled ? 'PLAY' : 'INSTALL'}</span>
            </button>

            <div className="ml-0 flex flex-wrap items-center gap-x-7 gap-y-2 sm:ml-3 sm:gap-x-10">
              <div className="flex flex-col"><span className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Space required</span><span className="mt-0.5 text-[13px] text-gray-200">{game.installSize || 'Not tracked'}</span></div>
              <div className="flex flex-col"><span className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Last played</span><span className="mt-0.5 text-[13px] text-gray-200">{formatLastPlayed(lastPlayedAt && lastPlayedAt[game.appId])}</span></div>
              <div className="flex flex-col"><span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-400"><Clock size={12} />Play time</span><span className="mt-0.5 text-[13px] text-gray-200">{game.playtime || 'Not recorded'}</span></div>
            </div>

            <div ref={actionButtonsRef} {...actionHover.handlers} className="relative ml-auto flex flex-shrink-0 items-center gap-2">
              <FluidHoverHighlight hover={actionHover} className="rounded bg-white/10" />
              <div className="relative z-10" ref={gameSettingsRef}>
                <button
                  ref={settingsActionRef}
                  type="button"
                  onClick={() => setIsGameSettingsOpen((open) => !open)}
                  onFocus={() => actionHover.setHovered(0)}
                  aria-label="Game settings" aria-haspopup="menu" aria-expanded={isGameSettingsOpen}
                  className={'relative z-10 flex h-8 w-8 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (isGameSettingsOpen ? 'bg-white/20 text-white' : 'bg-transparent text-gray-300 hover:text-white')}
                ><Settings size={18} /></button>

                {isGameSettingsOpen && (
                  <div role="menu" className="absolute bottom-full right-0 z-50 mb-2 w-56 rounded-md border border-white/10 bg-[#2F3030] py-1 shadow-2xl">
                    <div className="mb-1 border-b border-white/5 px-3 py-2 text-[12px] font-medium uppercase tracking-normal text-gray-400">Manage Options</div>
                    <button type="button" role="menuitem" onClick={openProperties} className="group flex w-full items-center justify-between px-4 py-2 text-left text-[13px] text-gray-200 transition-colors hover:bg-white/10 hover:text-white"><span>Manage &amp; Properties</span><Settings size={14} className="text-gray-500 transition-colors group-hover:text-white" /></button>
                    <button type="button" role="menuitem" onClick={() => setIsGameSettingsOpen(false)} className="w-full px-4 py-2 text-left text-[13px] text-gray-200 transition-colors hover:bg-white/10 hover:text-white">Browse Local Files</button>
                    <button type="button" role="menuitem" onClick={() => setIsGameSettingsOpen(false)} className="w-full px-4 py-2 text-left text-[13px] text-gray-200 transition-colors hover:bg-white/10 hover:text-white">Create Desktop Shortcut</button>
                    <div className="my-1 h-px w-full bg-white/5" />
                    <button type="button" role="menuitem" onClick={() => { setIsGameSettingsOpen(false); setConfirmRemove(true); }} className="w-full px-4 py-2 text-left text-[13px] text-red-400 transition-colors hover:bg-red-500/10 hover:text-red-300">Uninstall Game</button>
                    <div className="my-1 h-px w-full bg-white/5" />
                    <button type="button" role="menuitem" onClick={openProperties} className="w-full px-4 py-2 text-left text-[13px] text-gray-200 transition-colors hover:bg-white/10 hover:text-white">Properties...</button>
                  </div>
                )}
              </div>
              <button
                ref={infoActionRef}
                type="button"
                onClick={() => setIsInfoOpen((open) => !open)}
                onFocus={() => actionHover.setHovered(1)}
                aria-label={isInfoOpen ? 'Hide game details' : 'Show game details'} aria-expanded={isInfoOpen}
                className={'relative z-10 flex h-8 w-8 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (isInfoOpen ? 'bg-white/20 text-white' : 'bg-transparent text-gray-300 hover:text-white')}
              ><Info size={19} /></button>
              <button
                ref={favoriteActionRef}
                type="button"
                onClick={() => onToggleFavorite(game.appId)}
                onFocus={() => actionHover.setHovered(2)}
                aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'} aria-pressed={isFavorite}
                className={'relative z-10 flex h-8 w-8 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (isFavorite ? 'bg-white/20 text-white' : 'bg-transparent text-gray-300 hover:text-white')}
              ><Heart size={18} fill={isFavorite ? 'currentColor' : 'none'} /></button>

            </div>

          </div>
        </section>
        </div>

        <div className={'grid transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(0.25,1,0.5,1)] ' + (isInfoOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
          <div className="overflow-hidden">
            <section id="game-detail-info" aria-label={game.title + ' information'} className="relative z-10 w-full border-b border-white/5 bg-[#181a1c]/95 shadow-inner backdrop-blur-3xl">
              <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', width: 'calc(100% - var(--sidebar-width))' } : undefined} className="mx-auto flex max-w-[1600px] flex-col items-start gap-6 px-6 py-6 sm:px-8 lg:flex-row lg:gap-10">
                <img src={game.localPoster || game.poster || game.image} onError={(event) => handleGameImageError(event, game)} alt={game.title + ' poster'} loading="lazy" decoding="async" className="h-[172px] w-[115px] flex-shrink-0 border border-white/10 object-cover shadow-2xl" />
                <p className="w-full max-w-[420px] text-[14.5px] leading-relaxed text-[#8b929a] lg:w-[35%] lg:pt-0.5">{game.description || game.title + ' is part of your DeadSteam library.'}</p>
                <dl className="flex min-w-[280px] flex-col gap-3 text-[13.5px] leading-tight">
                  {metadata.map((item) => <div key={item.label} className="grid grid-cols-[90px_minmax(0,1fr)] gap-2"><dt className="text-[#6b7280]">{item.label}:</dt><dd className="min-w-0 font-medium text-[#d1d5db]">{item.value}</dd></div>)}
                </dl>
                <ul aria-label="Game features and support" className="ml-auto flex min-w-[240px] flex-col gap-2.5">
                  {capabilities.length > 0 ? capabilities.map(({ Icon, label }, index) => <li key={label + index} className="flex items-center gap-4 text-[13.5px] text-[#8b929a]"><Icon size={16} className="flex-shrink-0 text-[#6b7280]" /><span>{label}</span></li>) : <li className="text-[13px] text-gray-500">Game features aren’t listed.</li>}
                </ul>
              </div>
            </section>
          </div>
        </div>

        <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', width: 'calc(100% - var(--sidebar-width))' } : undefined} className="mx-auto grid w-full max-w-[1600px] grid-cols-1 gap-10 px-7 pb-20 pt-8 lg:grid-cols-12">
          <section aria-labelledby="game-dlc-heading" className="flex flex-col lg:col-span-8">
            <div className="mb-4 flex items-end gap-3">
              <h2 id="game-dlc-heading" className="text-[15px] font-medium leading-none text-white">DLC</h2>
              <span className="mb-px text-xs leading-none text-gray-500">{dlcItems.length} {dlcItems.length === 1 ? 'Item' : 'Items'}</span>
            </div>
            <div className="flex flex-col overflow-hidden border border-white/5 bg-black/20 shadow-sm backdrop-blur-sm">
              {dlcItems.length > 0 ? dlcItems.map((item, index) => (
                <article key={item.id || item.name} className={'group flex cursor-default items-center gap-4 p-3 transition-colors hover:bg-white/5 ' + (index < dlcItems.length - 1 ? 'border-b border-white/5' : '')}>
                  <div className="relative h-[40px] w-[72px] flex-shrink-0 overflow-hidden border border-white/10 bg-black">{item.image && <img src={item.image} alt="" loading="lazy" className="h-full w-full object-cover opacity-75 transition-opacity group-hover:opacity-100" />}</div>
                  <div className="flex min-w-0 flex-1 items-center justify-between gap-4"><span className="truncate text-sm font-medium text-gray-300 transition-colors group-hover:text-white">{item.name}</span><div className="flex items-center gap-8"><span className="hidden text-xs text-gray-500 sm:block">{item.releaseDate || ''}</span><span className="w-24 text-right text-xs text-gray-400">{item.status || 'Available'}</span></div></div>
                </article>
              )) : (
                <div className="flex min-h-[120px] items-center px-4 text-sm text-gray-500">No downloadable content is listed for this game.</div>
              )}
            </div>
          </section>
          <div aria-hidden="true" className="hidden lg:col-span-4 lg:block" />
        </div>
      </div>

      {isPropertiesOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm sm:p-8" onMouseDown={(event) => { if (event.target === event.currentTarget) setIsPropertiesOpen(false); }}>
          <div className="absolute inset-0" onClick={() => setIsPropertiesOpen(false)} />
          <section role="dialog" aria-modal="true" aria-labelledby="game-properties-title" className="relative z-10 flex h-[65vh] min-h-[500px] w-full max-w-[800px] overflow-hidden rounded-xl border border-white/10 bg-[#161616] shadow-2xl">
            <button type="button" onClick={() => setIsPropertiesOpen(false)} aria-label="Close game properties" className="absolute right-4 top-4 z-20 flex items-center justify-center text-gray-400 transition-colors hover:text-white"><X size={18} /></button>
            <aside className="relative z-10 flex w-56 flex-shrink-0 flex-col border-r border-white/5 bg-[#2F3030] pb-4 pt-8">
              <h2 id="game-properties-title" className="mb-6 truncate px-6 text-[17px] font-bold leading-tight text-white">{game.title}</h2>
              <nav aria-label="Game properties" className="flex flex-1 flex-col gap-1 overflow-y-auto px-3">
                {[['general', 'General'], ['updates', 'Updates'], ['installed_files', 'Installed Files']].map(([id, label]) => <button key={id} type="button" onClick={() => setPropertiesTab(id)} className={'flex items-center rounded-md px-4 py-2 text-left text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (propertiesTab === id ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/5 hover:text-white')}>{label}</button>)}
              </nav>
            </aside>
            <div className="relative flex-1 overflow-y-auto bg-[#161616] p-5 sm:p-8">
              {propertiesTab === 'general' && (
                <div className="flex animate-in flex-col fade-in duration-300">
                  <h3 className="mb-6 text-xl font-bold text-white">General</h3>
                  <div className="space-y-6">
                    <div className="flex flex-col gap-4">
                      <label className="group flex cursor-pointer items-center gap-3 text-gray-300">
                        <span className={'flex h-5 w-5 items-center justify-center rounded border transition-colors ' + (preferences.overlay ? 'border-white bg-white' : 'border-white/25 bg-transparent')}>
                          {preferences.overlay && <Check size={14} strokeWidth={3} className="text-black" />}
                        </span>
                        <input type="checkbox" checked={preferences.overlay} onChange={(event) => setPreference('overlay', event.target.checked)} className="sr-only" />
                        <span className="text-[14px]">Enable the DeadSteam Overlay while in-game</span>
                      </label>
                      <label className="group flex cursor-pointer items-center gap-3 text-gray-300">
                        <span className={'flex h-5 w-5 items-center justify-center rounded border transition-colors ' + (preferences.cloudSaves ? 'border-white bg-white' : 'border-white/25 bg-transparent')}>
                          {preferences.cloudSaves && <Check size={14} strokeWidth={3} className="text-black" />}
                        </span>
                        <input type="checkbox" checked={preferences.cloudSaves} onChange={(event) => setPreference('cloudSaves', event.target.checked)} className="sr-only" />
                        <span className="text-[14px]">Keep games saves in the DeadSteam Cloud</span>
                      </label>
                    </div>
                    <div className="border-t border-white/5 pt-5">
                      <h4 className="mb-2 text-[11px] font-bold uppercase tracking-widest text-gray-400">Launch Options</h4>
                      <p className="mb-3 text-[13px] text-gray-500">Advanced users may choose to enter modifications to their launch options.</p>
                      <input type="text" value={preferences.launchNote} onChange={(event) => setPreference('launchNote', event.target.value)} className="w-full rounded-md border border-white/10 bg-black/40 p-2.5 text-[14px] text-gray-200 transition-colors focus:border-white/30 focus:outline-none" placeholder="e.g. -novid -console" />
                    </div>
                  </div>
                </div>
              )}
              {propertiesTab === 'updates' && (
                <div className="flex animate-in flex-col fade-in duration-300">
                  <h3 className="mb-6 text-xl font-bold text-white">Updates</h3>
                  <div className="space-y-8">
                    <div>
                      <h4 className="mb-3 text-[11px] font-bold uppercase tracking-widest text-gray-400">Automatic Updates</h4>
                      <select value={preferences.updates} onChange={(event) => setPreference('updates', event.target.value)} className="w-full cursor-pointer rounded-md border border-white/10 bg-black/40 p-3 text-[14px] text-gray-200 transition-colors focus:border-white/30 focus:outline-none">
                        <option value="always">Always keep this game updated</option>
                        <option value="launch">Only update this game when I launch it</option>
                        <option value="priority">High Priority - Always auto-update this game before others</option>
                      </select>
                    </div>
                    <div>
                      <h4 className="mb-3 text-[11px] font-bold uppercase tracking-widest text-gray-400">Background Downloads</h4>
                      <select value={preferences.downloads} onChange={(event) => setPreference('downloads', event.target.value)} className="w-full cursor-pointer rounded-md border border-white/10 bg-black/40 p-3 text-[14px] text-gray-200 transition-colors focus:border-white/30 focus:outline-none">
                        <option value="follow">Follow my global setting (Allow)</option>
                        <option value="allow">Always allow background downloads</option>
                        <option value="never">Never allow background downloads</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}
              {propertiesTab === 'installed_files' && (
                <div className="flex animate-in flex-col fade-in duration-300">
                  <h3 className="mb-6 text-xl font-bold text-white">Installed Files</h3>
                  <div className="space-y-6">
                    <div className="flex items-center justify-between rounded-md border border-white/5 bg-[#2F3030] p-4 text-[14px]"><span className="text-gray-400">Size of installation:</span><span className="font-bold text-gray-200">{game.installSize || 'Not recorded'}</span></div>
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between p-2 text-[14px]"><span className="text-gray-300">Backup game files</span><Button variant="secondary" size="compact">Backup</Button></div>
                      <div className="flex items-center justify-between p-2 text-[14px]"><span className="text-gray-300">Browse local files</span><Button variant="secondary" size="compact">Browse...</Button></div>
                    </div>
                    <div className="flex justify-end gap-3 border-t border-white/5 pt-6">
                      <Button type="button" onClick={() => { setIsPropertiesOpen(false); setConfirmRemove(true); }} variant="secondary" size="default" className="text-red-400 hover:bg-red-500/10 hover:text-red-300">Uninstall Game</Button>
                      <Button variant="secondary" size="default">Verify integrity of game files...</Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {confirmRemove && <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 p-5" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmRemove(false); }}><section role="dialog" aria-modal="true" aria-labelledby="uninstall-title" className="w-full max-w-md border border-white/10 bg-[#202123] p-5 shadow-2xl"><h2 id="uninstall-title" className="text-base font-semibold text-white">Remove {game.title} from your library?</h2><p className="mt-2 text-sm leading-relaxed text-gray-400">This removes the game from your DeadSteam collection only. It doesn’t uninstall files from your computer.</p><div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setConfirmRemove(false)} className="h-9 px-3 text-sm text-gray-300 hover:bg-white/[0.06] hover:text-white">Cancel</button><button type="button" onClick={removeFromLibrary} className="h-9 bg-[#743d3d] px-3 text-xs font-medium text-white hover:bg-[#8b4545]">Remove game</button></div></section></div>}

      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};

export default GameDetailView;
