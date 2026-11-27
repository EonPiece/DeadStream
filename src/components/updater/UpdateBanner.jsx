import { Sparkles, Download, X, FileText, LoaderCircle } from 'lucide-react';

export const UpdateBanner = ({
  updateInfo,
  status,
  downloadProgress,
  onApplyUpdate,
  onShowNotes,
  onDismiss,
}) => {
  if (!updateInfo?.update_available) return null;

  const isDownloading = status === 'downloading';
  const isReady = status === 'ready';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex max-w-md items-center gap-3 rounded-lg border border-cyan-500/30 bg-[#161718]/95 p-3.5 shadow-2xl shadow-black/80 backdrop-blur-md animate-in slide-in-from-bottom-2 duration-200"
    >
      <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
        {isDownloading ? (
          <LoaderCircle size={16} className="animate-spin text-cyan-400" />
        ) : (
          <Sparkles size={16} />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
            {isReady ? 'Restarting' : isDownloading ? 'Updating' : 'New Version'}
          </span>
          <span className="font-mono text-xs text-gray-300">
            v{updateInfo.latest_version}
          </span>
        </div>

        {isDownloading ? (
          <div className="mt-1.5">
            <div className="flex items-center justify-between text-[11px] text-gray-400 font-mono">
              <span>{Math.round(downloadProgress.percent)}%</span>
              <span>
                {Math.round(downloadProgress.downloadedBytes / (1024 * 1024))} /{' '}
                {Math.round(downloadProgress.totalBytes / (1024 * 1024))} MB
              </span>
            </div>
            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full bg-cyan-400 transition-all duration-150 ease-out"
                style={{ width: `${Math.max(2, downloadProgress.percent)}%` }}
              />
            </div>
          </div>
        ) : (
          <p className="mt-0.5 truncate text-xs text-gray-400">
            {updateInfo.release_name || 'A new update is ready to install.'}
          </p>
        )}
      </div>

      <div className="flex flex-shrink-0 items-center gap-1.5">
        {!isDownloading && !isReady && (
          <>
            <button
              type="button"
              onClick={onShowNotes}
              title="View Release Notes"
              className="inline-flex h-7 items-center justify-center rounded border border-white/10 bg-white/[0.04] px-2 text-xs text-gray-300 transition-colors hover:border-white/20 hover:bg-white/[0.08] hover:text-white"
            >
              <FileText size={13} className="mr-1" />
              Notes
            </button>

            <button
              type="button"
              onClick={onApplyUpdate}
              className="inline-flex h-7 items-center justify-center rounded border border-cyan-500/40 bg-cyan-500/20 px-2.5 text-xs font-medium text-cyan-300 transition-colors hover:border-cyan-400/60 hover:bg-cyan-500/30 hover:text-white"
            >
              <Download size={13} className="mr-1" />
              Update
            </button>
          </>
        )}

        {!isDownloading && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss update notification"
            className="flex h-7 w-7 items-center justify-center rounded text-gray-500 transition-colors hover:bg-white/[0.06] hover:text-gray-300"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
};
