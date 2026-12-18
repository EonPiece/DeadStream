import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { FluidHoverHighlight, useFluidHover, useRegisterFluidHoverItem } from '../../fluidHover.jsx';

const OPTION_HEIGHT_PX = 36;
const MAX_VISIBLE_OPTIONS = 6;
const MENU_MAX_HEIGHT_PX = OPTION_HEIGHT_PX * MAX_VISIBLE_OPTIONS;

const CleanSelectOption = ({ option, id, index, selected, active, registerItem, onSelect }) => {
  const rowRef = useRef(null);
  useRegisterFluidHoverItem(registerItem, index, rowRef);

  useEffect(() => {
    if (active && rowRef.current) {
      rowRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [active]);

  return (
    <button
      ref={rowRef}
      id={id}
      type="button"
      role="option"
      aria-selected={selected}
      onClick={() => onSelect(option.value)}
      className={`relative z-10 flex h-9 w-full shrink-0 items-center justify-between gap-2 px-3.5 text-[13px] font-normal leading-5 text-left cursor-pointer transition-colors ${
        selected
          ? 'bg-white/[0.08] text-white'
          : active
            ? 'text-white'
            : 'text-zinc-300 hover:text-white'
      }`}
    >
      <span className="truncate">{option.label}</span>
      {selected && <Check size={14} strokeWidth={2} className="text-white shrink-0" />}
    </button>
  );
};

const CleanSelectMenu = ({ menuRef, menuStyle, listboxId, ariaLabel, options, value, activeIndex, onSelect }) => {
  const listRef = useRef(null);
  const selectedIndex = options.findIndex((opt) => String(opt.value) === String(value));
  const hover = useFluidHover(listRef, {
    axis: 'y',
    skipIndex: selectedIndex >= 0 ? selectedIndex : null,
  });

  useEffect(() => {
    if (activeIndex >= 0 && activeIndex < options.length && activeIndex !== selectedIndex) {
      hover.setHovered(activeIndex);
    } else {
      hover.hide();
    }
  }, [activeIndex, selectedIndex, options.length, hover.setHovered, hover.hide]);

  return (
    <div
      ref={menuRef}
      style={{
        position: 'fixed',
        left: `${menuStyle.left}px`,
        top: menuStyle.top === 'auto' ? 'auto' : `${menuStyle.top}px`,
        bottom: menuStyle.bottom === 'auto' ? 'auto' : `${menuStyle.bottom}px`,
        width: `${menuStyle.width}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="z-[120] overflow-hidden bg-[#232426] border border-white/[0.1] rounded-md shadow-[0_12px_32px_-8px_rgba(0,0,0,0.85)] [transform:translateZ(0)]"
    >
      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel}
        {...hover.handlers}
        style={{ maxHeight: `${MENU_MAX_HEIGHT_PX}px` }}
        className="relative flex flex-col overflow-y-auto overflow-x-hidden"
      >
        <FluidHoverHighlight hover={hover} insetX={0} insetY={0} className="bg-white/[0.08]" />
        {options.map((opt, idx) => (
          <CleanSelectOption
            key={String(opt.value)}
            id={`${listboxId}-opt-${idx}`}
            option={opt}
            index={idx}
            selected={idx === selectedIndex}
            active={idx === activeIndex}
            registerItem={hover.registerItem}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
};

export const CleanSelect = ({
  value,
  onChange,
  options = [],
  placeholder = 'Select…',
  ariaLabel,
  className = '',
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuStyle, setMenuStyle] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const listboxIdRef = useRef(`clean-select-${Math.random().toString(36).slice(2, 9)}`);

  const selectedIndex = options.findIndex((opt) => String(opt.value) === String(value));
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const updateMenuPosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = Math.min(options.length * OPTION_HEIGHT_PX + 2, MENU_MAX_HEIGHT_PX + 2);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const openUpward = spaceBelow < estimatedHeight && rect.top > estimatedHeight + 12;

    setMenuStyle({
      left: rect.left,
      width: rect.width,
      ...(openUpward
        ? { bottom: window.innerHeight - rect.top + 6, top: 'auto' }
        : { top: rect.bottom + 6, bottom: 'auto' }),
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
  }, [open, options.length]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const prevOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    if (options.length === 0) {
      setActiveIndex(-1);
    } else {
      setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    }
  }, [open, selectedIndex, options.length]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e) => {
      if (
        triggerRef.current?.contains(e.target) ||
        menuRef.current?.contains(e.target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      } else if (e.key === 'Tab') {
        setOpen(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((curr) => (options.length ? (curr + 1) % options.length : -1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((curr) =>
          options.length ? (curr <= 0 ? options.length - 1 : curr - 1) : -1,
        );
      } else if (e.key === 'Home') {
        e.preventDefault();
        if (options.length) setActiveIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        if (options.length) setActiveIndex(options.length - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (activeIndex >= 0 && activeIndex < options.length) {
          e.preventDefault();
          onChange?.(options[activeIndex].value);
          setOpen(false);
          triggerRef.current?.focus({ preventScroll: true });
        }
      }
    };
    const onViewportChange = (e) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, options, activeIndex, onChange]);

  return (
    <div className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxIdRef.current : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listboxIdRef.current}-opt-${activeIndex}` : undefined
        }
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="w-full h-8 bg-[#202123] hover:bg-[#252629] text-zinc-100 text-[13.5px] font-normal px-3.5 pr-9 rounded-md border border-white/[0.08] focus:outline-none focus:border-zinc-500 transition-colors cursor-pointer flex items-center justify-between text-left disabled:cursor-not-allowed disabled:opacity-45"
      >
        <span className="truncate">{selectedOption?.label ?? placeholder}</span>
      </button>
      <ChevronDown
        size={15}
        className={`text-zinc-500 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 transition-transform duration-150 ${
          open ? 'rotate-180' : ''
        }`}
      />

      {open &&
        menuStyle &&
        createPortal(
          <CleanSelectMenu
            menuRef={menuRef}
            menuStyle={menuStyle}
            listboxId={listboxIdRef.current}
            ariaLabel={ariaLabel}
            options={options}
            value={value}
            activeIndex={activeIndex}
            onSelect={(val) => {
              onChange?.(val);
              setOpen(false);
              triggerRef.current?.focus({ preventScroll: true });
            }}
          />,
          document.body,
        )}
    </div>
  );
};
