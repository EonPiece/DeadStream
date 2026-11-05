import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronUp, Plus } from 'lucide-react';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../../fluidHover.jsx';
import { CreateProfileDialog } from './CreateProfileDialog';

const ProfileAvatar = ({ profile, size = 'h-8 w-8' }) => (
  <span aria-hidden="true" className={`grid ${size} flex-shrink-0 place-items-center overflow-hidden rounded-full ${profile?.avatar ? 'bg-[#353737]' : 'bg-[#3b3d3e]'}`}>
    {profile?.avatar ? (
      <img src={profile.avatar} alt="" className="h-full w-full object-cover" />
    ) : (
      <svg viewBox="0 0 24 24" className="h-[68%] w-[68%]" fill="none" aria-hidden="true">
        <circle cx="12" cy="8" r="4" fill="#aeb2b5" />
        <path d="M4.5 20c.35-3.55 3.4-6 7.5-6s7.15 2.45 7.5 6H4.5Z" fill="#aeb2b5" />
      </svg>
    )}
  </span>
);

const ProfileMenuItem = ({ profile, index, active, registerItem, onFocus, onSelect }) => {
  const itemRef = useRef(null);
  useRegisterFluidHoverItem(registerItem, index, itemRef);
  return (
    <button
      ref={itemRef}
      type="button"
      role="option"
      aria-selected={active}
      onPointerEnter={() => onFocus()}
      onFocus={onFocus}
      onClick={onSelect}
      className="group relative z-10 flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-gray-200 transition-colors hover:text-white focus-visible:outline-none"
    >
      <ProfileAvatar profile={profile} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`truncate text-sm font-medium leading-tight transition-colors ${active ? 'text-white' : 'text-gray-200 group-hover:text-white'}`}>{profile.name}</span>
        <span className={`mt-0.5 text-xs leading-tight ${active ? 'text-gray-400' : 'text-gray-500'}`}>{active ? 'Active' : 'Profile'}</span>
      </span>
      {active && <Check aria-hidden="true" size={16} className="mr-1 text-white/90" strokeWidth={2.5} />}
    </button>
  );
};

const CreateProfileMenuItem = ({ index, registerItem, setHovered, onCreate }) => {
  const itemRef = useRef(null);
  useRegisterFluidHoverItem(registerItem, index, itemRef);
  return (
    <button
      ref={itemRef}
      type="button"
      onPointerEnter={() => setHovered(index)}
      onFocus={() => setHovered(index)}
      onClick={onCreate}
      className="group relative z-10 flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-sm text-gray-300 transition-colors duration-150 hover:text-white active:text-white focus-visible:outline-none"
    >
      <Plus size={16} className="mr-2.5" />
      <span className="text-sm font-medium">Create new profile</span>
    </button>
  );
};

export const ProfileSwitcher = ({ profiles, activeProfileId, onSelectProfile, onCreateProfile, onOpenChange }) => {
  const rootRef = useRef(null);
  const menuRef = useRef(null);
  const listRef = useRef(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ left: 8, top: 48, width: 280, maxHeight: 320 });
  const activeProfile = profiles.find((profile) => profile.id === activeProfileId) || profiles[0];
  const hover = useFluidHover(listRef, { axis: 'y' });
  const setMenuOpen = (open) => {
    setIsOpen(open);
    onOpenChange?.(open);
  };

  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const positionMenu = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.max(180, Math.min(280, window.innerWidth - 16));
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const availableBelow = window.innerHeight - rect.bottom - 16;
      const availableAbove = rect.top - 16;
      const openAbove = availableBelow < 220 && availableAbove > availableBelow;
      const maxHeight = Math.max(120, Math.min(420, openAbove ? availableAbove : availableBelow));
      const top = openAbove
        ? Math.max(8, rect.top - maxHeight - 8)
        : Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - maxHeight - 8));
      setMenuPosition({ left, top, width: Math.min(width, window.innerWidth - 16), maxHeight });
    };
    positionMenu();
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);
    window.visualViewport?.addEventListener('resize', positionMenu);
    return () => {
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu, true);
      window.visualViewport?.removeEventListener('resize', positionMenu);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const dismissOutside = (event) => {
      if (!rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const dismissEscape = (event) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
    };
  }, [isOpen, onOpenChange]);

  const beginCreate = () => {
    setMenuOpen(false);
    setIsCreateOpen(true);
  };

  return (
    <div ref={rootRef} className="relative flex-shrink-0">
      <button
        type="button"
        aria-label={`Profile: ${activeProfile?.name || 'Default'}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => setMenuOpen(!isOpen)}
        className="group flex items-center gap-1.5 rounded-md p-1 transition-colors hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
      >
        <ProfileAvatar profile={activeProfile} size="h-7 w-7" />
        <span aria-hidden="true" className="flex flex-col items-center justify-center gap-0.5 text-gray-400 transition-colors group-hover:text-gray-200">
          <ChevronUp size={10} strokeWidth={2.8} />
          <ChevronDown size={10} strokeWidth={2.8} />
        </span>
      </button>

      {isOpen && createPortal(
        <div
          ref={menuRef}
          style={menuPosition}
          className="profile-menu-enter fixed z-[100] overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-white/5 bg-[#2F3030] p-1.5"
        >
          <div className="mb-1 px-2.5 py-1.5">
            <h3 className="text-xs font-medium tracking-normal text-gray-400">Switch profile</h3>
          </div>
          <div
            ref={listRef}
            onMouseLeave={hover.handlers.onMouseLeave}
            className="relative flex flex-col space-y-0.5"
          >
            <FluidHoverHighlight hover={hover} insetX={2} insetY={1} className="rounded-md bg-white/10" />
            <div role="listbox" aria-label="Choose a profile">
              {profiles.map((profile, index) => (
                <ProfileMenuItem
                  key={profile.id}
                  profile={profile}
                  index={index}
                  active={profile.id === activeProfileId}
                  registerItem={hover.registerItem}
                  onFocus={() => hover.setHovered(index)}
                  onSelect={() => {
                    onSelectProfile(profile.id);
                    setMenuOpen(false);
                  }}
                />
              ))}
            </div>
            <div className="my-1.5 h-px bg-white/10" />
            <CreateProfileMenuItem
              index={profiles.length}
              registerItem={hover.registerItem}
              setHovered={hover.setHovered}
              onCreate={beginCreate}
            />
          </div>
        </div>,
        document.body,
      )}

      <CreateProfileDialog
        open={isCreateOpen}
        onDismiss={() => setIsCreateOpen(false)}
        onCreate={onCreateProfile}
      />
    </div>
  );
};
