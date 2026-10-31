import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, BadgeCheck, Check, ChevronDown, ChevronRight, Clock3,
  Gamepad2, Heart, Info, Play, Plus, Settings, Square, Trash2, Users, X,
} from 'lucide-react';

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
  const menuRef = useRef(null);
  const settingsButtonRef = useRef(null);
  const [showDetails, setShowDetails] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [openSubmenu, setOpenSubmenu] = useState(null);
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [propertiesTab, setPropertiesTab] = useState('general');
  const [dlcOpen, setDlcOpen] = useState(true);
  const propertiesKey = 'deadsteam:game-properties:' + game.appId;
  const [preferences, setPreferences] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(propertiesKey) || 'null');
      return {
        overlay: Boolean(saved && saved.overlay),
        cloudSaves: Boolean(saved && saved.cloudSaves),
        launchNote: saved && typeof saved.launchNote === 'string' ? saved.launchNote : '',
        updates: saved && saved.updates ? saved.updates : 'always',
        downloads: saved && saved.downloads ? saved.downloads : 'follow',
      };
    } catch {
      return { overlay: false, cloudSaves: false, launchNote: '', updates: 'always', downloads: 'follow' };
    }
  });
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);
  const isRunning = runningGameIds.has(game.appId);
  const isInLibrary = libraryGameIds.has(game.appId);
  const isFavorite = favoriteGameIds.has(game.appId);
  const gameCollections = collections.filter((collection) => collection.gameIds.includes(game.appId));
  const capabilities = [
    ...(game.players || []).map((label) => ({ Icon: Users, label })),
    ...(game.features || []).map((label) => ({ Icon: BadgeCheck, label })),
    ...(game.hardware || []).map((label) => ({ Icon: Gamepad2, label })),
  ];
  const metadata = [
    { label: 'Developer', value: game.developer },
    { label: 'Publisher', value: game.publisher },
    { label: 'Franchise', value: game.franchise },
    { label: 'Release date', value: game.releaseDate },
  ].filter((item) => item.value);
  const dlcItems = Array.isArray(game.dlc) ? game.dlc : [];

  useEffect(() => {
    try { window.localStorage.setItem(propertiesKey, JSON.stringify(preferences)); }
    catch { /* Local properties remain available for this session. */ }
  }, [propertiesKey, preferences]);

  useEffect(() => {
    if (!menuOpen && !propertiesOpen) return undefined;
    const onPointerDown = (event) => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(event.target)) {
        setMenuOpen(false);
        setOpenSubmenu(null);
      }
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (propertiesOpen) setPropertiesOpen(false);
      if (menuOpen) {
        setMenuOpen(false);
        setOpenSubmenu(null);
        settingsButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, propertiesOpen]);

  const setPreference = (key, value) => setPreferences((current) => ({ ...current, [key]: value }));
  const createCollection = (event) => {
    event.preventDefault();
    const name = newCollectionName.trim();
    if (!name) return;
    onCreateCollection(game.appId, name);
    setNewCollectionName('');
    setCreatingCollection(false);
    setOpenSubmenu(null);
    setMenuOpen(false);
  };
  const openProperties = () => {
    setMenuOpen(false);
    setOpenSubmenu(null);
    setPropertiesTab('general');
    setPropertiesOpen(true);
  };
  const removeFromLibrary = () => {
    if (isRunning) onToggleRunning(game.appId);
    if (isInLibrary) onToggleLibrary(game.appId);
    setConfirmRemove(false);
    setPropertiesOpen(false);
    setMenuOpen(false);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} className="h-full overflow-y-auto pb-10">
        <section className="relative isolate h-[min(440px,52vh)] min-h-[280px] overflow-hidden bg-[#202020]" aria-label={game.title + ' artwork'}>
          <img
            src={game.localBackground || game.image}
            onError={(event) => handleGameImageError(event, game)}
            alt=""
            aria-hidden="true"
            fetchPriority="high"
            decoding="async"
            className="absolute inset-0 h-full w-full object-cover object-center"
          />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-r from-[#121313]/55 via-[#121313]/10 to-transparent" />
          <div aria-hidden="true" className="frosted-fade detail-frosted-fade" />
          <button
            type="button"
            onClick={onBack}
            style={sidebarInset ? { left: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined}
            className="absolute left-5 top-14 z-20 inline-flex h-9 items-center gap-2 border border-white/10 bg-[#1b1d1e]/55 px-3 text-sm font-medium text-gray-100 backdrop-blur-md transition-colors hover:bg-[#1b1d1e]/75 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:top-16"
          >
            <ArrowLeft size={16} /><span>Back to library</span>
          </button>
          <div
            style={sidebarInset ? { left: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined}
            className="absolute bottom-24 left-6 z-10 max-w-[min(760px,78vw)] sm:bottom-28 sm:left-12"
          >
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-white/65">DeadSteam Library</p>
            <h1 className="text-3xl font-bold leading-[1.04] tracking-tight text-white drop-shadow-lg sm:text-4xl lg:text-5xl">{game.title}</h1>
          </div>
        </section>

        <section className="relative z-10 border-y border-white/10 bg-[#1c1d1f]/85 backdrop-blur-xl" aria-label={game.title + ' actions'}>
          <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)' } : undefined} className="relative flex min-h-[104px] flex-wrap items-center gap-x-7 gap-y-3 px-4 py-3 sm:min-h-[88px] sm:px-6">
            <div className="absolute right-4 top-3 z-30 flex items-center gap-2 sm:right-6 sm:top-4" ref={menuRef}>
              <button
                ref={settingsButtonRef}
                type="button"
                onClick={() => { setMenuOpen((open) => !open); setOpenSubmenu(null); }}
                aria-label="Game settings"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title="Game settings"
                className={'flex h-9 w-9 items-center justify-center bg-[#303234] text-gray-300 transition-colors hover:bg-[#3c3e40] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (menuOpen ? 'bg-[#3c3e40] text-white' : '')}
              ><Settings size={18} /></button>
              <button
                type="button"
                onClick={() => setShowDetails((open) => !open)}
                aria-label={showDetails ? 'Hide game details' : 'Show game details'}
                aria-expanded={showDetails}
                aria-controls={showDetails ? 'game-detail-info' : undefined}
                title={showDetails ? 'Hide game details' : 'Show game details'}
                className={'flex h-9 w-9 items-center justify-center bg-[#303234] text-gray-300 transition-colors hover:bg-[#3c3e40] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (showDetails ? 'bg-[#3c3e40] text-white' : '')}
              ><Info size={19} /></button>
              <button
                type="button"
                onClick={() => onToggleFavorite(game.appId)}
                aria-label={isFavorite ? 'Remove ' + game.title + ' from favorites' : 'Add ' + game.title + ' to favorites'}
                aria-pressed={isFavorite}
                title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                className={'flex h-9 w-9 items-center justify-center bg-[#303234] transition-colors hover:bg-[#3c3e40] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ' + (isFavorite ? 'text-white' : 'text-gray-300 hover:text-white')}
              ><Heart size={18} fill={isFavorite ? 'currentColor' : 'none'} /></button>

              {menuOpen && (
                <div role="menu" aria-label={game.title + ' options'} className="absolute right-0 top-full mt-2 w-[232px] overflow-hidden border border-white/10 bg-[#25272a] py-1 text-sm shadow-2xl">
                  <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={openSubmenu === 'add'} onClick={() => { setOpenSubmenu((current) => current === 'add' ? null : 'add'); setCreatingCollection(false); }} className="flex w-full items-center justify-between px-4 py-2.5 text-left text-gray-200 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:bg-white/[0.06]">
                    Add to <ChevronRight size={15} className={'text-gray-400 transition-transform ' + (openSubmenu === 'add' ? 'rotate-90' : '')} />
                  </button>
                  {openSubmenu === 'add' && (
                    <div role="group" aria-label="Collections" className="border-y border-white/10 bg-[#1d1f21] py-1">
                      {collections.map((collection) => {
                        const selected = collection.gameIds.includes(game.appId);
                        return <button key={collection.id} type="button" role="menuitemcheckbox" aria-checked={selected} onClick={() => onToggleCollection(collection.id, game.appId)} className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-xs text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white"><span className="truncate">{collection.name}</span>{selected && <Check size={14} className="text-gray-100" />}</button>;
                      })}
                      {creatingCollection ? (
                        <form onSubmit={createCollection} className="flex gap-1.5 px-2 py-2">
                          <input autoFocus value={newCollectionName} onChange={(event) => setNewCollectionName(event.target.value)} maxLength={32} aria-label="New collection name" placeholder="Collection name" className="min-w-0 flex-1 border border-white/10 bg-[#111213] px-2 py-1.5 text-xs text-white outline-none placeholder:text-gray-500 focus:border-white/30" />
                          <button type="submit" aria-label="Create collection" className="flex h-7 w-7 items-center justify-center bg-[#343638] text-gray-100 hover:bg-[#444648]"><Plus size={14} /></button>
                        </form>
                      ) : <button type="button" role="menuitem" onClick={() => setCreatingCollection(true)} className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs text-gray-400 hover:bg-white/[0.06] hover:text-white"><Plus size={13} />Create collection</button>}
                    </div>
                  )}
                  <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={openSubmenu === 'manage'} onClick={() => setOpenSubmenu((current) => current === 'manage' ? null : 'manage')} className="flex w-full items-center justify-between px-4 py-2.5 text-left text-gray-200 transition-colors hover:bg-white/[0.06] hover:text-white">
                    Manage <ChevronRight size={15} className={'text-gray-400 transition-transform ' + (openSubmenu === 'manage' ? 'rotate-90' : '')} />
                  </button>
                  {openSubmenu === 'manage' && (
                    <div role="group" aria-label="Manage game" className="border-y border-white/10 bg-[#1d1f21] py-1">
                      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setOpenSubmenu(null); if (isInLibrary) setConfirmRemove(true); else onToggleLibrary(game.appId); }} className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs text-gray-300 hover:bg-white/[0.06] hover:text-white"><Trash2 size={13} />{isInLibrary ? 'Remove from library…' : 'Add to library'}</button>
                      <div title="Game file access is not connected in this prototype." className="px-4 py-2 text-xs text-gray-600">Browse local files</div>
                    </div>
                  )}
                  <div className="my-1 border-t border-white/10" />
                  <button type="button" role="menuitem" onClick={openProperties} className="flex w-full items-center px-4 py-2.5 text-left text-gray-200 hover:bg-white/[0.06] hover:text-white">Properties…</button>
                </div>
              )}
            </div>

            <button type="button" onClick={() => onToggleRunning(game.appId)} aria-label={isRunning ? 'Stop ' + game.title : 'Launch ' + game.title} className={'inline-flex h-12 min-w-[176px] flex-shrink-0 items-center gap-2.5 px-5 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ' + (isRunning ? 'bg-[#a64141] text-white hover:bg-[#b44a4a]' : 'bg-[#e4e5e6] text-[#171819] hover:bg-white')}>
              {isRunning ? <Square size={14} fill="currentColor" strokeWidth={0} /> : <Play size={17} fill="currentColor" strokeWidth={0} />}
              {isRunning ? 'Stop game' : 'Launch game'}
            </button>
            <div className="flex min-w-[110px] flex-col"><span className="text-[10px] font-bold uppercase tracking-[0.13em] text-gray-400">Storage</span><span className="mt-0.5 text-[13px] text-gray-200">{game.installSize || 'Not tracked'}</span></div>
            <div className="flex min-w-[112px] flex-col"><span className="text-[10px] font-bold uppercase tracking-[0.13em] text-gray-400">Last played</span><span className="mt-0.5 text-[13px] text-gray-200">{formatLastPlayed(lastPlayedAt && lastPlayedAt[game.appId])}</span></div>
            <div className="flex items-center gap-2.5"><Clock3 size={19} className="flex-shrink-0 text-gray-400" /><div><span className="block text-[10px] font-bold uppercase tracking-[0.13em] text-gray-400">Play time</span><span className="mt-0.5 block text-[13px] text-gray-200">{game.playtime || 'Not recorded'}</span></div></div>
          </div>
        </section>

        <div className={'grid transition-[grid-template-rows,opacity] duration-300 ease-out ' + (showDetails ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
          <div className="overflow-hidden">
            <section id="game-detail-info" aria-label={game.title + ' information'} className="border-b border-white/10 bg-[#202123]/90">
              <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', width: 'calc(100% - var(--sidebar-width))' } : undefined} className="grid w-full grid-cols-1 items-start gap-6 px-5 py-5 sm:px-7 md:grid-cols-[128px_minmax(0,1fr)] xl:grid-cols-[136px_minmax(280px,1.3fr)_minmax(220px,0.9fr)_minmax(200px,0.8fr)] xl:gap-8">
                <img src={game.localPoster || game.poster || game.image} onError={(event) => handleGameImageError(event, game)} alt={game.title + ' poster'} loading="lazy" decoding="async" className="mx-auto aspect-[2/3] w-[136px] border border-white/10 object-cover shadow-xl md:mx-0" />
                <div className="min-w-0 text-sm leading-relaxed text-gray-300">
                  <h2 className="mb-2 text-[11px] font-bold uppercase tracking-[0.16em] text-gray-400">About this game</h2>
                  <p>{game.description || game.title + ' is part of your DeadSteam library.'}</p>
                  {gameCollections.length > 0 && <div className="mt-5"><h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.16em] text-gray-400">Collections</h3><div className="flex flex-wrap gap-2">{gameCollections.map((collection) => <span key={collection.id} className="border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs text-gray-300">{collection.name}</span>)}</div></div>}
                </div>
                <dl className="space-y-3 text-[13px]">
                  {metadata.length > 0 ? metadata.map((item) => <div key={item.label} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2"><dt className="text-gray-500">{item.label}:</dt><dd className="min-w-0 font-medium text-gray-200">{item.value}</dd></div>) : <p className="text-gray-500">More game details can be added to your local catalog.</p>}
                </dl>
                <ul aria-label="Game features and support" className="space-y-2.5">
                  {capabilities.length > 0 ? capabilities.map(({ Icon, label }, index) => <li key={label + index} className="flex items-center gap-3 text-[13px] text-gray-300"><Icon size={16} className="flex-shrink-0 text-gray-500" /><span>{label}</span></li>) : <li className="text-[13px] text-gray-500">No feature details listed.</li>}
                </ul>
              </div>
            </section>
          </div>
        </div>

        <div style={sidebarInset ? { marginLeft: 'var(--sidebar-width)', width: 'calc(100% - var(--sidebar-width))' } : undefined} className="mx-auto grid w-full max-w-[1600px] grid-cols-1 gap-8 px-5 pb-16 pt-7 sm:px-7 lg:grid-cols-[minmax(0,1.7fr)_minmax(240px,0.8fr)] lg:gap-10">
          <section aria-labelledby="game-dlc-heading">
            <button type="button" onClick={() => setDlcOpen((open) => !open)} aria-expanded={dlcOpen} className="mb-4 flex w-full items-baseline gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">
              <h2 id="game-dlc-heading" className="text-[15px] font-semibold text-white">DLC</h2>
              <span className="text-xs text-gray-500">{dlcItems.length} {dlcItems.length === 1 ? 'item' : 'items'}</span>
              <ChevronDown size={15} className={'ml-auto text-gray-500 transition-transform ' + (dlcOpen ? '' : '-rotate-90')} />
            </button>
            {dlcOpen && (dlcItems.length ? (
              <div className="divide-y divide-white/[0.06] border border-white/[0.07] bg-white/[0.02]">
                {dlcItems.map((item) => <article key={item.id || item.name} className="flex items-center gap-4 p-3 transition-colors hover:bg-white/[0.04]"><div className="h-10 w-[72px] flex-shrink-0 overflow-hidden bg-[#101112]">{item.image && <img src={item.image} alt="" loading="lazy" className="h-full w-full object-cover" />}</div><div className="min-w-0 flex-1"><h3 className="truncate text-sm font-medium text-gray-200">{item.name}</h3>{item.releaseDate && <p className="mt-1 text-xs text-gray-500">{item.releaseDate}</p>}</div><span className="flex-shrink-0 text-xs text-gray-400">{item.status || 'Available'}</span></article>)}
              </div>
            ) : <div className="border border-white/[0.07] bg-white/[0.02] px-4 py-5"><p className="text-sm text-gray-300">No DLC details are listed for this game.</p><p className="mt-1 text-xs text-gray-500">The local game catalog doesn’t include add-on data yet.</p></div>)}
          </section>
          <aside className="space-y-6">
            <section aria-labelledby="library-state-heading">
              <h2 id="library-state-heading" className="mb-4 text-[11px] font-bold uppercase tracking-[0.16em] text-gray-400">Library status</h2>
              <div className="divide-y divide-white/[0.07] border-y border-white/[0.07]">
                <div className="flex items-center justify-between gap-4 py-3 text-sm"><span className="text-gray-400">Collection</span><span className="text-right text-gray-200">{gameCollections.map((collection) => collection.name).join(', ') || 'Unsorted'}</span></div>
                <div className="flex items-center justify-between gap-4 py-3 text-sm"><span className="text-gray-400">Favorite</span><span className="text-gray-200">{isFavorite ? 'Yes' : 'No'}</span></div>
                <div className="flex items-center justify-between gap-4 py-3 text-sm"><span className="text-gray-400">Status</span><span className={isRunning ? 'text-[#90bf5c]' : 'text-gray-200'}>{isRunning ? 'Running (simulated)' : isInLibrary ? 'In library' : 'Not in library'}</span></div>
              </div>
            </section>
            <section aria-labelledby="achievements-heading"><h2 id="achievements-heading" className="mb-2 text-[11px] font-bold uppercase tracking-[0.16em] text-gray-400">Achievements</h2><p className="text-sm leading-relaxed text-gray-500">Achievement tracking isn’t connected to this local library.</p></section>
          </aside>
        </div>
      </div>

      {propertiesOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm sm:p-8" onMouseDown={(event) => { if (event.target === event.currentTarget) setPropertiesOpen(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="game-properties-title" className="relative flex h-[min(620px,86vh)] min-h-[400px] w-full max-w-[800px] overflow-hidden border border-white/10 bg-[#161616] shadow-2xl">
            <aside className="hidden w-52 flex-shrink-0 flex-col border-r border-white/[0.07] bg-[#242526] pt-8 sm:flex">
              <h2 id="game-properties-title" className="mb-6 truncate px-5 text-[15px] font-semibold text-white">{game.title}</h2>
              <nav aria-label="Game properties" className="space-y-1 px-3">
                {[['general', 'General'], ['updates', 'Updates'], ['files', 'Installed Files']].map(([id, label]) => <button key={id} type="button" onClick={() => setPropertiesTab(id)} className={'w-full px-3 py-2 text-left text-[13px] font-medium transition-colors ' + (propertiesTab === id ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/[0.05] hover:text-white')}>{label}</button>)}
              </nav>
            </aside>
            <div className="relative min-w-0 flex-1 overflow-y-auto p-5 sm:p-8">
              <button type="button" onClick={() => setPropertiesOpen(false)} aria-label="Close game properties" className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"><X size={17} /></button>
              <div className="mb-6 flex gap-2 border-b border-white/[0.08] pb-3 sm:hidden">{[['general', 'General'], ['updates', 'Updates'], ['files', 'Files']].map(([id, label]) => <button key={id} type="button" onClick={() => setPropertiesTab(id)} className={'px-2 py-1 text-xs ' + (propertiesTab === id ? 'text-white' : 'text-gray-500')}>{label}</button>)}</div>
              {propertiesTab === 'general' && <div className="pt-6 sm:pt-0"><h3 className="mb-6 text-xl font-semibold text-white">General</h3><div className="space-y-5">
                <label className="flex cursor-pointer items-center gap-3 text-sm text-gray-300"><input type="checkbox" checked={preferences.overlay} onChange={(event) => setPreference('overlay', event.target.checked)} className="h-4 w-4 accent-gray-200" />Enable the DeadSteam overlay preference</label>
                <label className="flex cursor-pointer items-center gap-3 text-sm text-gray-300"><input type="checkbox" checked={preferences.cloudSaves} onChange={(event) => setPreference('cloudSaves', event.target.checked)} className="h-4 w-4 accent-gray-200" />Keep this game marked for cloud saves</label>
                <div className="border-t border-white/[0.08] pt-5"><label htmlFor="game-launch-options" className="mb-2 block text-[11px] font-bold uppercase tracking-[0.14em] text-gray-400">Launch options</label><p className="mb-3 text-[13px] leading-relaxed text-gray-500">Saved as a local note; it won’t be passed to an actual game process.</p><input id="game-launch-options" value={preferences.launchNote} onChange={(event) => setPreference('launchNote', event.target.value)} maxLength={240} className="h-10 w-full border border-white/10 bg-black/30 px-3 text-sm text-gray-200 outline-none focus:border-white/30" placeholder="Optional launch note" /></div>
                <p className="text-xs text-gray-600">Preferences are stored on this device and don’t change Steam or game files.</p>
              </div></div>}
              {propertiesTab === 'updates' && <div className="pt-6 sm:pt-0"><h3 className="mb-6 text-xl font-semibold text-white">Updates</h3><div className="space-y-7">
                <label className="block"><span className="mb-2 block text-[11px] font-bold uppercase tracking-[0.14em] text-gray-400">Update preference</span><select value={preferences.updates} onChange={(event) => setPreference('updates', event.target.value)} className="h-11 w-full border border-white/10 bg-[#222426] px-3 text-sm text-gray-200 outline-none focus:border-white/30"><option value="always">Keep this game updated</option><option value="launch">Update when I launch it</option><option value="priority">High priority</option></select></label>
                <label className="block"><span className="mb-2 block text-[11px] font-bold uppercase tracking-[0.14em] text-gray-400">Background downloads</span><select value={preferences.downloads} onChange={(event) => setPreference('downloads', event.target.value)} className="h-11 w-full border border-white/10 bg-[#222426] px-3 text-sm text-gray-200 outline-none focus:border-white/30"><option value="follow">Follow global preference</option><option value="allow">Always allow</option><option value="never">Never allow</option></select></label>
                <p className="text-xs text-gray-600">Update preferences are saved locally for this prototype.</p>
              </div></div>}
              {propertiesTab === 'files' && <div className="pt-6 sm:pt-0"><h3 className="mb-2 text-xl font-semibold text-white">Installed Files</h3><p className="mb-6 text-sm leading-relaxed text-gray-500">DeadSteam isn’t connected to this game’s install directory.</p><div className="mb-6 flex items-center justify-between border border-white/[0.08] bg-white/[0.025] p-4 text-sm"><span className="text-gray-400">Install location</span><span className="text-gray-300">Not connected</span></div><div className="space-y-2 border-t border-white/[0.08] pt-4"><div className="flex items-center justify-between gap-4 py-2 text-sm"><span className="text-gray-300">Back up game files</span><button type="button" disabled title="Game file access is not connected." className="border border-white/10 px-3 py-1.5 text-xs text-gray-600">Backup</button></div><div className="flex items-center justify-between gap-4 py-2 text-sm"><span className="text-gray-300">Browse local files</span><button type="button" disabled title="Game file access is not connected." className="border border-white/10 px-3 py-1.5 text-xs text-gray-600">Browse…</button></div></div><div className="mt-6 flex flex-wrap justify-end gap-2 border-t border-white/[0.08] pt-5"><button type="button" onClick={() => { setPropertiesOpen(false); if (isInLibrary) setConfirmRemove(true); }} className="border border-[#743d3d]/60 px-3 py-2 text-xs font-medium text-[#e08c8c] transition-colors hover:bg-[#743d3d]/15">Remove from library…</button><button type="button" disabled title="Game file access is not connected." className="border border-white/10 px-3 py-2 text-xs text-gray-600">Verify files</button></div></div>}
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
