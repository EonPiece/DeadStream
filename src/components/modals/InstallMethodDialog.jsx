import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { DialogShell } from './DialogShell';

export const InstallMethodDialog = ({ game, onCancel }) => {
  const [error, setError] = useState('');
  const [openingSteam, setOpeningSteam] = useState(false);

  const openSteamInstall = async () => {
    if (!game || openingSteam) return;
    setOpeningSteam(true);
    setError('');
    try {
      await invoke('open_steam_install', { appId: Number(game.appId) });
      onCancel();
    } catch (cause) {
      setError(String(cause?.message || cause || 'Could not open Steam.'));
    } finally {
      setOpeningSteam(false);
    }
  };

  return (
    <DialogShell open={Boolean(game)} onDismiss={onCancel} labelledBy="install-method-title">
      <header className="mb-7 text-center">
        <h2 id="install-method-title" className="text-xl font-semibold tracking-tight text-white">Installing {game?.title}</h2>
        <p className="mt-1.5 text-sm text-gray-400">Choose your installation method</p>
      </header>
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={openSteamInstall} disabled={openingSteam} className="flex min-h-32 flex-col items-center justify-center gap-3 rounded-lg border border-white/5 p-5 transition-colors hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60">
          <span aria-hidden="true" className="text-3xl font-bold text-[#c6d4df]">S</span>
          <span className="text-sm font-medium text-white">{openingSteam ? 'Opening Steam…' : 'Steam'}</span>
        </button>
        <button type="button" disabled className="flex min-h-32 flex-col items-center justify-center gap-3 rounded-lg border border-white/5 p-5 text-gray-400 opacity-70" title="Other installation methods are not available yet">
          <span aria-hidden="true" className="text-3xl">▦</span>
          <span className="text-sm font-medium text-white">Others</span>
        </button>
      </div>
      {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
      <div className="mt-5 flex justify-center">
        <button type="button" onClick={onCancel} className="rounded px-3 py-1.5 text-sm font-medium text-gray-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">Cancel</button>
      </div>
    </DialogShell>
  );
};
