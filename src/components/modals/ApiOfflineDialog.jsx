import { DialogShell } from './DialogShell';

export const ApiOfflineDialog = ({ open, onDismiss }) => {
  return (
    <DialogShell
      open={open}
      onDismiss={onDismiss}
      labelledBy="api-offline-title"
      describedBy="api-offline-description"
    >
      <h2 id="api-offline-title" className="text-xl font-semibold leading-snug tracking-tight text-white">
        API is offline
      </h2>
      <p id="api-offline-description" className="mt-3 text-sm leading-relaxed text-gray-300">
        DeadStream can’t reach the API right now. We’re working to fix it. You can keep using the app, but online features may be unavailable.
      </p>
      <div className="mt-7 flex justify-end">
        <button
          type="button"
          autoFocus
          onClick={onDismiss}
          className="h-8 rounded-md bg-white px-4 text-[13px] font-semibold text-[#202020] transition-colors hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          Okay
        </button>
      </div>
    </DialogShell>
  );
};
