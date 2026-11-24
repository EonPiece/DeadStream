import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';

/**
 * Prefix filter to only backup DeadSteam application data and preferences
 */
const IS_DEADSTEAM_KEY = (key) =>
  typeof key === 'string' &&
  (key.startsWith('deadsteam:') || key.startsWith('steam:'));

/**
 * Read all DeadSteam localStorage entries as a key-value object
 */
export function getLocalDeadSteamEntries() {
  const entries = {};
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && IS_DEADSTEAM_KEY(key)) {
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

/**
 * Asynchronously save a single key-value pair to the Rust file store (<app_data>/storage.json)
 * Updates localStorage synchronously for instant UI access and debounces disk persistence.
 */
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
        invoke('set_persistent_storage_batch', { entries }).catch(() => {});
      }, 150);
    }
  }
}

/**
 * Remove an item from storage and update persistent store
 */
export function removeStorageItem(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {}

  if (window.__TAURI_INTERNALS__) {
    const entries = getLocalDeadSteamEntries();
    invoke('save_persistent_storage', { entries }).catch(() => {});
  }
}

/**
 * Hydrate localStorage from Rust persistent file store if localStorage is empty or on startup
 */
export async function initStorageSync() {
  if (!window.__TAURI_INTERNALS__) return;
  try {
    const persisted = await invoke('load_persistent_storage');
    if (persisted && typeof persisted === 'object') {
      for (const [key, val] of Object.entries(persisted)) {
        if (!window.localStorage.getItem(key) && val !== null && val !== undefined) {
          window.localStorage.setItem(key, String(val));
        }
      }
      // If we have items in localStorage that are not in persistent storage yet, flush them
      const current = getLocalDeadSteamEntries();
      if (Object.keys(current).length > 0) {
        await invoke('save_persistent_storage', { entries: { ...persisted, ...current } });
      }
    }
  } catch (err) {
    console.warn('Could not sync persistent storage:', err);
  }
}

/**
 * Flush all current localStorage entries to Rust file store
 */
export async function flushToPersistentStorage() {
  if (!window.__TAURI_INTERNALS__) return;
  try {
    const entries = getLocalDeadSteamEntries();
    await invoke('save_persistent_storage', { entries });
  } catch (err) {
    console.error('Failed to flush storage to disk:', err);
  }
}

/**
 * Safe WebView cache clearing:
 * 1. Flushes all DeadSteam state to Rust file store on disk (<app_data>/storage.json)
 * 2. Clears webview browsing data
 * 3. Restores all DeadSteam entries from the disk file store back into localStorage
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
  return 'WebView cache cleared. DeadSteam settings and library data were safely preserved.';
}
