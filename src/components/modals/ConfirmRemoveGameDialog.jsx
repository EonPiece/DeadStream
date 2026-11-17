import { Trash2 } from 'lucide-react';
import { DialogShell } from './DialogShell';

export const ConfirmRemoveGameDialog = ({ game, onCancel, onConfirm }) => (
  <DialogShell
    open={Boolean(game)}
    onDismiss={onCancel}
    labelledBy="remove-game-title"
    describedBy="remove-game-description"
  >
    <h2 id="remove-game-title" className="text-xl font-semibold leading-snug tracking-tight text-white">
      Are you sure you want to remove {game?.title ? `“${game.title}”` : 'this game'} from your library?
    </h2>
    <p id="remove-game-description" className="mt-3 text-sm leading-relaxed text-gray-300">
      This removes the game from your library and deletes its local Steam files, Lua script, and manifests.
    </p>
    <div className="mt-7 flex justify-end gap-3">
      <button
        type="button"
        autoFocus
        onClick={onCancel}
        className="h-8 rounded-md px-3 text-[13px] font-semibold text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={onConfirm}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-red-300/10 bg-red-500/15 px-3.5 text-[13px] font-semibold text-red-400 transition-colors hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/70"
      >
        <Trash2 size={15} strokeWidth={2.2} />
        Delete
      </button>
    </div>
  </DialogShell>
);
