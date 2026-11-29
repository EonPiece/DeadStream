import { RefreshCw, X, LoaderCircle, FileCode, Layers, FileText } from 'lucide-react';
import { DialogShell } from './DialogShell';

export const ConfirmReplaceGameDialog = ({
  open,
  conflict,
  isReplacing,
  onCancel,
  onConfirm,
}) => {
  if (!open || !conflict) return null;

  const getFileIcon = (filename) => {
    const ext = filename.split('.').pop()?.toLowerCase();
    if (ext === 'lua') return <FileCode size={13} className="text-gray-300 flex-shrink-0" />;
    if (ext === 'manifest') return <Layers size={13} className="text-gray-300 flex-shrink-0" />;
    return <FileText size={13} className="text-gray-400 flex-shrink-0" />;
  };

  return (
    <DialogShell
      open={open}
      onDismiss={isReplacing ? undefined : onCancel}
      labelledBy="replace-game-title"
      describedBy="replace-game-desc"
      className="w-full max-w-md rounded-xl border border-white/[0.08] bg-[#2F3030] px-5 pt-5 pb-3.5 shadow-2xl shadow-black/80 sm:px-6 sm:pt-5.5 sm:pb-3.5 animate-in fade-in duration-150"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.06] text-gray-200">
            <RefreshCw size={15} />
          </div>
          <div>
            <h2
              id="replace-game-title"
              className="text-base font-semibold leading-snug tracking-tight text-white"
            >
              Replace Existing Game?
            </h2>
            <p id="replace-game-desc" className="text-xs leading-relaxed text-gray-300">
              Files for this game already exist in your library.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onCancel}
          disabled={isReplacing}
          aria-label="Close dialog"
          className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
        >
          <X size={15} />
        </button>
      </div>

      {/* Content */}
      <div className="mt-4 space-y-3">
        {/* Game summary box */}
        <div className="rounded-lg border border-white/[0.06] bg-black/25 p-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-white text-[13px] truncate">
              {conflict.gameTitle ? `“${conflict.gameTitle}”` : 'This Game'}
            </span>
            {conflict.appId && (
              <span className="rounded bg-white/[0.08] border border-white/5 px-1.5 py-0.5 text-[10px] font-mono text-gray-300">
                App ID: {conflict.appId}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-gray-300 text-[12px] leading-relaxed">
            This title is already added to your Steam installation. Importing these files will replace the existing configuration, Lua scripts, and depot manifests.
          </p>
        </div>

        {/* Existing / Conflicting files list */}
        {Array.isArray(conflict.conflictingFiles) && conflict.conflictingFiles.length > 0 && (
          <div>
            <div className="text-[11px] font-medium text-gray-400 px-0.5 mb-1.5">
              Existing files that will be overwritten ({conflict.conflictingFiles.length}):
            </div>
            <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
              {conflict.conflictingFiles.map((filename, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-2 rounded-md border border-white/[0.04] bg-black/20 px-2.5 py-1 text-[11px] font-mono text-gray-300"
                >
                  {getFileIcon(filename)}
                  <span className="truncate">{filename}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="mt-4 flex items-center justify-end gap-2.5">
        <button
          type="button"
          onClick={onCancel}
          disabled={isReplacing}
          className="h-8 rounded-md px-3 text-[13px] font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={isReplacing}
          className="flex h-8 items-center gap-1.5 rounded-md bg-white px-3.5 text-[13px] font-medium text-[#202020] transition-colors hover:bg-gray-200 disabled:opacity-40 cursor-pointer"
        >
          {isReplacing ? (
            <>
              <LoaderCircle size={14} className="animate-spin text-[#202020]" />
              <span>Replacing...</span>
            </>
          ) : (
            <span>Replace Files</span>
          )}
        </button>
      </div>
    </DialogShell>
  );
};
