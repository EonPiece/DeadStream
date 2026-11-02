import { useRef } from 'react';
import { Settings } from 'lucide-react';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../../fluidHover.jsx';
import { typeClass } from '../ui/Button';

export const SidebarSettingsButton = ({ active, collapsed, onClick }) => {
  const containerRef = useRef(null);
  const buttonRef = useRef(null);
  const hover = useFluidHover(containerRef, { skipIndex: active ? 0 : null });
  useRegisterFluidHoverItem(hover.registerItem, 0, buttonRef);

  return (
    <div ref={containerRef} {...hover.handlers} className="relative px-3">
      <FluidHoverHighlight hover={hover} insetY={3} className="rounded-lg bg-white/10" />
      <button
        ref={buttonRef}
        type="button"
        onClick={(event) => { onClick(event); hover.handlers.onMouseLeave(); }}
        onFocus={() => active ? hover.handlers.onMouseLeave() : hover.setHovered(0)}
        title={collapsed ? 'Settings' : undefined}
        className={`relative z-10 -mx-1 flex w-[calc(100%+8px)] items-center rounded-lg transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${collapsed ? 'justify-center py-3' : 'gap-3 px-3 py-2.5'} ${active ? 'text-white' : 'text-gray-400 hover:text-white'}`}
      >
        {active && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-[3px] z-0 rounded-lg bg-white/10" />}
        <Settings size={18} className="relative z-10 text-gray-400 group-hover:text-white transition-colors flex-shrink-0" />
        {!collapsed && <span className={`${typeClass('caption')} relative z-10 animate-in fade-in duration-150`}>Settings</span>}
      </button>
    </div>
  );
};
