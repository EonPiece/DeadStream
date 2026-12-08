import { useCallback, useEffect, useMemo, useState } from 'react';
import { isValidGameId } from '../lib/gameIds';
import { loadFavoriteGameIds, loadHiddenLuaAppIds, loadLibraryGameIds } from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

const PROFILES_KEY = 'deadstream:profiles-v1';
const ACTIVE_PROFILE_KEY = 'deadstream:active-profile-v1';
const AVATAR_THEMES = ['blue-purple', 'emerald-teal', 'orange-red', 'indigo-cyan'];

const normalizeIdList = (value) => Array.isArray(value)
  ? [...new Set(value.map(Number).filter(isValidGameId))]
  : [];

const normalizeProfile = (profile) => {
  if (!profile || typeof profile.id !== 'string' || !profile.id.trim()) return null;
  const name = typeof profile.name === 'string' ? profile.name.trim().slice(0, 32) : '';
  if (!name) return null;
  return {
    id: profile.id,
    name,
    avatar: typeof profile.avatar === 'string' && profile.avatar.startsWith('data:image/') && profile.avatar.length <= 100_000 ? profile.avatar : null,
    avatarTheme: AVATAR_THEMES.includes(profile.avatarTheme) ? profile.avatarTheme : 'blue-purple',
    libraryGameIds: normalizeIdList(profile.libraryGameIds),
    favoriteGameIds: normalizeIdList(profile.favoriteGameIds),
    hiddenGameIds: normalizeIdList(profile.hiddenGameIds),
    showInstalledGames: profile.showInstalledGames !== false,
  };
};

const loadProfileState = () => {
  let profiles = [];
  try {
    const saved = JSON.parse(window.localStorage.getItem(PROFILES_KEY) || 'null');
    if (Array.isArray(saved)) profiles = saved.map(normalizeProfile).filter(Boolean);
  } catch { /* Migrate the existing local library below. */ }

  if (!profiles.length) {
    let showInstalledGames = true;
    try {
      const savedDefault = window.localStorage.getItem('deadstream:show-installed-games');
      if (savedDefault !== null) showInstalledGames = savedDefault === 'true';
    } catch { /* Use the default enabled state. */ }
    profiles = [{
      id: 'default',
      name: 'Default',
      avatar: null,
      avatarTheme: 'blue-purple',
      libraryGameIds: [...loadLibraryGameIds()],
      favoriteGameIds: [...loadFavoriteGameIds()],
      hiddenGameIds: [...loadHiddenLuaAppIds()],
      showInstalledGames,
    }];
  }

  let activeProfileId = profiles[0].id;
  try {
    const savedId = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
    if (profiles.some((profile) => profile.id === savedId)) activeProfileId = savedId;
  } catch { /* Select the first saved profile. */ }

  return { profiles, activeProfileId };
};

const updateProfileValue = (state, field, update) => {
  const currentProfile = state.profiles.find((profile) => profile.id === state.activeProfileId);
  if (!currentProfile) return state;
  const currentValue = field.endsWith('GameIds') ? new Set(currentProfile[field]) : currentProfile[field];
  const nextValue = typeof update === 'function' ? update(currentValue) : update;
  const storedValue = nextValue instanceof Set ? [...nextValue] : nextValue;
  return {
    ...state,
    profiles: state.profiles.map((profile) => profile.id === state.activeProfileId
      ? { ...profile, [field]: storedValue }
      : profile),
  };
};

