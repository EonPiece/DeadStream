import test from 'node:test';
import assert from 'node:assert/strict';
import module from 'node:module';

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './storage') {
      return nextResolve('./storage.js', context);
    }
    if (specifier.startsWith('@tauri-apps/api/')) {
      return { shortCircuit: true, url: `tauri-mock:${specifier}` };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('tauri-mock:')) {
      return {
        shortCircuit: true,
        format: 'module',
        source: 'export const invoke = async () => null; export const getCurrentWebview = () => ({ emit: async () => {} });',
      };
    }
    return nextLoad(url, context);
  },
});

const store = new Map();
globalThis.window = {
  localStorage: {
    get length() { return store.size; },
    key(i) { return Array.from(store.keys())[i] ?? null; },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
  },
  dispatchEvent() {},
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
  }
};

const { getDirectGame, isVerifiedAria2Complete, saveDirectGame, syncWithAria2List } = await import('./directGames.js');

test('isVerifiedAria2Complete rejects incomplete, unverified, metadata, and tiny HTTP error payloads', () => {
  assert.equal(isVerifiedAria2Complete(null), false);
  assert.equal(isVerifiedAria2Complete({ status: 'active', totalLength: '1000', completedLength: '1000' }), false);
  assert.equal(isVerifiedAria2Complete({ status: 'complete', totalLength: '0', completedLength: '0' }), false);
  assert.equal(isVerifiedAria2Complete({ status: 'complete', totalLength: '50000000', completedLength: '40000000' }), false);
  assert.equal(isVerifiedAria2Complete({ status: 'complete', totalLength: '50000000', completedLength: '50000000', followedBy: ['child1'] }), false);
  assert.equal(isVerifiedAria2Complete({ status: 'complete', totalLength: '50000000', completedLength: '50000000', filesVerified: false }), false);
  assert.equal(isVerifiedAria2Complete({ status: 'complete', totalLength: '50000', completedLength: '50000', files: [{ path: 'C:\\dl\\Game.rar' }] }), false);
  assert.equal(isVerifiedAria2Complete({ status: 'complete', totalLength: '1500000', completedLength: '1500000', files: [{ path: 'C:\\dl\\blocked.html' }] }), false);
  assert.equal(isVerifiedAria2Complete({
    status: 'complete',
    totalLength: '500000',
    completedLength: '500000',
    bittorrent: { info: { name: '[MEMORY][METADATA]Game' } },
    files: [{ path: '[MEMORY][METADATA]Game' }],
  }), false);

  assert.equal(isVerifiedAria2Complete({
    status: 'complete',
    totalLength: '50000000',
    completedLength: '50000000',
    filesVerified: true,
    files: [{ path: 'C:\\dl\\Game.rar' }],
  }), true);
});

test('syncWithAria2List never marks incomplete or HTML-disguised downloads installed, and resets on retry', async () => {
  store.clear();
  saveDirectGame({
    appId: 1001,
    title: '007 First Light',
    installPath: 'C:\\Downloads\\007 First Light',
    gid: '1111111111111111',
    status: 'downloading',
    downloadUrl: 'https://example.com/007.rar',
    hasExecutable: false,
    executablePath: null,
    completedAt: null,
  });

  // Even if directory already has a setup.exe while download is active, do NOT flip to installed
  await syncWithAria2List(
    [{
      gid: '1111111111111111',
      status: 'active',
      dir: 'C:\\Downloads\\007 First Light',
      totalLength: '5000000000',
      completedLength: '100000000',
      files: [{ path: 'C:\\Downloads\\007 First Light\\setup.exe' }],
    }],
    async () => ({ found: true, executable: 'C:\\Downloads\\007 First Light\\setup.exe', directory: 'C:\\Downloads\\007 First Light' })
  );
  assert.equal(getDirectGame(1001).status, 'downloading');

  // If server completed with filesVerified: false (e.g. >100KB HTML error page or .aria2 leftover), mark error NOT installed
  await syncWithAria2List(
    [{
      gid: '1111111111111111',
      status: 'complete',
      dir: 'C:\\Downloads\\007 First Light',
      totalLength: '150000',
      completedLength: '150000',
      filesVerified: false,
      files: [{ path: 'C:\\Downloads\\007 First Light\\007-First-Light.rar' }],
    }],
    async () => ({ found: false, executable: null, directory: 'C:\\Downloads\\007 First Light' })
  );
  assert.equal(getDirectGame(1001).status, 'error');

  // When verified complete on disk, mark installed
  await syncWithAria2List(
    [{
      gid: '1111111111111111',
      status: 'complete',
      dir: 'C:\\Downloads\\007 First Light',
      totalLength: '5000000000',
      completedLength: '5000000000',
      filesVerified: true,
      files: [{ path: 'C:\\Downloads\\007 First Light\\game.exe' }],
    }],
    async () => ({ found: true, executable: 'C:\\Downloads\\007 First Light\\game.exe', directory: 'C:\\Downloads\\007 First Light' })
  );
  assert.equal(getDirectGame(1001).status, 'installed');
  assert.equal(getDirectGame(1001).hasExecutable, true);

  // Re-adding explicitly resets completedAt and hasExecutable to clean state
  const reset = saveDirectGame({
    appId: 1001,
    gid: '2222222222222222',
    status: 'downloading',
    hasExecutable: false,
    executablePath: null,
    completedAt: null,
  });
  assert.equal(reset.status, 'downloading');
  assert.equal(reset.completedAt, null);
  assert.equal(reset.hasExecutable, false);
});
