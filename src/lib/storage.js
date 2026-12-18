import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';

/**
 * Prefix filter to only backup DeadStream application data and preferences
 */
const IS_DEADSTREAM_KEY = (key) =>
  typeof key === 'string' &&
  (key.startsWith('deadstream:') || key.startsWith('deadsteam:') || key.startsWith('steam:'));

/**
 * Read all DeadStream localStorage entries as a key-value object
 */
export function getLocalDeadStreamEntries() {
  const entries = {};
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && IS_DEADSTREAM_KEY(key)) {
        entries[key] = window.localStorage.getItem(key) || '';
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return entries;
}

let pendingStorageTimer = null;
const pendingStorageQueue = new Map();
let storageHydrated = false;
let storageHydrationPromise = null;

export function isStorageHydrated() {
  return storageHydrated;
}

export function setLocalStorageMirrorOnly(key, value) {
  const keyStr = String(key);
  try {
    if (value === null || value === undefined || value === '') {
      window.localStorage.removeItem(keyStr);
    } else {
      window.localStorage.setItem(keyStr, String(value));
    }
  } catch {}
  pendingStorageQueue.delete(keyStr);
  emitPortableSyncChange([keyStr]);
}

/**
 * Asynchronously save a single key-value pair to the Rust file store (<app_data>/storage.json)
 * Updates localStorage synchronously for instant UI access and debounces disk persistence.
 */
const IS_PORTABLE_SYNC_KEY = (key) => {
  if (typeof key !== 'string' || !key.startsWith('deadstream:')) return false;
  return ![
    'deadstream:local-steam-library',
    'deadstream:steam-app-details',
    'deadstream:steam-artwork-links',
    'deadstream:artwork-image-paths',
    'deadstream:discord-rpc-game-icons',
    'deadstream:custom-steam-folder',
  ].some((prefix) => key.startsWith(prefix));
};

const emitPortableSyncChange = (keys) => {
  if (keys.some(IS_PORTABLE_SYNC_KEY)) {
    window.dispatchEvent(new CustomEvent('deadstream:portable-storage-changed'));
  }
};

export function setStorageItem(key, value) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {}

  if (window.__TAURI_INTERNALS__) {
    pendingStorageQueue.set(String(key), String(value));
    if (!pendingStorageTimer) {
      pendingStorageTimer = setTimeout(() => {
        pendingStorageTimer = null;
        if (pendingStorageQueue.size === 0) return;
        const entries = Object.fromEntries(pendingStorageQueue.entries());
        pendingStorageQueue.clear();
        invoke('set_persistent_storage_batch', { entries })
          .then(() => emitPortableSyncChange(Object.keys(entries)))
          .catch(() => {});
      }, 150);
    }
  }
}

/**
 * Remove an item from storage and update persistent store
 */
export function removeStorageItem(key) {
  const keyStr = String(key);
  try {
    window.localStorage.removeItem(keyStr);
  } catch {}

  if (window.__TAURI_INTERNALS__) {
    pendingStorageQueue.delete(keyStr);
    if (pendingStorageQueue.size === 0 && pendingStorageTimer) {
      clearTimeout(pendingStorageTimer);
      pendingStorageTimer = null;
    }
    const entries = getLocalDeadStreamEntries();
    invoke('save_persistent_storage', { entries })
      .then(() => emitPortableSyncChange([keyStr]))
      .catch(() => {});
  }
}

/**
 * Hydrate localStorage from Rust persistent file store if localStorage is empty or on startup
 */