const createProfileId = () => (globalThis.crypto?.randomUUID?.() || `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

export const useProfiles = () => {
  const [profileState, setProfileState] = useState(loadProfileState);
  const activeProfile = profileState.profiles.find((profile) => profile.id === profileState.activeProfileId) || profileState.profiles[0];
  const libraryGameIdsKey = (activeProfile?.libraryGameIds || []).join(',');
  const favoriteGameIdsKey = (activeProfile?.favoriteGameIds || []).join(',');
  const hiddenGameIdsKey = (activeProfile?.hiddenGameIds || []).join(',');

  const libraryGameIds = useMemo(() => new Set(activeProfile?.libraryGameIds || []), [libraryGameIdsKey]);
  const favoriteGameIds = useMemo(() => new Set(activeProfile?.favoriteGameIds || []), [favoriteGameIdsKey]);
  const hiddenGameIds = useMemo(() => new Set(activeProfile?.hiddenGameIds || []), [hiddenGameIdsKey]);

  const setLibraryGameIds = useCallback((update) => {
    setProfileState((state) => updateProfileValue(state, 'libraryGameIds', update));
  }, []);
  const setFavoriteGameIds = useCallback((update) => {
    setProfileState((state) => updateProfileValue(state, 'favoriteGameIds', update));
  }, []);
  const setHiddenGameIds = useCallback((update) => {
    setProfileState((state) => updateProfileValue(state, 'hiddenGameIds', update));
  }, []);
  const setShowInstalledGames = useCallback((update) => {
    setProfileState((state) => updateProfileValue(state, 'showInstalledGames', update));
  }, []);

  const selectProfile = useCallback((profileId) => {
    setProfileState((state) => state.profiles.some((profile) => profile.id === profileId)
      ? { ...state, activeProfileId: profileId }
      : state);
  }, []);

  const deleteActiveProfile = useCallback(() => {
    setProfileState((state) => {
      if (state.profiles.length <= 1) return state;
      const activeIndex = state.profiles.findIndex((profile) => profile.id === state.activeProfileId);
      const profiles = state.profiles.filter((profile) => profile.id !== state.activeProfileId);
      const nextProfile = profiles[Math.min(Math.max(activeIndex, 0), profiles.length - 1)];
      return { profiles, activeProfileId: nextProfile.id };
    });
  }, []);

  const updateActiveProfile = useCallback((changes) => {
    setProfileState((state) => ({
      ...state,
      profiles: state.profiles.map((profile) => {
        if (profile.id !== state.activeProfileId) return profile;
        const next = { ...profile };
        if (typeof changes?.name === 'string') {
          const name = changes.name.trim().slice(0, 32);
          if (name) next.name = name;
        }
        if (changes?.avatar === null || (typeof changes?.avatar === 'string' && changes.avatar.startsWith('data:image/') && changes.avatar.length <= 100_000)) {
          next.avatar = changes.avatar;
        }
        return next;
      }),
    }));
  }, []);

  const createProfile = useCallback(({ name, showInstalledGames, avatar }) => {
    const cleanName = String(name || '').trim().slice(0, 32);
    if (!cleanName) throw new Error('Enter a name for this profile.');
    const profile = {
      id: createProfileId(),
      name: cleanName,
      avatar: typeof avatar === 'string' && avatar.startsWith('data:image/') && avatar.length <= 100_000 ? avatar : null,
      avatarTheme: AVATAR_THEMES[profileState.profiles.length % AVATAR_THEMES.length],
      libraryGameIds: [],
      favoriteGameIds: [],
      hiddenGameIds: [],
      showInstalledGames: Boolean(showInstalledGames),
    };
    setProfileState((state) => ({
      profiles: [...state.profiles, profile],
      activeProfileId: profile.id,
    }));
    return profile;
  }, [profileState.profiles.length]);

  useEffect(() => {
    const currentProfile = profileState.profiles.find((profile) => profile.id === profileState.activeProfileId);
    try {
      const entries = [
        [PROFILES_KEY, JSON.stringify(profileState.profiles)],
        [ACTIVE_PROFILE_KEY, profileState.activeProfileId],
      ];
      if (currentProfile) {
        // Keep these legacy values in sync so older builds can still migrate the active profile.
        entries.push(
          ['deadstream:library', JSON.stringify(currentProfile.libraryGameIds)],
          ['deadstream:favorites', JSON.stringify(currentProfile.favoriteGameIds)],
          ['deadstream:hidden-lua-apps', JSON.stringify(currentProfile.hiddenGameIds)],
          ['deadstream:show-installed-games', String(currentProfile.showInstalledGames)],
        );
      }
      for (const [k, v] of entries) {
        if (window.localStorage.getItem(k) !== v) {
          setStorageItem(k, v);
        }
      }
    } catch { /* Keep profiles available in memory if local storage is unavailable. */ }
  }, [profileState]);

  return {
    profiles: profileState.profiles,
    activeProfile,
    activeProfileId: profileState.activeProfileId,
    createProfile,
    deleteActiveProfile,
    favoriteGameIds,
    hiddenGameIds,
    libraryGameIds,
    selectProfile,
    setFavoriteGameIds,
    setHiddenGameIds,
    setLibraryGameIds,
    setShowInstalledGames,
    updateActiveProfile,
    showInstalledGames: activeProfile?.showInstalledGames !== false,
  };
};
