import { Sparkles, Download, X, ExternalLink, Calendar, HardDrive, LoaderCircle } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { DialogShell } from './DialogShell';

export const ReleaseNotesModal = ({
  open,
  onDismiss,
  updateInfo,
  status,
  downloadProgress,
  onApplyUpdate,
}) => {
  if (!open || !updateInfo) return null;

  const isDownloading = status === 'downloading';
  const isReady = status === 'ready';

  const formattedDate = updateInfo.published_at
    ? new Date(updateInfo.published_at).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : null;

  const sizeMb = updateInfo.asset_size
    ? (updateInfo.asset_size / (1024 * 1024)).toFixed(1)
    : null;

  const handleOpenGitHub = () => {
    const url = `https://github.com/EonPiece/DeadSteam/releases/tag/v${updateInfo.latest_version}`;
    openExternalUrl(url).catch(() => {});
  };

  return (
    <DialogShell
      open={open}
      onDismiss={isDownloading ? undefined : onDismiss}
      labelledBy="release-notes-title"
      describedBy="release-notes-desc"
      className="w-full max-w-lg rounded-xl border border-white/[0.08] bg-[#1e1f20] p-6 shadow-2xl shadow-black/80 sm:p-7"
    >
      <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
            <Sparkles size={20} />
          </div>
          <div>
            <h2 id="release-notes-title" className="text-base font-semibold text-white">
              {updateInfo.release_name || `DeadSteam v${updateInfo.latest_version}`}
            </h2>
            <div className="mt-1 flex items-center gap-3 text-xs text-gray-400">
              <span className="font-mono text-cyan-400">
                v{updateInfo.current_version} &rarr; v{updateInfo.latest_version}
              </span>
              {formattedDate && (
                <span className="flex items-center gap-1">
                  <Calendar size={12} />
                  {formattedDate}
                </span>
              )}
              {sizeMb && (
                <span className="flex items-center gap-1">
                  <HardDrive size={12} />
                  {sizeMb} MB
                </span>
              )}
            </div>
          </div>
        </div>

        {!isDownloading && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close"
            className="rounded p-1 text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <X size={16} />
          </button>
        )}
      </div>

      <div className="my-4 max-h-72 overflow-y-auto pr-1 text-xs leading-relaxed text-gray-300">
        <div id="release-notes-desc" className="whitespace-pre-wrap font-sans text-gray-300">
          {updateInfo.release_notes || 'No release notes provided for this version.'}
        </div>
      </div>

      {isDownloading && (
        <div className="my-4 rounded-lg border border-white/[0.06] bg-[#161718] p-3">
          <div className="flex items-center justify-between text-xs text-gray-400 font-mono">
            <span className="flex items-center gap-1.5 text-cyan-400">
              <LoaderCircle size={13} className="animate-spin" />
              Downloading update...
            </span>
            <span>{Math.round(downloadProgress.percent)}%</span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-cyan-400 transition-all duration-150 ease-out"
              style={{ width: `${Math.max(2, downloadProgress.percent)}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex items-center justify-between border-t border-white/[0.08] pt-4">
        <button
          type="button"
          onClick={handleOpenGitHub}
          className="inline-flex items-center gap-1.5 text-xs text-gray-400 transition-colors hover:text-white"
        >
          <ExternalLink size={12} />
          View on GitHub
        </button>

        <div className="flex items-center gap-2">
          {!isDownloading && (
            <button
              type="button"
              onClick={onDismiss}
              className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-gray-300 transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              Later
            </button>
          )}

          <button
            type="button"
            disabled={isDownloading || isReady}
            onClick={onApplyUpdate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/20 px-3.5 py-1.5 text-xs font-medium text-cyan-300 transition-colors hover:border-cyan-400/60 hover:bg-cyan-500/30 hover:text-white disabled:cursor-wait disabled:opacity-50"
          >
            {isReady ? (
              'Restarting DeadSteam...'
            ) : isDownloading ? (
              <>
                <LoaderCircle size={13} className="animate-spin" />
                Downloading ({Math.round(downloadProgress.percent)}%)...
              </>
            ) : (
              <>
                <Download size={13} />
                Update &amp; Restart
              </>
            )}
          </button>
        </div>
      </div>
    </DialogShell>
  );
};
