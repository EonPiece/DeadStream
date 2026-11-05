import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { DialogShell } from '../modals/DialogShell';
import { imageFileToAvatarDataUrl } from '../../lib/avatar';

export const CreateProfileDialog = ({ open, onDismiss, onCreate }) => {
  const [name, setName] = useState('');
  const [showInstalledGames, setShowInstalledGames] = useState(true);
  const [error, setError] = useState('');
  const [avatar, setAvatar] = useState(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setShowInstalledGames(true);
    setError('');
    setAvatar(null);
  }, [open]);

  const submit = (event) => {
    event.preventDefault();
    if (!name.trim()) {
      setError('Enter a profile name to continue.');
      return;
    }
    try {
      onCreate({ name: name.trim(), showInstalledGames, avatar });
      onDismiss();
    } catch (createError) {
      setError(String(createError?.message || createError || 'Could not create this profile.'));
    }
  };

  const handleAvatarPick = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      setAvatar(await imageFileToAvatarDataUrl(file));
      setError('');
    } catch (avatarError) {
      setError(String(avatarError?.message || avatarError || 'Could not use that profile image.'));
    }
  };

  return (
    <DialogShell
      open={open}
      onDismiss={onDismiss}
      labelledBy="create-profile-title"
      describedBy="create-profile-description"
    >
      <form onSubmit={submit}>
        <h2 id="create-profile-title" className="text-xl font-semibold leading-snug tracking-tight text-white">Create profile</h2>
        <p id="create-profile-description" className="mt-2 text-sm leading-relaxed text-gray-300">
          Make a separate library and favorites list for this profile.
        </p>
        <div className="mt-5 flex flex-col items-center gap-3">
          <span className="grid h-20 w-20 flex-shrink-0 place-items-center overflow-hidden rounded-full bg-[#3b3d3e]">
            {avatar ? (
              <img src={avatar} alt="Profile avatar preview" className="h-full w-full object-cover" />
            ) : (
              <svg viewBox="0 0 24 24" className="h-[68%] w-[68%]" fill="none" aria-hidden="true">
                <circle cx="12" cy="8" r="4" fill="#aeb2b5" />
                <path d="M4.5 20c.35-3.55 3.4-6 7.5-6s7.15 2.45 7.5 6H4.5Z" fill="#aeb2b5" />
              </svg>
            )}
          </span>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:bg-white/10 hover:text-white focus-within:ring-2 focus-within:ring-white/50">
              Choose profile picture
              <input type="file" accept="image/*" onChange={handleAvatarPick} className="sr-only" aria-label="Choose profile picture" />
            </label>
            {avatar && <button type="button" onClick={() => setAvatar(null)} className="h-8 rounded-md px-2 text-xs text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-white">Remove</button>}
          </div>
        </div>
        <label htmlFor="profile-name" className="mt-5 block text-xs font-semibold text-gray-300">Profile name</label>
        <input
          id="profile-name"
          autoFocus
          maxLength={32}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="e.g. Family room"
          className="mt-2 h-10 w-full rounded-md border border-white/10 bg-[#202121] px-3 text-sm text-white outline-none transition-colors placeholder:text-gray-500 hover:border-white/20 focus:border-white/30 focus-visible:ring-2 focus-visible:ring-white/40"
        />
        <div className="mt-5 flex items-center justify-between gap-5">
          <div className="min-w-0">
            <h3 id="show-installed-games-label" className="text-sm font-medium text-gray-100">Show installed Steam games</h3>
            <p className="mt-1 text-xs leading-relaxed text-gray-400">Include games already installed through Steam in this profile’s library.</p>
          </div>
          <button
            type="button"
            role="checkbox"
            aria-checked={showInstalledGames}
            aria-labelledby="show-installed-games-label"
            onClick={() => setShowInstalledGames((enabled) => !enabled)}
            className={`grid h-6 w-6 flex-shrink-0 place-items-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${showInstalledGames ? 'border-white/50 text-white' : 'border-white/25 text-transparent hover:border-white/45'}`}
          >
            <Check size={15} strokeWidth={2.5} />
          </button>
        </div>
        {error && <p role="alert" className="mt-3 text-xs text-red-300">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onDismiss}
            className="h-8 rounded-md px-3 text-[13px] font-semibold text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >Cancel</button>
          <button
            type="submit"
            className="h-8 rounded-md bg-white px-3.5 text-[13px] font-semibold text-[#202020] transition-colors hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >Create profile</button>
        </div>
      </form>
    </DialogShell>
  );
};
