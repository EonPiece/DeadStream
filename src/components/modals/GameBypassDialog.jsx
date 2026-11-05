import { useEffect, useState } from 'react';

export const GameBypassDialog = ({
  open,
  game,
  onCancel,
  onApply,
  applying = false,
  error = '',
}) => {
  const [preferByDefault, setPreferByDefault] = useState(false);

  useEffect(() => {
    if (open) {
      const savedPref = window.localStorage.getItem('deadsteam:prefer-auto-bypass') === 'true';
      setPreferByDefault(savedPref);
    }
  }, [open]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && open && !applying) {
        event.preventDefault();
        onCancel?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, applying, onCancel]);

  if (!open) return null;

  return (
    /* Modal Backdrop */
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && !applying) {
          onCancel?.();
        }
      }}
      role="presentation"
    >
      {/* Dialogue Card */}
      <div
        className="bg-[#2F3030] rounded-lg p-8 w-full max-w-lg shadow-2xl transform transition-all border border-white/5 relative overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bypass-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        {/* VIEW 2: Game Bypass Options (Isolated and visible by default) */}
        <div id="bypass-view" className="flex flex-col h-full animate-fade-in">
          {/* Header */}
          <div className="mb-6">
            <h2 id="bypass-dialog-title" className="text-xl font-medium text-white tracking-tight mb-2">
              Available Game Bypass
            </h2>
            <p className="text-gray-300 text-sm leading-relaxed">
              Want to apply the game bypass so you can play the game?
            </p>
          </div>

          {/* Important Note */}
          <div className="bg-red-500/10 border border-red-500/20 rounded p-3 mb-6">
            <p className="text-red-400 text-xs leading-relaxed">
              <span className="font-semibold">Note:</span> Not applying the bypass will result in game being unplayable
            </p>
          </div>

          {/* Default Preference Checkbox */}
          <label className="flex items-center gap-3 mb-8 cursor-pointer group">
            <div className="relative flex items-center justify-center w-5 h-5 border border-gray-500 rounded bg-black/20 group-hover:border-gray-400 transition-colors shrink-0">
              <input
                type="checkbox"
                checked={preferByDefault}
                onChange={(e) => setPreferByDefault(e.target.checked)}
                disabled={applying}
                className="peer appearance-none w-full h-full cursor-pointer rounded disabled:cursor-not-allowed"
              />
              {/* Custom Checkmark Icon */}
              <svg
                className={`absolute w-3.5 h-3.5 text-white pointer-events-none transition-opacity ${preferByDefault ? 'opacity-100' : 'opacity-0 peer-checked:opacity-100'}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="3"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <span className="text-sm text-gray-400 group-hover:text-gray-300 transition-colors select-none">
              Prefer applying game bypasses by default
            </span>
          </label>

          {error && (
            <div role="alert" className="mb-4 rounded border border-red-500/30 bg-red-500/15 p-2.5 text-xs text-red-300">
              {error}
            </div>
          )}

          {/* Actions */}
          <div className="flex justify-end items-center gap-3 mt-auto">
            <button
              type="button"
              onClick={onCancel}
              disabled={applying}
              className="text-gray-400 hover:text-white text-sm font-medium transition-colors outline-none px-3 py-1.5 rounded disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            {/* White Apply Button */}
            <button
              type="button"
              onClick={() => onApply?.(preferByDefault)}
              disabled={applying}
              className="bg-white text-black hover:bg-gray-100 active:scale-95 text-sm font-semibold py-1.5 px-5 rounded transition-all shadow-sm disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2 min-w-[80px]"
            >
              {applying ? (
                <>
                  <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-black border-r-transparent" />
                  <span>Applying…</span>
                </>
              ) : (
                'Apply'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
