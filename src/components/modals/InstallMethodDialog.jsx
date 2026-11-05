import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { DialogShell } from './DialogShell';
import SteamIcon from '../../../steam-svgrepo-com.svg';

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
      <header className="mb-5 text-center">
        <h2 id="install-method-title" className="text-xl font-semibold tracking-tight text-white">Installing {game?.title}</h2>
        <p className="mt-1.5 text-sm text-gray-400">Choose your installation method</p>
      </header>
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={openSteamInstall} disabled={openingSteam} className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-lg border border-transparent p-4 transition-colors hover:border-white/10 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60">
          <img src={SteamIcon} alt="" aria-hidden="true" className="h-11 w-11 object-contain opacity-90" />
          <span className="text-sm font-medium text-white">{openingSteam ? 'Opening Steam…' : 'Steam'}</span>
        </button>
        <button type="button" disabled className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-lg border border-transparent p-4 text-gray-400 opacity-70 transition-colors hover:border-white/10 hover:bg-white/[0.06]" title="Other installation methods are not available yet">
          <svg aria-hidden="true" className="h-10 w-10" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
          </svg>
          <span className="text-sm font-medium text-white">Others</span>
        </button>
      </div>
      {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
      <div className="mt-4 flex justify-center">
        <button type="button" onClick={onCancel} className="rounded px-3 py-1.5 text-sm font-medium text-gray-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">Cancel</button>
      </div>
    </DialogShell>
  );
};
