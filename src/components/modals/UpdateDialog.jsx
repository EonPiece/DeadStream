import { useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { DialogShell } from './DialogShell';

export const UpdateDialog = ({
  open,
  updateInfo,
  status,
  downloadProgress,
  errorMessage,
  onApplyUpdate,
  onDismiss,
}) => {
  const [showNotes, setShowNotes] = useState(false);

  if (!open || !updateInfo?.update_available) return null;

  const isDownloading = status === 'downloading';
  const isReady = status === 'ready';
  const isError = status === 'error';

  const sizeMb = updateInfo.asset_size
    ? (updateInfo.asset_size / (1024 * 1024)).toFixed(1)
    : null;

  return (
    <DialogShell
      open={open}
      onDismiss={isDownloading ? undefined : onDismiss}
      labelledBy="update-dialog-title"
      describedBy="update-dialog-description"
    >
      <h2 id="update-dialog-title" className="text-xl font-semibold leading-snug tracking-tight text-white">
        Update available
      </h2>

      <p id="update-dialog-description" className="mt-3 text-sm leading-relaxed text-gray-300">
        A new version of DeadStream (<strong>v{updateInfo.latest_version}</strong>) is available. Would you like to update now? Your library, profiles, and settings will remain completely intact.
      </p>

      {sizeMb && (
        <p className="mt-2 text-xs text-gray-400 font-mono">
          Update size: {sizeMb} MB
        </p>
      )}

      {updateInfo.release_notes && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowNotes((v) => !v)}
            className="text-xs text-gray-400 underline underline-offset-2 transition-colors hover:text-white"
          >
            {showNotes ? 'Hide release notes' : 'View release notes'}
          </button>
          {showNotes && (
            <div className="mt-2 max-h-40 overflow-y-auto rounded-md border border-white/[0.08] bg-[#222324] p-3 text-xs leading-relaxed text-gray-300 whitespace-pre-wrap">
              {updateInfo.release_notes}
            </div>
          )}
        </div>
      )}

      {isDownloading && (
        <div className="mt-5 rounded-md border border-white/[0.08] bg-[#222324] p-3">
          <div className="flex items-center justify-between text-xs text-gray-300 font-mono">
            <span className="flex items-center gap-2 text-white">
              <LoaderCircle size={13} className="animate-spin text-gray-400" />
              Downloading update…
            </span>
            <span>{Math.round(downloadProgress.percent)}%</span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-white transition-all duration-150 ease-out"
              style={{ width: `${Math.max(3, downloadProgress.percent)}%` }}
            />
          </div>
        </div>
      )}

      {isReady && (
        <div className="mt-5 flex items-center gap-2 text-xs text-gray-300">
          <LoaderCircle size={14} className="animate-spin text-white" />
          <span>Update downloaded. Restarting DeadStream…</span>
        </div>
      )}

      {isError && errorMessage && (
        <div className="mt-4 rounded-md border border-red-500/20 bg-red-500/10 p-2.5 text-xs text-red-300">
          {errorMessage}
        </div>
      )}

      <div className="mt-7 flex justify-end gap-3">
        {!isDownloading && !isReady && (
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
          disabled={isDownloading || isReady}
          onClick={onApplyUpdate}
          className="h-8 rounded-md bg-white px-4 text-[13px] font-semibold text-[#202020] transition-colors hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-wait disabled:opacity-50"
        >
          {isReady ? 'Restarting…' : isDownloading ? 'Downloading…' : isError ? 'Retry update' : 'Update now'}
        </button>
      </div>
    </DialogShell>
  );
};
