import { invoke } from '@tauri-apps/api/core';
import { flushToPersistentStorage, isStorageHydrated } from './storage';

let profileSyncTimer = null;
let profileSyncInFlight = false;
let profileSyncPendingAfterFlight = false;

async function runProfileCloudSync() {
  if (!window.__TAURI_INTERNALS__) return;
  if (profileSyncInFlight) {
    profileSyncPendingAfterFlight = true;
    return;
  }
  profileSyncInFlight = true;
  try {
    await flushToPersistentStorage();
    await invoke('sync_profile_to_drive', { force: false });
  } catch {
    // Background sync is best-effort when offline
  } finally {
    profileSyncInFlight = false;
    if (profileSyncPendingAfterFlight) {
      profileSyncPendingAfterFlight = false;
      scheduleProfileCloudSync(2_000);
    }
  }
}

export function cancelPendingProfileCloudSync() {
  if (profileSyncTimer) {
    window.clearTimeout(profileSyncTimer);
    profileSyncTimer = null;
  }
  profileSyncPendingAfterFlight = false;
}

export async function flushProfileCloudSync() {
  if (!window.__TAURI_INTERNALS__) return;
  if (profileSyncTimer) {
    window.clearTimeout(profileSyncTimer);
    profileSyncTimer = null;
    await runProfileCloudSync();
  }
}

export function scheduleProfileCloudSync(delayMs = 12_000) {
  if (!window.__TAURI_INTERNALS__) return;
  if (profileSyncTimer) {
    window.clearTimeout(profileSyncTimer);
  }
  profileSyncTimer = window.setTimeout(() => {
    profileSyncTimer = null;
    void runProfileCloudSync();
  }, delayMs);
}

export function initCloudProfileAutoSync() {
  if (typeof window === 'undefined') return () => {};
  const handleChange = () => {
    if (!isStorageHydrated()) return;
    scheduleProfileCloudSync();
  };
  window.addEventListener('deadstream:portable-storage-changed', handleChange);
  return () => {
    window.removeEventListener('deadstream:portable-storage-changed', handleChange);
    cancelPendingProfileCloudSync();
  };
}
