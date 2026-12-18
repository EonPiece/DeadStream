import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Checkbox } from '../ui/Checkbox';
import { DialogShell } from './DialogShell';

export const GameBypassDialog = ({
  open,
  game,
  bypassType = 'community',
  onCancel,
  onApply,
  onLaunchWithoutBypass,
  applying = false,
  error = '',
}) => {
  const [preferByDefault, setPreferByDefault] = useState(false);
  const [nickname, setNickname] = useState('DeadStream Player');
  const [progress, setProgress] = useState(null);

  const isGoldberg = bypassType === 'goldberg';

  useEffect(() => {
    if (open) {
      let savedPref = false;
      try {
        savedPref = window.localStorage.getItem('deadstream:prefer-auto-bypass') === 'true';
      } catch {}
      setPreferByDefault(savedPref);
      setNickname('DeadStream Player');
      setProgress(null);
    }
  }, [open, game?.appId]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    let unlisten;
    if (window.__TAURI_INTERNALS__) {
      listen('game-bypass-progress', (event) => {
        if (!active) return;
        const payload = event?.payload;
        if (payload && (!payload.appId || Number(payload.appId) === Number(game?.appId))) {
          setProgress(payload);
        }
      })
        .then((fn) => {
          if (active) {
            unlisten = fn;
          } else if (typeof fn === 'function') {
            fn();
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, [open, game?.appId]);

  if (!open) return null;

  return (
    <DialogShell
      open={open}
      onDismiss={applying ? undefined : onCancel}
      labelledBy="bypass-dialog-title"
      className="w-full max-w-lg overflow-hidden rounded-xl border border-white/10 bg-[#2F3030] p-7 shadow-2xl"
    >
      <div id="bypass-view" className="flex flex-col h-full animate-fade-in">
          {/* Header */}
          <div className="mb-5">
            <h2 id="bypass-dialog-title" className="text-xl font-semibold text-white tracking-tight mb-1.5">
              {isGoldberg ? 'Apply Goldberg Bypass' : 'Available Game Bypass'}
            </h2>
            <p className="text-gray-300 text-sm leading-relaxed">
              {isGoldberg ? (
                <>
                  Universal Steam emulator hooks can be deployed for{' '}
                  <span className="text-white font-medium">{game?.name || game?.title || 'this game'}</span>.
                  This enables offline play and LAN co-op without requiring third-party Steam accounts or community patches.
                </>
              ) : (
                <>
                  A game bypass is available for{' '}
                  <span className="text-white font-medium">{game?.name || game?.title || 'this game'}</span>. Would you like to download and deploy it now?
                </>
              )}
            </p>
          </div>

          {/* Info Banner */}
          {isGoldberg ? (
            <div className="bg-sky-500/10 border border-sky-500/20 rounded-lg p-3 mb-5">
              <p className="text-sky-300/90 text-xs leading-relaxed">
                <span className="font-semibold text-sky-300">Features:</span> Offline DRM emulation, LAN co-op support, unlocked DLCs, and isolated save files.
              </p>
            </div>
          ) : (
            <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-3 mb-5">
              <p className="text-amber-300/90 text-xs leading-relaxed">
                <span className="font-semibold text-amber-300">Note:</span> Running without applying the bypass may result in Steam DRM errors or the game being unplayable.
              </p>
            </div>
          )}

          {/* Goldberg Nickname Input */}
          {isGoldberg && !applying && (
            <div className="mb-5 rounded-lg border border-white/[0.07] bg-black/25 p-3.5">
              <label htmlFor="goldberg-dialog-nickname" className="block text-xs font-medium text-gray-300 mb-1.5">
                In-Game Nickname (LAN Co-op)
              </label>
              <input
                id="goldberg-dialog-nickname"
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                disabled={applying}
                placeholder="DeadStream Player"
                className="h-8 w-full rounded-md border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-white placeholder-gray-500 outline-none transition-colors focus:border-white/30"
              />
              <p className="mt-1 text-[11px] text-gray-400">
                Saved to <span className="font-mono text-gray-300">steam_settings/steam_user_name.txt</span> in the game folder.
              </p>
            </div>
          )}

          {/* Real-time Progress Bar when Applying */}
          {applying ? (
            <div className="mb-6 rounded-lg bg-black/40 border border-white/[0.08] p-4 transition-all">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="text-gray-200 font-medium truncate max-w-[80%]">
                  {progress?.message || 'Connecting & preparing bypass files…'}
                </span>
                <span className="text-gray-400 font-mono">
                  {progress?.percent != null ? `${progress.percent}%` : ''}
                </span>
              </div>
              <div className="h-1.5 w-full bg-white/[0.08] rounded-full overflow-hidden">
                <div
                  className="h-full bg-white transition-all duration-150"
                  style={{ width: `${progress?.percent || (progress?.phase === 'extracting' ? 100 : 8)}%` }}
                />
              </div>
              {progress?.totalFiles > 1 && (
                <div className="mt-2 text-[11px] text-gray-400 flex justify-between">
                  <span>Part {progress.currentFile || 1} of {progress.totalFiles}</span>
                  {progress?.fileBytesDownloaded > 0 && progress?.fileBytesTotal > 0 && (
                    <span>
                      {(progress.fileBytesDownloaded / 1024 / 1024).toFixed(1)} MB / {(progress.fileBytesTotal / 1024 / 1024).toFixed(1)} MB
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Default Preference Checkbox */
            <label className="flex items-center gap-3 mb-6 cursor-pointer group select-none">
              <Checkbox
                checked={preferByDefault}
                onChange={setPreferByDefault}
                disabled={applying}
                size="sm"
              />
              <span className="text-sm text-gray-300 group-hover:text-white transition-colors">
                Apply game bypasses automatically by default
              </span>
            </label>
          )}

          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-red-500/30 bg-red-500/15 p-3 text-xs text-red-300">
              {error}
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-between gap-3 mt-auto pt-2">
            <div>
              {onLaunchWithoutBypass && !applying && (
                <button
                  type="button"
                  onClick={onLaunchWithoutBypass}
                  className="text-xs text-gray-400 hover:text-gray-200 underline transition-colors px-1"
                >
                  Launch anyway without bypass
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onCancel}
                disabled={applying}
                className="text-gray-400 hover:text-white text-sm font-medium transition-colors px-3 py-1.5 rounded disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => onApply?.(preferByDefault, isGoldberg ? (nickname.trim() || 'DeadStream Player') : null)}
                disabled={applying}
                className="bg-white text-black hover:bg-gray-100 active:scale-95 text-sm font-normal py-1.5 px-5 rounded-lg transition-all shadow-sm disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2 min-w-[90px]"
              >
                {applying ? (
                  <>
                    <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-black border-r-transparent" />
                    <span>Deploying…</span>
                  </>
                ) : isGoldberg ? (
                  'Apply & Launch'
                ) : (
                  'Apply Bypass'
                )}
              </button>
            </div>
          </div>
        </div>
      </DialogShell>
  );
};
