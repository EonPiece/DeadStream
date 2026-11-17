import { useState, useEffect, useCallback } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';

const STORAGE_PREFIX = 'deadsteam:custom-artwork:';

export const getCustomArtwork = (appId, kind) => {
  if (!appId) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${Number(appId)}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return kind ? parsed?.[kind] || null : parsed;
  } catch {
    return null;
  }
};

export const setCustomArtworkStorage = (appId, kind, url, path = null) => {
  if (!appId) return;
  try {
    const key = `${STORAGE_PREFIX}${Number(appId)}`;
    const current = getCustomArtwork(appId) || {};
    const updated = {
      ...current,
      [kind]: url,
      [`${kind}Path`]: path,
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(key, JSON.stringify(updated));
    window.dispatchEvent(
      new CustomEvent('deadsteam:custom-artwork-changed', {
        detail: { appId: Number(appId), kind, url },
      })
    );
  } catch (error) {
    console.error('Failed to update custom artwork storage:', error);
  }
};

export const clearCustomArtworkStorage = (appId, kind) => {
  if (!appId) return;
  try {
    const key = `${STORAGE_PREFIX}${Number(appId)}`;
    const current = getCustomArtwork(appId) || {};
    delete current[kind];
    delete current[`${kind}Path`];
    if (Object.keys(current).length <= 1) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(current));
    }
    window.dispatchEvent(
      new CustomEvent('deadsteam:custom-artwork-changed', {
        detail: { appId: Number(appId), kind, url: null },
      })
    );
  } catch (error) {
    console.error('Failed to clear custom artwork storage:', error);
  }
};

export const saveCustomArtwork = async (appId, kind, imageBytes, extension = 'webp', fallbackDataUrl = null) => {
  const id = Number(appId);
  if (!id) throw new Error('Valid Steam App ID required.');

  if (window.__TAURI_INTERNALS__) {
    const bytesArray = imageBytes instanceof Uint8Array ? Array.from(imageBytes) : Array.from(new Uint8Array(imageBytes));
    const savedPath = await invoke('save_custom_artwork', {
      appId: id,
      kind,
      imageBytes: bytesArray,
      extension,
    });
    const assetUrl = `${convertFileSrc(savedPath)}?v=${Date.now()}`;
    setCustomArtworkStorage(id, kind, assetUrl, savedPath);
    return assetUrl;
  } else if (fallbackDataUrl) {
    setCustomArtworkStorage(id, kind, fallbackDataUrl);
    return fallbackDataUrl;
  }
  throw new Error('Unable to save custom artwork: environment unsupported.');
};

export const removeCustomArtwork = async (appId, kind) => {
  const id = Number(appId);
  if (!id) return;

  if (window.__TAURI_INTERNALS__) {
    await invoke('remove_custom_artwork', { appId: id, kind }).catch(() => {});
  }
  clearCustomArtworkStorage(id, kind);
};

export const useCustomArtwork = (appId) => {
  const id = Number(appId);
  const [artwork, setArtwork] = useState(() => ({
    cover: getCustomArtwork(id, 'cover'),
    header: getCustomArtwork(id, 'header'),
  }));

  const refresh = useCallback(() => {
    setArtwork({
      cover: getCustomArtwork(id, 'cover'),
      header: getCustomArtwork(id, 'header'),
    });
  }, [id]);

  useEffect(() => {
    refresh();

    // Check Tauri custom artwork paths on mount if not in localStorage
    if (window.__TAURI_INTERNALS__ && id) {
      invoke('get_custom_artwork_paths', { appId: id })
        .then((paths) => {
          if (!paths) return;
          let changed = false;
          if (paths.cover && !getCustomArtwork(id, 'cover')) {
            const url = `${convertFileSrc(paths.cover)}?v=${Date.now()}`;
            setCustomArtworkStorage(id, 'cover', url, paths.cover);
            changed = true;
          }
          if (paths.header && !getCustomArtwork(id, 'header')) {
            const url = `${convertFileSrc(paths.header)}?v=${Date.now()}`;
            setCustomArtworkStorage(id, 'header', url, paths.header);
            changed = true;
          }
          if (changed) refresh();
        })
        .catch(() => {});
    }

    const handler = (event) => {
      const detail = event?.detail;
      if (!detail || Number(detail.appId) === id) {
        refresh();
      }
    };

    window.addEventListener('deadsteam:custom-artwork-changed', handler);
    return () => window.removeEventListener('deadsteam:custom-artwork-changed', handler);
  }, [id, refresh]);

  return { ...artwork, refresh };
};
