import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const getFocusableElements = (root) =>
  [...root.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
    (el) =>
      el.getAttribute('type') !== 'hidden' &&
      el.getClientRects().length > 0 &&
      window.getComputedStyle(el).visibility !== 'hidden',
  );

export const DialogShell = ({ open, onDismiss, labelledBy, describedBy, className, children }) => {
  const sectionRef = useRef(null);
  const previousFocusRef = useRef(null);
  const wasOpenRef = useRef(false);

  if (open && !wasOpenRef.current && typeof document !== 'undefined') {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  wasOpenRef.current = Boolean(open);

  useEffect(() => {
    if (!open) return undefined;
    const raf = window.requestAnimationFrame(() => {
      const el = sectionRef.current;
      if (!el) return;
      if (!el.contains(document.activeElement)) {
        const firstFocusable = getFocusableElements(el)[0];
        (firstFocusable || el).focus({ preventScroll: true });
      }
    });
    return () => {
      window.cancelAnimationFrame(raf);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected && !prev.closest('[inert], [aria-hidden="true"]')) {
        prev.focus({ preventScroll: true });
      }
      previousFocusRef.current = null;
    };
  }, [open]);

  if (!open) return null;

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && onDismiss) {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
      return;
    }

    if (event.key === 'Tab') {
      const focusable = getFocusableElements(event.currentTarget);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || active === event.currentTarget || !focusable.includes(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || active === event.currentTarget || !focusable.includes(active)) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const dialogElement = (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto p-4 animate-in fade-in duration-150"
      onClick={(event) => {
        if (event.target === event.currentTarget && onDismiss) {
          onDismiss();
        }
      }}
    >
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/75 backdrop-blur-sm" />
      <section
        ref={sectionRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        onKeyDown={handleKeyDown}
        className={`frosted-menu-surface relative z-10 my-auto max-h-[calc(100vh-2rem)] overflow-y-auto outline-none ${className || "w-full max-w-lg rounded-lg border border-white/[0.08] bg-[#2F3030] p-6 shadow-2xl shadow-black/60 sm:p-8"}`}
      >
        {children}
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(dialogElement, document.body) : dialogElement;
};
