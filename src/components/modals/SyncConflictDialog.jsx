import { Cloud, HardDrive, LoaderCircle } from 'lucide-react';
import { DialogShell } from './DialogShell';

const formatBytes = (bytes) => {
  const num = Number(bytes || 0);
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
};

const formatTimestamp = (unixSecs) => {
  if (!unixSecs) return 'Unknown';
  return new Date(Number(unixSecs) * 1000).toLocaleString();
};

export const SyncConflictDialog = ({
  conflict,
  context = 'launch',
  resolving = false,
  resolvingAction = '',
  error = '',
  onResolve,
  onCancel,
}) => {
  const isConflict = conflict?.outcome === 'conflict';
  const isSyncContext = context === 'sync';
  const title = conflict?.title || `Game ${conflict?.appId || ''}`;

  return (
    <DialogShell
      open={Boolean(conflict)}
      onDismiss={() => {
        if (!resolving) onCancel?.();
      }}
      labelledBy="sync-conflict-title"
      describedBy="sync-conflict-description"
    >
      <h2 id="sync-conflict-title" className="text-xl font-bold leading-snug text-white">
        {isConflict ? `Save conflict for ${title}` : `Newer cloud saves for ${title}`}
      </h2>
      <p id="sync-conflict-description" className="mt-2.5 text-sm leading-relaxed text-gray-300">
        {isConflict
          ? isSyncContext
            ? 'Both your local saves and Google Drive have changes since the last sync. Choose which saves to keep.'
            : 'Both your local saves and Google Drive have changes since the last sync. Choose which saves to launch with.'
          : isSyncContext
            ? 'Google Drive has newer saves for this game. Download and apply them now?'
            : 'Google Drive has newer saves for this game. Restore them before launching?'}
      </p>

      <div className={`mt-4 grid gap-3 ${isConflict ? 'sm:grid-cols-2' : 'grid-cols-1'}`}>
        <div className="rounded-lg border border-white/10 bg-[#1c1d1e] p-3.5 text-xs">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Cloud size={14} className="text-gray-300" />
            <span>Google Drive</span>
          </div>
          <div className="mt-2.5 space-y-1 text-gray-300">
            <p><span className="text-gray-400">Updated:</span> {formatTimestamp(conflict?.cloudUpdatedAt)}</p>
            <p><span className="text-gray-400">Device:</span> {conflict?.cloudDeviceName || 'Other PC'}</p>
            <p><span className="text-gray-400">Size:</span> {conflict?.cloudFileCount || 0} file(s) · {formatBytes(conflict?.cloudTotalBytes)}</p>
          </div>
        </div>

        {isConflict && (
          <div className="rounded-lg border border-white/10 bg-[#1c1d1e] p-3.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-white">
              <HardDrive size={14} className="text-gray-300" />
              <span>This PC</span>
            </div>
            <div className="mt-2.5 space-y-1 text-gray-300">
              <p><span className="text-gray-400">Modified:</span> {formatTimestamp(conflict?.localUpdatedAt)}</p>
              <p><span className="text-gray-400">Location:</span> Local saves</p>
              <p><span className="text-gray-400">Size:</span> {conflict?.localFileCount || 0} file(s) · {formatBytes(conflict?.localTotalBytes)}</p>
            </div>
          </div>
        )}
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-red-400/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {error}
        </p>
      )}

      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          autoFocus
          disabled={resolving}
          onClick={onCancel}
          className="h-8 rounded-lg px-3 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
        >
          Cancel
        </button>

        <button
          type="button"
          disabled={resolving}
          onClick={() => onResolve?.('keep_local')}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
        >
          {resolving && resolvingAction === 'keep_local' && <LoaderCircle size={13} className="animate-spin" />}
          <span>{isConflict ? 'Keep Local' : (isSyncContext ? 'Skip' : 'Launch Anyway')}</span>
        </button>

        {isConflict && (
          <button
            type="button"
            disabled={resolving}
            onClick={() => onResolve?.('keep_both')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.08] px-3 text-xs font-medium text-white transition-colors hover:border-white/25 hover:bg-white/[0.14] disabled:opacity-50"
          >
            {resolving && resolvingAction === 'keep_both' && <LoaderCircle size={13} className="animate-spin" />}
            <span>Keep Both</span>
          </button>
        )}

        <button
          type="button"
          disabled={resolving}
          onClick={() => onResolve?.('keep_cloud')}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3.5 text-xs font-semibold text-[#18191a] transition-colors hover:bg-gray-200 disabled:cursor-wait disabled:opacity-60"
        >
          {resolving && (!resolvingAction || resolvingAction === 'keep_cloud') && <LoaderCircle size={13} className="animate-spin" />}
          <span>{isConflict ? 'Keep Cloud' : (isSyncContext ? 'Restore Cloud' : 'Restore & Launch')}</span>
        </button>
      </div>
    </DialogShell>
  );
};
