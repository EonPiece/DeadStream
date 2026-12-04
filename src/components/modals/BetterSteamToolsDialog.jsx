import { useState, useEffect } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { DialogShell } from './DialogShell';

export const BetterSteamToolsDialog = ({
  open,
  mode = 'update', // 'install' | 'update'
  bstStatus,
  applying,
  errorMessage,
  autoUpdateEnabled = false,
  onConfirm,
  onDismiss,
}) => {
  const [autoUpdateChecked, setAutoUpdateChecked] = useState(Boolean(autoUpdateEnabled));

  useEffect(() => {
    if (open) {
      setAutoUpdateChecked(Boolean(autoUpdateEnabled));
    }
  }, [open, autoUpdateEnabled]);

  if (!open || !bstStatus) return null;

  const isInstall = mode === 'install';
  const latestLabel = bstStatus.latestVersion || 'latest';
  const currentLabel = bstStatus.currentVersion;
  const sizeMb = bstStatus.size
    ? (bstStatus.size / (1024 * 1024)).toFixed(2)
    : null;

  return (
    <DialogShell
      open={open}
      onDismiss={applying ? undefined : onDismiss}
      labelledBy="bst-dialog-title"
      describedBy="bst-dialog-description"
    >
      <h2 id="bst-dialog-title" className="text-xl font-semibold leading-snug tracking-tight text-white">
        {isInstall ? 'Install BetterSteamTools' : 'BetterSteamTools update available'}
      </h2>

      <p id="bst-dialog-description" className="mt-3 text-sm leading-relaxed text-gray-300">
        {isInstall ? (
          <>
            BetterSteamTools (<span className="font-medium text-white">{latestLabel}</span>) is not installed in your Steam folder yet. Install it now so added games load properly in Steam.
          </>
        ) : (
          <>
            A new BetterSteamTools build (<span className="font-medium text-white">{latestLabel}</span>) is available
            {currentLabel ? <> (currently <span className="text-gray-200">{currentLabel}</span>)</> : null}.
            Updating will briefly close Steam and refresh the DLL files.
          </>
        )}
      </p>

      {sizeMb && (
        <p className="mt-2 font-mono text-xs text-gray-400">
          Package size: {sizeMb} MB
        </p>
      )}

      {bstStatus.commitMessage && !isInstall && (
        <div className="mt-3 rounded-md border border-white/[0.08] bg-[#222324] px-3 py-2 text-xs text-gray-300">
          {bstStatus.commitMessage}
        </div>
      )}

      {!isInstall && (
        <label className="mt-5 flex cursor-pointer select-none items-center gap-2.5 text-xs text-gray-300 transition-colors hover:text-white">
          <button
            type="button"
            role="checkbox"
            aria-checked={autoUpdateChecked}
            disabled={applying}
            onClick={() => setAutoUpdateChecked((prev) => !prev)}
            className={`flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border transition-colors ${
              autoUpdateChecked
                ? 'border-white bg-white text-[#18191a]'
                : 'border-white/25 bg-[#1c1d1e] text-transparent hover:border-white/40'
            } disabled:opacity-50`}
          >
            <Check size={11} strokeWidth={3} />
          </button>
          <span onClick={() => !applying && setAutoUpdateChecked((prev) => !prev)}>
            Auto-update BetterSteamTools without asking
          </span>
        </label>
      )}

      {applying && (
        <div className="mt-4 flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#222324] px-3 py-2.5 text-xs text-gray-300">
          <LoaderCircle size={14} className="animate-spin text-white" />
          <span>
            {isInstall ? 'Installing BetterSteamTools…' : 'Updating BetterSteamTools…'}
          </span>
        </div>
      )}

      {errorMessage && (
        <div className="mt-4 rounded-md border border-red-500/20 bg-red-500/10 p-2.5 text-xs text-red-300">
          {errorMessage}
        </div>
      )}

      <div className="mt-7 flex justify-end gap-3">
        {!applying && (
          <button
            type="button"
            onClick={onDismiss}
            className="h-8 rounded-md px-3 text-[13px] font-normal text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            Later
          </button>
        )}

        <button
          type="button"
          disabled={applying}
          onClick={() => onConfirm?.({ enableAutoUpdate: !isInstall && autoUpdateChecked })}
          className="h-8 rounded-md bg-white px-4 text-[13px] font-semibold text-[#202020] transition-colors hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-wait disabled:opacity-50"
        >
          {applying
            ? (isInstall ? 'Installing…' : 'Updating…')
            : (isInstall ? 'Install now' : 'Update now')}
        </button>
      </div>
    </DialogShell>
  );
};
