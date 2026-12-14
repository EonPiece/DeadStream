import { useEffect, useRef } from 'react';
import { Download, Home, Search, Library, Users } from 'lucide-react';
import gta6LogoSvg from '../../assets/gta6-logo.svg';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../../fluidHover.jsx';
import { typeClass } from '../ui/Button';

export const SidebarNavigation = ({ activeTab, setActiveTab, sidebarCollapsed, suppressActiveHighlight = false }) => {
  const navRef = useRef(null);
  const homeRef = useRef(null);
  const searchRef = useRef(null);
  const downloadsRef = useRef(null);
  const libRef = useRef(null);
  const lobbiesRef = useRef(null);
  const gta6Ref = useRef(null);
  const hover = useFluidHover(navRef, {
    skipIndex:
      activeTab === 'home'
        ? 0
        : activeTab === 'search'
        ? 1
        : activeTab === 'downloads'
        ? 2
        : activeTab === 'library'
        ? 3
        : activeTab === 'lobbies'
        ? 4
        : activeTab === 'gta6'
        ? 5
        : null,
  });

  useEffect(() => {
    if (suppressActiveHighlight) hover.hide();
  }, [suppressActiveHighlight, hover.hide]);

  useRegisterFluidHoverItem(hover.registerItem, 0, homeRef);
  useRegisterFluidHoverItem(hover.registerItem, 1, searchRef);
  useRegisterFluidHoverItem(hover.registerItem, 2, downloadsRef);
  useRegisterFluidHoverItem(hover.registerItem, 3, libRef);
  useRegisterFluidHoverItem(hover.registerItem, 4, lobbiesRef);
  useRegisterFluidHoverItem(hover.registerItem, 5, gta6Ref);

  return (
    <div ref={navRef} {...hover.handlers} className="px-3 space-y-0.5 relative">
      <FluidHoverHighlight hover={hover} insetY={3} className="rounded-lg bg-white/10" />
      <button
        ref={homeRef}
        onClick={() => { setActiveTab('home'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'home' ? hover.handlers.onMouseLeave() : hover.setHovered(0)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'home' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'home' && !suppressActiveHighlight && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Home className={`relative z-10 w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'home' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Home</span>}
      </button>
      <button
        ref={searchRef}
        onClick={() => { setActiveTab('search'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'search' ? hover.handlers.onMouseLeave() : hover.setHovered(1)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'search' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'search' && !suppressActiveHighlight && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Search className={`relative z-10 w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'search' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Search</span>}
      </button>
      <button
        ref={downloadsRef}
        onClick={() => { setActiveTab('downloads'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'downloads' ? hover.handlers.onMouseLeave() : hover.setHovered(2)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'downloads' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'downloads' && !suppressActiveHighlight && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Download className={`relative z-10 h-[18px] w-[18px] flex-shrink-0 transition-colors ${activeTab === 'downloads' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass('caption')} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Downloads</span>}
      </button>
      <button
        ref={libRef}
        onClick={() => { setActiveTab('library'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'library' ? hover.handlers.onMouseLeave() : hover.setHovered(3)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'library' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'library' && !suppressActiveHighlight && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Library className={`relative z-10 w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'library' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Library</span>}
      </button>
      <button
        ref={lobbiesRef}
        onClick={() => { setActiveTab('lobbies'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'lobbies' ? hover.handlers.onMouseLeave() : hover.setHovered(4)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'lobbies' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'lobbies' && !suppressActiveHighlight && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Users className={`relative z-10 w-[18px] h-[18px] transition-colors flex-shrink-0 ${activeTab === 'lobbies' ? 'text-white' : 'text-gray-400 group-hover:text-white'}`} />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>Lobbies</span>}
      </button>
      <button
        ref={gta6Ref}
        onClick={() => { setActiveTab('gta6'); hover.handlers.onMouseLeave(); }}
        onFocus={() => activeTab === 'gta6' ? hover.handlers.onMouseLeave() : hover.setHovered(5)}
        className={`-mx-1 relative z-10 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${sidebarCollapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${activeTab === 'gta6' ? 'text-white' : 'text-gray-300 hover:text-white'}`}
      >
        {activeTab === 'gta6' && !suppressActiveHighlight && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <img
          src={gta6LogoSvg}
          alt=""
          aria-hidden="true"
          draggable={false}
          className={`relative z-10 w-[18px] h-[18px] object-contain grayscale transition-opacity flex-shrink-0 ${activeTab === 'gta6' ? 'opacity-100 brightness-110' : 'opacity-70 group-hover:opacity-100'}`}
        />
        {!sidebarCollapsed && <span className={`${typeClass("caption")} relative z-10 animate-in fade-in duration-150 whitespace-nowrap`}>GTA VI</span>}
      </button>
    </div>
  );
};
