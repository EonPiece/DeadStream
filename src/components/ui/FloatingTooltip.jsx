import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { createPortal } from 'react-dom';

/**
 * Renders a hover/focus tooltip into document.body so parent overflow-hidden
 * containers never clip it, flipping above/below and clamping within viewport bounds.
 */
export const FloatingTooltip = ({ content, enabled = true, children, className = 'inline-flex' }) => {
  const anchorRef = useRef(null);
  const tooltipRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ left: 0, top: 0, ready: false });

  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

  useLayoutEffect(() => {
    if (!open || !enabled || !content) return undefined;

    const updatePosition = () => {
      const anchor = anchorRef.current;
      const tip = tooltipRef.current;
      if (!anchor || !tip) return;

      const rect = anchor.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const margin = 12;
      const gap = 8;

      const maxLeft = Math.max(margin, window.innerWidth - tipRect.width - margin);
      const left = Math.max(margin, Math.min(rect.right - tipRect.width, maxLeft));

      const fitsAbove = rect.top - tipRect.height - gap >= margin;
      const top = fitsAbove
        ? rect.top - tipRect.height - gap
        : Math.min(rect.bottom + gap, Math.max(margin, window.innerHeight - tipRect.height - margin));

      setCoords({ left, top, ready: true });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, enabled, content]);

  const showTooltip = enabled && Boolean(content) && open;

  return (
    <span
      ref={anchorRef}
      className={className}
      onMouseEnter={() => enabled && setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => enabled && setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {showTooltip && createPortal(
        <div
          ref={tooltipRef}
          role="tooltip"
          style={{
            left: `${coords.left}px`,
            top: `${coords.top}px`,
            visibility: coords.ready ? 'visible' : 'hidden',
          }}
          className="frosted-menu-surface pointer-events-none fixed z-[95] w-[min(16.5rem,calc(100vw-24px))] rounded-md border border-white/10 bg-[#252627] p-2.5 text-xs font-normal leading-relaxed text-gray-200 shadow-2xl animate-fade-in"
        >
          {content}
        </div>,
        document.body,
      )}
    </span>
  );
};
