import { useRef } from 'react';
import { Search, X, Plus } from 'lucide-react';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../../fluidHover.jsx';

 const LibraryMenuRow = ({ action, index, registerItem, onSelect }) => {
  const rowRef = useRef(null);
  useRegisterFluidHoverItem(registerItem, index, rowRef);
  const Icon = action.icon;

  return (
    <button
      ref={rowRef}
      type="button"
      onClick={() => onSelect?.(action)}
      className={`relative z-10 flex min-h-9 w-full cursor-pointer items-center gap-2.5 px-4 py-2 text-left text-[13px] leading-5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-white/70 ${action.danger ? 'text-[#ff777c] hover:text-[#ff9296]' : 'text-gray-200 hover:text-white'}`}
    >
      {Icon && <Icon size={15} fill={action.filled ? 'currentColor' : 'none'} className="flex-shrink-0" />}
      <span className="min-w-0 break-words">{action.label}</span>
    </button>
  );
};

export const LibraryMenuGroup = ({ actions, onSelect }) => {
  const listRef = useRef(null);
  const hover = useFluidHover(listRef, { axis: 'y' });

  return (
    <div ref={listRef} {...hover.handlers} className="relative py-0.5">
      <FluidHoverHighlight hover={hover} insetX={8} insetY={2} className="rounded-lg bg-white/[0.09]" />
      {actions.map((action, index) => <LibraryMenuRow key={action.id} action={action} index={index} registerItem={hover.registerItem} onSelect={onSelect} />)}
    </div>
  );
};

export const LibrarySearchBar = ({ value, onChange, onOpenImportModal }) => {
  return (
    <div className="ml-auto flex items-center gap-2.5">
      {onOpenImportModal && (
        <button
          type="button"
          onClick={onOpenImportModal}
          aria-label="Add game: Upload .lua, .manifest, or .zip"
          title="Add game: Upload .lua, .manifest, or .zip"
          className="group relative flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.08] text-gray-300 backdrop-blur-md transition-all hover:border-cyan-400/50 hover:bg-cyan-500/15 hover:text-cyan-200 hover:shadow-lg hover:shadow-cyan-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 active:scale-95"
        >
          <Plus size={16} strokeWidth={2.4} className="transition-transform group-hover:rotate-90 duration-200" />
        </button>
      )}
      <div className="w-full max-w-[13.5rem]">
        <div
          className="flex h-9 items-center gap-2 rounded-full bg-white/[0.11] px-3 text-gray-400 backdrop-blur-md focus-within:ring-1 focus-within:ring-white/20"
        >
          <Search size={15} className="flex-shrink-0" aria-hidden="true" />
          <input
            type="text"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            aria-label="Search your library"
            placeholder="Search..."
            className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-gray-300/75"
          />
          {value && (
            <button
              type="button"
              onClick={() => onChange('')}
              aria-label="Clear library search"
              className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-gray-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
