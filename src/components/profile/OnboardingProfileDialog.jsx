import { useEffect, useState } from 'react';
import { Camera, Check, Minus, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DialogShell } from '../modals/DialogShell';
import { imageFileToAvatarDataUrl } from '../../lib/avatar';

export const OnboardingProfileDialog = ({ open, onFinish }) => {
  const [name, setName] = useState('');
  const [showInstalledGames, setShowInstalledGames] = useState(true);
  const [avatar, setAvatar] = useState(null);
  const [error, setError] = useState('');

  // Auto-detect pending installer preference for showInstalledGames if available
  useEffect(() => {
    if (window.__TAURI_INTERNALS__) {
      invoke('take_pending_show_installed_games')
        .then((res) => {
          if (typeof res === 'boolean') {
            setShowInstalledGames(res);
          }
        })
        .catch(() => {});
    }
  }, []);

  const handleAvatarPick = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await imageFileToAvatarDataUrl(file);
      setAvatar(dataUrl);
      setError('');
    } catch (avatarError) {
      setError(String(avatarError?.message || avatarError || 'Could not use that profile image.'));
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Please enter a name for your default profile.');
      return;
    }
    try {
      onFinish({
        name: cleanName,
        avatar,
        showInstalledGames,
      });
    } catch (err) {
      setError(String(err?.message || err || 'Failed to create profile.'));
    }
  };

  if (!open) return null;

  return (
    <DialogShell
      open={open}
      labelledBy="onboarding-profile-title"
      describedBy="onboarding-profile-desc"
      className="w-full max-w-[450px] rounded-2xl border border-white/10 bg-[#202121] p-7 sm:p-8 shadow-2xl shadow-black/80 flex flex-col items-center text-center animate-in zoom-in-95 duration-200"
    >
      {/* Top Window Bar Controls */}
      <div className="fixed top-0 right-0 z-[110] flex items-center">
        <button
          type="button"
          onClick={() => {
            if (window.__TAURI_INTERNALS__) getCurrentWindow().minimize();
          }}
          className="w-12 h-10 flex items-center justify-center text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
          aria-label="Minimize"
        >
          <Minus size={16} strokeWidth={2} />
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.__TAURI_INTERNALS__) getCurrentWindow().close();
          }}
          className="w-12 h-10 flex items-center justify-center text-gray-400 hover:text-white hover:bg-red-500 transition-colors"
          aria-label="Close"
        >
          <X size={16} strokeWidth={2} />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="w-full flex flex-col items-center">
        {/* DeadSteam Emblem */}
        <img
          src="/deadsteam-logo.png"
          alt="DeadSteam"
          className="w-14 h-14 object-contain mb-3 drop-shadow-md select-none pointer-events-none"
        />

        {/* Title & Description */}
        <h2 id="onboarding-profile-title" className="text-2xl font-bold tracking-tight text-white leading-tight">
          Welcome to DeadSteam
        </h2>
        <p id="onboarding-profile-desc" className="mt-1.5 text-xs leading-relaxed text-gray-400 max-w-sm">
          Set up your default profile to organize your game collection, track playtime, and customize your experience.
        </p>

        {/* Avatar Picker */}
        <div className="mt-5 flex flex-col items-center gap-2.5">
          <div className="w-20 h-20 rounded-full bg-[#2a2c2c] border-2 border-white/10 overflow-hidden shadow-inner flex items-center justify-center relative">
            {avatar ? (
              <img src={avatar} alt="Profile preview" className="w-full h-full object-cover" />
            ) : (
              <svg viewBox="0 0 24 24" className="h-[68%] w-[68%]" fill="none" aria-hidden="true">
                <circle cx="12" cy="8" r="4" fill="#aeb2b5" />
                <path d="M4.5 20c.35-3.55 3.4-6 7.5-6s7.15 2.45 7.5 6H4.5Z" fill="#aeb2b5" />
              </svg>
            )}
          </div>

          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-xs font-medium text-gray-200 hover:text-white cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-white/40">
              <Camera size={13} />
              <span>Choose photo</span>
              <input
                type="file"
                accept="image/*"
                onChange={handleAvatarPick}
                className="sr-only"
                aria-label="Upload profile avatar"
              />
            </label>
            {avatar && (
              <button
                type="button"
                onClick={() => setAvatar(null)}
                className="text-[11px] text-gray-400 hover:text-white px-2 py-1 rounded transition-colors"
              >
                Remove
              </button>
            )}
          </div>
        </div>

        {/* Profile Name Input */}
        <div className="w-full mt-4 text-left">
          <label htmlFor="onboarding-profile-name" className="block text-xs font-semibold text-gray-300">
            Profile name
          </label>
          <input
            id="onboarding-profile-name"
            autoFocus
            maxLength={32}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError('');
            }}
            placeholder="e.g. Alex, Player 1, Living Room"
            className="mt-1.5 w-full h-10 rounded-lg border border-white/10 bg-[#161717] px-3.5 text-sm text-white placeholder-gray-500 outline-none transition-colors hover:border-white/20 focus:border-white/30 focus:ring-1 focus:ring-white/30"
          />
        </div>

        {/* Show Installed Steam Games Toggle Card */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => setShowInstalledGames((prev) => !prev)}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              setShowInstalledGames((prev) => !prev);
            }
          }}
          className="mt-4 w-full flex items-center justify-between gap-4 p-3.5 rounded-xl border border-white/10 bg-[#171818] text-left transition-colors hover:border-white/20 cursor-pointer select-none"
        >
          <div className="min-w-0 pr-1">
            <h3 className="text-xs font-semibold text-gray-200">Show installed Steam games</h3>
            <p className="mt-0.5 text-[11px] leading-relaxed text-gray-400">
              Include games already installed through Steam in this default profile’s library.
            </p>
          </div>
          <div
            role="checkbox"
            aria-checked={showInstalledGames}
            className={`w-5 h-5 rounded flex-shrink-0 flex items-center justify-center transition-colors ${
              showInstalledGames
                ? 'bg-white text-black shadow-sm'
                : 'border border-white/25 bg-transparent text-transparent'
            }`}
          >
            <Check size={14} strokeWidth={3} />
          </div>
        </div>

        {/* Error Notification */}
        {error && (
          <div className="mt-3 w-full text-xs text-rose-300 bg-rose-500/15 border border-rose-500/30 px-3 py-2 rounded-lg text-left">
            {error}
          </div>
        )}

        {/* Submit Action */}
        <button
          type="submit"
          className="w-full mt-6 py-2.5 rounded-lg bg-white hover:bg-gray-200 active:scale-[0.99] text-black font-semibold text-sm transition-all shadow-md"
        >
          Create Default Profile
        </button>
      </form>
    </DialogShell>
  );
};