export async function initStorageSync() {
  if (!window.__TAURI_INTERNALS__) {
    storageHydrated = true;
    return;
  }
  if (storageHydrationPromise) return storageHydrationPromise;
  storageHydrationPromise = (async () => {
    try {
    const persisted = await invoke('load_persistent_storage');
    if (persisted && typeof persisted === 'object') {
      for (const [key, rawVal] of Object.entries(persisted)) {
        let val = rawVal;
        if (typeof val === 'string' && val.includes('deadsteam-backend.unt1tletalks.workers.dev')) {
          val = val.replace(/deadsteam-backend\.unt1tletalks\.workers\.dev/g, 'deadstream-backend.unt1tletalks.workers.dev');
        }
        if (!window.localStorage.getItem(key) && val !== null && val !== undefined) {
          window.localStorage.setItem(key, String(val));
        }
        if (key.startsWith('deadsteam:')) {
          const migratedKey = key.replace('deadsteam:', 'deadstream:');
          if (!window.localStorage.getItem(migratedKey) && val !== null && val !== undefined) {
            window.localStorage.setItem(migratedKey, String(val));
          }
        }
      }
      const existingKeys = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k) existingKeys.push(k);
      }
      for (const k of existingKeys) {
        if (k.startsWith('deadsteam:')) {
          const migratedKey = k.replace('deadsteam:', 'deadstream:');
          let val = window.localStorage.getItem(k);
          if (val && typeof val === 'string' && val.includes('deadsteam-backend.unt1tletalks.workers.dev')) {
            val = val.replace(/deadsteam-backend\.unt1tletalks\.workers\.dev/g, 'deadstream-backend.unt1tletalks.workers.dev');
          }
          if (!window.localStorage.getItem(migratedKey)) {
            if (val !== null) window.localStorage.setItem(migratedKey, val);
          }
        } else if (k === 'deadstream:backend-api-url') {
          const val = window.localStorage.getItem(k);
          if (val && typeof val === 'string' && val.includes('deadsteam-backend.unt1tletalks.workers.dev')) {
            window.localStorage.setItem(k, val.replace(/deadsteam-backend\.unt1tletalks\.workers\.dev/g, 'deadstream-backend.unt1tletalks.workers.dev'));
          }
        }
      }
      // If we have items in localStorage that are not in persistent storage yet, flush them
      const current = getLocalDeadStreamEntries();
      if (Object.keys(current).length > 0) {
        await invoke('save_persistent_storage', { entries: { ...persisted, ...current } });
      }
    }
    } catch (err) {
      console.warn('Could not sync persistent storage:', err);
    } finally {
      storageHydrated = true;
    }
  })();
  return storageHydrationPromise;
}

/**
 * Flush all current localStorage entries to Rust file store
 */
export async function flushToPersistentStorage() {
  if (!window.__TAURI_INTERNALS__) return;
  try {
    if (pendingStorageTimer) {
      clearTimeout(pendingStorageTimer);
      pendingStorageTimer = null;
    }
    const queuedEntries = Object.fromEntries(pendingStorageQueue.entries());
    pendingStorageQueue.clear();
    const entries = { ...getLocalDeadStreamEntries(), ...queuedEntries };
    await invoke('save_persistent_storage', { entries });
  } catch (err) {
    console.error('Failed to flush storage to disk:', err);
  }
}

export async function reloadLocalStorageFromDisk() {
  if (!window.__TAURI_INTERNALS__) return;
  if (pendingStorageTimer) {
    clearTimeout(pendingStorageTimer);
    pendingStorageTimer = null;
  }
  pendingStorageQueue.clear();
  const persisted = await invoke('load_persistent_storage');
  const keysToRemove = [];
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i);
    if (k && IS_DEADSTREAM_KEY(k)) {
      keysToRemove.push(k);
    }
  }
  for (const k of keysToRemove) {
    window.localStorage.removeItem(k);
  }
  if (persisted && typeof persisted === 'object') {
    for (const [key, val] of Object.entries(persisted)) {
      if (val !== null && val !== undefined) {
        window.localStorage.setItem(key, String(val));
      }
    }
  }
}

/**
 * Safe WebView cache clearing:
 * 1. Flushes all DeadStream state to Rust file store on disk (<app_data>/storage.json)
 * 2. Clears webview browsing data
 * 3. Restores all DeadStream entries from the disk file store back into localStorage
 */
export async function safeClearWebviewCache() {
  if (!window.__TAURI_INTERNALS__) {
    throw new Error('WebView cache clearing is only available in the desktop app.');
  }

  // 1. Ensure everything is safely persisted to disk
  await flushToPersistentStorage();

  // 2. Clear webview browsing data
  let clearError = null;
  try {
    await getCurrentWebview().clearAllBrowsingData();
  } catch (error) {
    clearError = error;
  }

  // 3. Restore all data from the disk file store
  try {
    const persisted = await invoke('load_persistent_storage');
    if (persisted && typeof persisted === 'object') {
      for (const [key, val] of Object.entries(persisted)) {
        window.localStorage.setItem(key, String(val));
      }
    }
  } catch (restoreErr) {
    if (!clearError) clearError = restoreErr;
  }

  if (clearError) throw clearError;
  return 'WebView cache cleared. DeadStream settings and library data were safely preserved.';
}
