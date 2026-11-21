import { DialogShell } from './DialogShell';

export const PlaceholderGameDialog = ({
  open,
  game,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  const gameTitle = game?.title || game?.name || `App ${game?.appId || ''}`;

  return (
    <DialogShell
      open={open}
      onDismiss={onCancel}
      labelledBy="placeholder-dialog-title"
      describedBy="placeholder-dialog-description"
    >
      <h2 id="placeholder-dialog-title" className="text-xl font-semibold leading-snug tracking-tight text-white">
        {gameTitle ? `“${gameTitle}”` : 'This game'} will not work properly
      </h2>
      <p id="placeholder-dialog-description" className="mt-3 text-sm leading-relaxed text-gray-300">
        This title is an unverified placeholder in the repository. It is missing depot manifests and decryption keys, so Steam will show a 0 B download size and fail with an invalid configuration error.
      </p>
      <div className="mt-7 flex justify-end gap-3">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          className="h-8 rounded-md px-3 text-[13px] font-normal text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="h-8 rounded-md border border-white/10 bg-white/[0.08] px-3.5 text-[13px] font-normal text-gray-200 transition-colors hover:bg-white/[0.14] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          Add anyway
        </button>
      </div>
    </DialogShell>
  );
};
