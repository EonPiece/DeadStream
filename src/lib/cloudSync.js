import { invoke } from '@tauri-apps/api/core';

let profileSyncTimer = null;
let profileSyncInFlight = false;

export function scheduleProfileCloudSync(delayMs = 12_000) {
  if (!window.__TAURI_INTERNALS__) return;
  if (profileSyncTimer) {
    window.clearTimeout(profileSyncTimer);
  }
  profileSyncTimer = window.setTimeout(async () => {
    profileSyncTimer = null;
    if (profileSyncInFlight) return;
    profileSyncInFlight = true;
    try {
      await invoke('sync_profile_to_drive', { force: false });
    } catch {
      // Background sync is best-effort when offline
    } finally {
      profileSyncInFlight = false;
    }
  }, delayMs);
}

export function initCloudProfileAutoSync() {
  if (typeof window === 'undefined') return () => {};
  const handleChange = () => scheduleProfileCloudSync();
  window.addEventListener('deadstream:portable-storage-changed', handleChange);
  return () => {
    window.removeEventListener('deadstream:portable-storage-changed', handleChange);
    if (profileSyncTimer) {
      window.clearTimeout(profileSyncTimer);
      profileSyncTimer = null;
    }
  };
}
