import { invoke } from '@tauri-apps/api/core';

const desktopOnly = () => {
  if (!window.__TAURI_INTERNALS__) {
    throw new Error('The aria2 download engine is only available in the DeadStream desktop app.');
  }
};

export const aria2Engine = Object.freeze({
  getStatus() {
    desktopOnly();
    return invoke('aria2_engine_status');
  },

  addDownload({ urls, destination = null, fileName = null, allowOverwrite = false }) {
    desktopOnly();
    const urlList = Array.isArray(urls) ? urls : [urls];
    return invoke('aria2_add_download', {
      request: {
        urls: urlList,
        destination: destination || null,
        fileName: fileName || null,
        allowOverwrite: Boolean(allowOverwrite)
      },
    });
  },

  getDownloadStatus(gid) {
    desktopOnly();
    return invoke('aria2_download_status', { gid: String(gid) });
  },

  listDownloads() {
    desktopOnly();
    return invoke('aria2_list_downloads');
  },

  pause(gid) {
    desktopOnly();
    return invoke('aria2_pause_download', { gid: String(gid) });
  },

  resume(gid) {
    desktopOnly();
    return invoke('aria2_resume_download', { gid: String(gid) });
  },

  prioritize(gid) {
    desktopOnly();
    return invoke('aria2_prioritize_download', { gid: String(gid) });
  },

  retry(gid) {
    desktopOnly();
    return invoke('aria2_retry_download', { gid: String(gid) });
  },

  cancel(gid, deleteFiles = true, { extraDir = null, downloadUrl = null } = {}) {
    desktopOnly();
    return invoke('aria2_cancel_download', {
      gid: String(gid ?? ''),
      deleteFiles: Boolean(deleteFiles),
      extraDir: extraDir || null,
      downloadUrl: downloadUrl || null,
    });
  },

  removeResult(gid) {
    desktopOnly();
    return invoke('aria2_remove_download_result', { gid: String(gid) });
  },

  getDefaultDownloadDirectory() {
    desktopOnly();
    return invoke('aria2_get_default_download_directory');
  },

  pickDownloadFolder() {
    desktopOnly();
    return invoke('aria2_pick_download_folder');
  },

  pauseAll() {
    desktopOnly();
    return invoke('aria2_pause_all');
  },

  resumeAll() {
    desktopOnly();
    return invoke('aria2_resume_all');
  },

  purgeCompleted() {
    desktopOnly();
    return invoke('aria2_purge_completed');
  },

  openDownloadDirectory() {
    desktopOnly();
    return invoke('aria2_open_download_directory');
  },

  shutdown() {
    desktopOnly();
    return invoke('aria2_shutdown');
  },
});
