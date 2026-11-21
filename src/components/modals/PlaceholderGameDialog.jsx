import { AlertTriangle, DownloadCloud, KeyRound, AlertCircle } from 'lucide-react';
import { DialogShell } from './DialogShell';

export const PlaceholderGameDialog = ({
  open,
  game,
  reason,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  const gameTitle = game?.title || game?.name || `App ${game?.appId || ''}`;
  const appId = game?.appId || game?.appid || game?.id;

  return (
    <DialogShell
      open={open}
      onDismiss={onCancel}
      labelledBy="placeholder-dialog-title"
      describedBy="placeholder-dialog-description"
      className="w-full max-w-lg rounded-xl border border-white/10 bg-[#161718] p-6 shadow-2xl shadow-black/80 backdrop-blur-xl sm:p-7"
    >
      {/* Title & Icon Header */}
      <div className="flex items-start gap-3.5 mb-4">
        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-amber-500/20 bg-amber-500/10 text-amber-400">
          <AlertTriangle size={20} strokeWidth={2} />
        </div>
        <div className="min-w-0 flex-1">
          <h2 id="placeholder-dialog-title" className="text-lg font-semibold tracking-tight text-white leading-snug">
            Game May Not Work Properly
          </h2>
          <p className="mt-0.5 text-xs text-gray-400 truncate">
            {gameTitle} {appId ? `(App ID ${appId})` : ''}
          </p>
        </div>
      </div>

      <p id="placeholder-dialog-description" className="text-sm leading-relaxed text-gray-300">
        This title in the repository is an <span className="text-amber-300 font-medium">unverified placeholder package</span>.
        It is missing the required depot files and decryption keys to download through Steam.
      </p>

      {/* Bento breakdown of missing items and expected behavior */}
      <div className="my-5 rounded-lg border border-white/[0.08] bg-[#0c0d0e] p-4 text-xs space-y-3">
        <div className="flex items-start gap-2.5">
          <DownloadCloud size={15} className="mt-0.5 flex-shrink-0 text-amber-400" />
          <div className="text-gray-300 leading-relaxed">
            <span className="text-white font-medium">Missing Depot Manifests:</span> No depot manifest files exist in this release package.
          </div>
        </div>

        <div className="flex items-start gap-2.5">
          <KeyRound size={15} className="mt-0.5 flex-shrink-0 text-amber-400" />
          <div className="text-gray-300 leading-relaxed">
            <span className="text-white font-medium">Missing Decryption Keys:</span> The package only contains blank placeholder keys (<code className="text-gray-400">000...000</code>).
          </div>
        </div>

        <div className="flex items-start gap-2.5 border-t border-white/[0.06] pt-2.5">
          <AlertCircle size={15} className="mt-0.5 flex-shrink-0 text-cyan-400" />
          <div className="text-gray-300 leading-relaxed">
            <span className="text-white font-medium">Expected Steam Behavior:</span> In Steam, this game will likely display a <span className="font-mono text-cyan-300">0 B</span> download size and fail to install with an <span className="font-mono text-amber-300">"Invalid configuration"</span> error until verified manifests are dumped.
          </div>
        </div>
      </div>

      {reason && (
        <p className="mb-5 text-[11px] text-gray-500 italic">
          {reason}
        </p>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2.5">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          className="h-8 rounded-lg border border-white/10 bg-white/[0.05] px-4 text-xs font-normal text-gray-300 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-4 text-xs font-normal text-cyan-300 transition-colors hover:border-cyan-400/70 hover:bg-cyan-500/25 hover:text-cyan-200"
        >
          Add anyway
        </button>
      </div>
    </DialogShell>
  );
};
