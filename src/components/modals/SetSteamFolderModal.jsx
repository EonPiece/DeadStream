import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X, LoaderCircle, FolderOpen } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';

export const SetSteamFolderModal = ({ defaultPath, onSave, onClose }) => {
  const [folderPath, setFolderPath] = useState(defaultPath || '');
  const [error, setError] = useState('');
  const [isValidating, setIsValidating] = useState(false);

  const handleBrowse = async () => {
    try {
      const selected = await invoke('pick_steam_folder');
      if (selected) {
        setFolderPath(selected);
        setError('');
      }
    } catch (err) {
      console.error('Failed to pick folder:', err);
    }
  };

  const handleAutoDetect = async () => {
    try {
      const detected = await invoke('detect_steam_folder');
      if (detected) {
        setFolderPath(detected);
        setError('');
      }
    } catch {
      setError('Could not auto-detect Steam folder on this PC. Please select it manually.');
    }
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!folderPath.trim()) {
      setError('Please enter or select a Steam directory.');
      return;
    }
    setIsValidating(true);
    setError('');
    try {
      const valid = await invoke('validate_steam_folder', { path: folderPath.trim() });
      await invoke('set_steam_folder_registry', { path: valid }).catch(() => {});
      await onSave(valid);
    } catch (err) {
      setError(String(err?.message || err || 'Invalid Steam installation folder (must contain steamapps and steam.exe).'));
    } finally {
      setIsValidating(false);
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose && !isValidating) {
          onClose();
        }
      }}
    >
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/70 backdrop-blur-sm" />
      <div className="frosted-menu-surface relative z-10 w-full max-w-lg rounded-xl border border-white/10 bg-[#2F3030] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-white">Set Steam Directory</h2>
            <p className="mt-1 text-xs text-gray-400">
              DeadStream needs your Steam installation directory to place game configuration and manifest files.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-gray-300 mb-1.5">
              Steam Directory Path
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={folderPath}
                onChange={(e) => { setFolderPath(e.target.value); setError(''); }}
                placeholder="C:\Program Files (x86)\Steam"
                spellCheck="false"
                className="h-9 w-full rounded-md border border-white/10 bg-[#2b2b2b] px-3 text-xs text-gray-100 outline-none transition-colors hover:border-white/20 focus-visible:ring-2 focus-visible:ring-white/60"
              />
              <button
                type="button"
                onClick={handleBrowse}
                className="inline-flex h-9 flex-shrink-0 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.08] px-3 text-xs font-medium text-gray-200 transition-colors hover:bg-white/[0.14] hover:text-white"
              >
                <FolderOpen size={14} />
                <span>Browse</span>
              </button>
              <button
                type="button"
                onClick={handleAutoDetect}
                className="inline-flex h-9 flex-shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.08] px-3 text-xs font-medium text-gray-200 transition-colors hover:bg-white/[0.14] hover:text-white"
              >
                Detect
              </button>
            </div>
            {error && (
              <p className="mt-2 text-xs text-red-400">{error}</p>
            )}
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-white/10 px-4 py-2 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isValidating}
              className="inline-flex items-center gap-1.5 rounded-md bg-white/[0.15] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/[0.22] disabled:cursor-wait disabled:opacity-50"
            >
              {isValidating ? <LoaderCircle size={14} className="animate-spin" /> : null}
              <span>Save &amp; Continue</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
