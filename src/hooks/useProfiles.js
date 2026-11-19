import { useCallback, useEffect, useMemo, useState } from 'react';
import { isValidGameId } from '../lib/gameIds';
import { loadFavoriteGameIds, loadHiddenLuaAppIds, loadLibraryGameIds } from '../lib/preferences';

const PROFILES_KEY = 'deadsteam:profiles-v1';
const ACTIVE_PROFILE_KEY = 'deadsteam:active-profile-v1';
const ONBOARDING_KEY = 'deadsteam:onboarding-completed-v1';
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
  let hasExistingProfiles = false;
  try {
    const saved = JSON.parse(window.localStorage.getItem(PROFILES_KEY) || 'null');
    if (Array.isArray(saved) && saved.length > 0) {
      profiles = saved.map(normalizeProfile).filter(Boolean);
      if (profiles.length > 0) hasExistingProfiles = true;
    }
  } catch { /* Migrate the existing local library below. */ }

  const onboardingDone = window.localStorage.getItem(ONBOARDING_KEY) === 'true';
  const needsOnboarding = !hasExistingProfiles && !onboardingDone;

  if (!profiles.length) {
    let showInstalledGames = true;
    try {
      const savedDefault = window.localStorage.getItem('deadsteam:show-installed-games');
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

  return { profiles, activeProfileId, needsOnboarding };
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
  const libraryGameIds = useMemo(() => new Set(activeProfile?.libraryGameIds || []), [activeProfile]);
  const favoriteGameIds = useMemo(() => new Set(activeProfile?.favoriteGameIds || []), [activeProfile]);
  const hiddenGameIds = useMemo(() => new Set(activeProfile?.hiddenGameIds || []), [activeProfile]);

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

  const finishOnboarding = useCallback(({ name, showInstalledGames, avatar }) => {
    const cleanName = String(name || '').trim().slice(0, 32) || 'Default';
    const defaultProfile = {
      id: 'default',
      name: cleanName,
      avatar: typeof avatar === 'string' && avatar.startsWith('data:image/') && avatar.length <= 100_000 ? avatar : null,
      avatarTheme: 'blue-purple',
      libraryGameIds: [...loadLibraryGameIds()],
      favoriteGameIds: [...loadFavoriteGameIds()],
      hiddenGameIds: [...loadHiddenLuaAppIds()],
      showInstalledGames: Boolean(showInstalledGames),
    };

    setProfileState((state) => ({
      ...state,
      profiles: [defaultProfile],
      activeProfileId: 'default',
      needsOnboarding: false,
    }));

    try {
      window.localStorage.setItem(PROFILES_KEY, JSON.stringify([defaultProfile]));
      window.localStorage.setItem(ACTIVE_PROFILE_KEY, 'default');
      window.localStorage.setItem(ONBOARDING_KEY, 'true');
      window.localStorage.setItem('deadsteam:show-installed-games', String(showInstalledGames));
    } catch (e) {
      console.warn('Could not save onboarding profile:', e);
    }
  }, []);

  useEffect(() => {
    if (profileState.needsOnboarding) return;
    const currentProfile = profileState.profiles.find((profile) => profile.id === profileState.activeProfileId);
    try {
      window.localStorage.setItem(PROFILES_KEY, JSON.stringify(profileState.profiles));
      window.localStorage.setItem(ACTIVE_PROFILE_KEY, profileState.activeProfileId);
      if (currentProfile) {
        // Keep these legacy values in sync so older builds can still migrate the active profile.
        window.localStorage.setItem('deadsteam:library', JSON.stringify(currentProfile.libraryGameIds));
        window.localStorage.setItem('deadsteam:favorites', JSON.stringify(currentProfile.favoriteGameIds));
        window.localStorage.setItem('deadsteam:hidden-lua-apps', JSON.stringify(currentProfile.hiddenGameIds));
        window.localStorage.setItem('deadsteam:show-installed-games', String(currentProfile.showInstalledGames));
      }
    } catch { /* Keep profiles available in memory if local storage is unavailable. */ }
  }, [profileState]);

  return {
    profiles: profileState.profiles,
    activeProfile,
    activeProfileId: profileState.activeProfileId,
    needsOnboarding: Boolean(profileState.needsOnboarding),
    finishOnboarding,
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
