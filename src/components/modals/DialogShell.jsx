import { createPortal } from 'react-dom';

export const DialogShell = ({ open, onDismiss, labelledBy, describedBy, className, children }) => {
  if (!open) return null;

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && onDismiss) {
      event.preventDefault();
      onDismiss();
      return;
    }

    if (event.key === 'Tab') {
      const focusable = [...event.currentTarget.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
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
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        onKeyDown={handleKeyDown}
        className={`frosted-menu-surface relative z-10 my-auto max-h-[calc(100vh-2rem)] overflow-y-auto ${className || "w-full max-w-lg rounded-lg border border-white/[0.08] bg-[#2F3030] p-6 shadow-2xl shadow-black/60 sm:p-8"}`}
      >
        {children}
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(dialogElement, document.body) : dialogElement;
};
