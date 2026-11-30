import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Cpu,
  FolderOpen,
  CheckCircle2,
  ShieldAlert,
  Save,
  Trash2,
  ExternalLink,
  Search,
  HardDrive,
  Users,
  WifiOff,
  Globe,
  Settings2,
  Layers,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';

const LANGUAGES = [
  { code: 'english', label: 'English' },
  { code: 'german', label: 'German (Deutsch)' },
  { code: 'french', label: 'French (Français)' },
  { code: 'spanish', label: 'Spanish (Español)' },
  { code: 'russian', label: 'Russian (Русский)' },
  { code: 'schinese', label: 'Simplified Chinese (简体中文)' },
  { code: 'tchinese', label: 'Traditional Chinese (繁體中文)' },
  { code: 'japanese', label: 'Japanese (日本語)' },
  { code: 'koreana', label: 'Korean (한국어)' },
  { code: 'italian', label: 'Italian (Italiano)' },
  { code: 'brazilian', label: 'Portuguese-Brazil (Português-Brasil)' },
  { code: 'polish', label: 'Polish (Polski)' },
];

export const GoldbergView = ({
  isActive = false,
  installedGames = [],
  steamDirectory = '',
}) => {
  const [subTab, setSubTab] = useState('games'); // 'games' | 'settings' | 'saves'
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'compatible' | 'drm'

  // Global Goldberg Config State
  const [globalConfig, setGlobalConfig] = useState({
    accountName: 'DeadStream Player',
    userSteamId: '76561197960287930',
    language: 'english',
    listenPort: 4788,
    offline: false,
  });
  const [savingGlobalConfig, setSavingGlobalConfig] = useState(false);
  const [configFeedback, setConfigFeedback] = useState({ type: '', text: '' });

  // Saves List State
  const [savesList, setSavesList] = useState([]);
  const [loadingSaves, setLoadingSaves] = useState(false);

  // Per-game status map: { [appId]: { drm: DrmCheckResult, isApplied: boolean, nickname: string, loading: boolean } }
  const [gameStates, setGameStates] = useState({});

  // Load global config & saves list
  const loadGlobalConfig = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      const config = await invoke('get_global_goldberg_config');
      if (config) {
        setGlobalConfig({
          accountName: config.accountName || 'DeadStream Player',
          userSteamId: config.userSteamId || '76561197960287930',
          language: config.language || 'english',
          listenPort: Number(config.listenPort) || 4788,
          offline: Boolean(config.offline),
        });
      }
    } catch (err) {
      console.warn('Failed to load global Goldberg config:', err);
    }
  }, []);

  const loadSavesList = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    setLoadingSaves(true);
    try {
      const saves = await invoke('get_goldberg_saves_list');
      setSavesList(Array.isArray(saves) ? saves : []);
    } catch (err) {
      console.warn('Failed to load Goldberg saves list:', err);
    } finally {
      setLoadingSaves(false);
    }
  }, []);

  useEffect(() => {
    if (isActive) {
      loadGlobalConfig();
      loadSavesList();
    }
  }, [isActive, loadGlobalConfig, loadSavesList]);

  // Inspect each installed game for DRM and Goldberg status
  const inspectGame = useCallback(async (appId, customPath = null) => {
    if (!window.__TAURI_INTERNALS__ || !appId) return;
    try {
      const steamFolder = steamDirectory || null;
      const drm = await invoke('check_game_drm', {
        appId: Number(appId),
        steamFolder,
        customTargetFolder: customPath,
      }).catch(() => ({
        hasThirdPartyDrm: false,
        isGoldbergCompatible: true,
      }));

      const isApplied = await invoke('is_goldberg_applied', {
        appId: Number(appId),
        steamFolder,
        customTargetFolder: customPath,
      }).catch(() => false);

      const nickname = isApplied
        ? await invoke('get_goldberg_nickname', {
            appId: Number(appId),
            steamFolder,
            customTargetFolder: customPath,
          }).catch(() => 'DeadStream Player')
        : 'DeadStream Player';

      setGameStates((prev) => ({
        ...prev,
        [appId]: {
          drm,
          isApplied: Boolean(isApplied),
          nickname: nickname || 'DeadStream Player',
          loading: false,
          error: '',
        },
      }));
    } catch (err) {
      console.warn(`Inspect failed for game ${appId}:`, err);
    }
  }, [steamDirectory]);

  useEffect(() => {
    if (!isActive || !installedGames.length) return;
    installedGames.forEach((game) => {
      const appId = Number(game?.appId);
      if (appId && !gameStates[appId]) {
        inspectGame(appId, game?.installPath || null);
      }
    });
  }, [isActive, installedGames, gameStates, inspectGame]);

  const handleSaveGlobalConfig = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    setSavingGlobalConfig(true);
    setConfigFeedback({ type: '', text: '' });
    try {
      await invoke('set_global_goldberg_config', {
        config: {
          accountName: globalConfig.accountName.trim() || 'DeadStream Player',
          userSteamId: globalConfig.userSteamId.trim() || '76561197960287930',
          language: globalConfig.language.trim() || 'english',
          listenPort: Number(globalConfig.listenPort) || 4788,
          offline: Boolean(globalConfig.offline),
        },
      });
      setConfigFeedback({ type: 'success', text: 'Global Goldberg configuration saved to AppData.' });
      setTimeout(() => setConfigFeedback({ type: '', text: '' }), 4000);
    } catch (err) {
      setConfigFeedback({ type: 'error', text: String(err?.message || err || 'Failed to save configuration.') });
    } finally {
      setSavingGlobalConfig(false);
    }
  };

  const handleOpenSavesFolder = async () => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      await invoke('open_goldberg_saves_folder');
    } catch (err) {
      console.warn('Failed to open Goldberg saves folder:', err);
    }
  };

  const handleApplyGoldberg = async (game) => {
    const appId = Number(game?.appId);
    if (!appId || !window.__TAURI_INTERNALS__) return;
    setGameStates((prev) => ({
      ...prev,
      [appId]: { ...prev[appId], loading: true, error: '' },
    }));
    try {
      const state = gameStates[appId];
      const nickname = state?.nickname?.trim() || globalConfig.accountName || 'DeadStream Player';
      await invoke('install_goldberg_bypass', {
        appId,
        steamFolder: steamDirectory || null,
        customTargetFolder: game?.installPath || null,
        nickname,
      });
      await inspectGame(appId, game?.installPath || null);
    } catch (err) {
      setGameStates((prev) => ({
        ...prev,
        [appId]: { ...prev[appId], loading: false, error: String(err?.message || err) },
      }));
    }
  };

  const handleRemoveGoldberg = async (game) => {
    const appId = Number(game?.appId);
    if (!appId || !window.__TAURI_INTERNALS__) return;
    setGameStates((prev) => ({
      ...prev,
      [appId]: { ...prev[appId], loading: true, error: '' },
    }));
    try {
      await invoke('remove_goldberg_bypass', {
        appId,
        steamFolder: steamDirectory || null,
        customTargetFolder: game?.installPath || null,
      });
      await inspectGame(appId, game?.installPath || null);
    } catch (err) {
      setGameStates((prev) => ({
        ...prev,
        [appId]: { ...prev[appId], loading: false, error: String(err?.message || err) },
      }));
    }
  };

  const handleSaveGameNickname = async (game) => {
    const appId = Number(game?.appId);
    if (!appId || !window.__TAURI_INTERNALS__) return;
    const currentNick = gameStates[appId]?.nickname?.trim() || 'DeadStream Player';
    try {
      await invoke('set_goldberg_nickname', {
        appId,
        steamFolder: steamDirectory || null,
        customTargetFolder: game?.installPath || null,
        nickname: currentNick,
      });
      await inspectGame(appId, game?.installPath || null);
    } catch (err) {
      console.warn('Failed to save nickname for game:', err);
    }
  };

  const handleOpenManageBypass = (game) => {
    if (!game?.appId) return;
    const label = `manage-${game.appId}`;
    const existing = WebviewWindow.getByLabel(label);
    if (existing) {
      existing.setFocus();
      return;
    }
    new WebviewWindow(label, {
      url: `/?window=manage&appId=${game.appId}&section=bypass`,
      title: `Manage · ${game.title || game.name}`,
      width: 860,
      height: 580,
      minWidth: 700,
      minHeight: 460,
      decorations: false,
      transparent: false,
    });
  };

  // Filter installed games
  const filteredGames = useMemo(() => {
    return installedGames.filter((game) => {
      const title = (game?.title || game?.name || '').toLowerCase();
      const idStr = String(game?.appId || '');
      const query = searchQuery.trim().toLowerCase();
      const matchesQuery = !query || title.includes(query) || idStr.includes(query);
      if (!matchesQuery) return false;

      const state = gameStates[game.appId];
      if (filterMode === 'compatible') {
        return state?.drm && !state.drm.hasThirdPartyDrm;
      }
      if (filterMode === 'drm') {
        return state?.drm?.hasThirdPartyDrm;
      }
      return true;
    });
  }, [installedGames, searchQuery, filterMode, gameStates]);

  const compatibleCount = useMemo(() => {
    return installedGames.filter((g) => {
      const state = gameStates[g.appId];
      return state?.drm && !state.drm.hasThirdPartyDrm;
    }).length;
  }, [installedGames, gameStates]);

  const drmCount = useMemo(() => {
    return installedGames.filter((g) => {
      const state = gameStates[g.appId];
      return state?.drm?.hasThirdPartyDrm;
    }).length;
  }, [installedGames, gameStates]);

  // Map AppID to installed game for saves tab
  const gameMap = useMemo(() => {
    const map = new Map();
    installedGames.forEach((g) => map.set(String(g.appId), g));
    return map;
  }, [installedGames]);

  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[#161616] text-gray-200 select-none pb-12">
      {/* Top Header */}
      <div className="border-b border-white/[0.07] bg-[#1c1d1e] px-8 py-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] text-white shadow-sm">
              <Cpu size={22} className="text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl font-bold tracking-tight text-white">Goldberg Steam Emulator</h1>
                <span className="rounded-full border border-emerald-400/20 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  Core Active
                </span>
              </div>
              <p className="mt-1 text-xs text-gray-400">
                Universal Steamworks API emulator, local co-op networking, and automatic DLC unlocking suite.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleOpenSavesFolder}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
            >
              <FolderOpen size={13} />
              <span>Open Saves Folder</span>
            </button>
          </div>
        </div>

        {/* Navigation Sub-Tabs */}
        <div className="mt-6 flex items-center gap-1 border-t border-white/[0.06] pt-4">
          <button
            type="button"
            onClick={() => setSubTab('games')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
              subTab === 'games'
                ? 'bg-white text-black font-semibold shadow-sm'
                : 'text-gray-400 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <Layers size={13} />
            <span>Installed Games ({installedGames.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('settings')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
              subTab === 'settings'
                ? 'bg-white text-black font-semibold shadow-sm'
                : 'text-gray-400 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <Settings2 size={13} />
            <span>Global Settings</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab('saves');
              loadSavesList();
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
              subTab === 'saves'
                ? 'bg-white text-black font-semibold shadow-sm'
                : 'text-gray-400 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <HardDrive size={13} />
            <span>Save Files ({savesList.length})</span>
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="mx-auto w-full max-w-5xl px-8 py-6">
        {/* TAB 1: INSTALLED GAMES & DRM COMPATIBILITY */}
        {subTab === 'games' && (
          <div className="space-y-4">
            {/* Search and Filters */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative flex-1 max-w-md">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search installed games by title or App ID…"
                  className="h-9 w-full rounded-lg border border-white/10 bg-[#1c1d1e] pl-9 pr-3 text-xs text-gray-200 outline-none transition-colors hover:border-white/20 focus:border-white/30 placeholder:text-gray-500"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setFilterMode('all')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    filterMode === 'all'
                      ? 'border border-white/20 bg-white/10 text-white'
                      : 'text-gray-400 hover:bg-white/[0.04] hover:text-gray-200'
                  }`}
                >
                  All ({installedGames.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('compatible')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    filterMode === 'compatible'
                      ? 'border border-emerald-400/30 bg-emerald-500/15 text-emerald-300'
                      : 'text-gray-400 hover:bg-white/[0.04] hover:text-gray-200'
                  }`}
                >
                  Compatible ({compatibleCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('drm')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    filterMode === 'drm'
                      ? 'border border-amber-400/30 bg-amber-500/15 text-amber-300'
                      : 'text-gray-400 hover:bg-white/[0.04] hover:text-gray-200'
                  }`}
                >
                  3rd-Party DRM ({drmCount})
                </button>
              </div>
            </div>

            {/* Games List */}
            {filteredGames.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-[#222324] p-10 text-center">
                <Cpu size={32} className="mx-auto text-gray-600 mb-3" />
                <h3 className="text-sm font-semibold text-gray-300">No installed games match your filter</h3>
                <p className="mt-1 text-xs text-gray-500">
                  {searchQuery ? 'Try clearing your search query.' : 'Install games from your library to manage Goldberg bypasses here.'}
                </p>
              </div>
            ) : (
              <div className="grid gap-3">
                {filteredGames.map((game) => {
                  const appId = Number(game?.appId);
                  const state = gameStates[appId] || { loading: true };
                  const isThirdPartyDrm = state?.drm?.hasThirdPartyDrm;
                  const drmName = state?.drm?.drmName || 'Third-Party DRM';
                  const isApplied = state?.isApplied;

                  return (
                    <div
                      key={appId}
                      className="group flex flex-col justify-between gap-4 rounded-xl border border-white/[0.07] bg-[#222324] p-4 transition-all hover:border-white/15 sm:flex-row sm:items-center"
                    >
                      {/* Left: Game info & DRM Status */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2.5">
                          <h4 className="text-sm font-semibold text-white truncate max-w-md">
                            {game.title || game.name || `App ${appId}`}
                          </h4>
                          <span className="font-mono text-[11px] text-gray-500">AppID: {appId}</span>

                          {/* Status Pill */}
                          {state.loading ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[10px] text-gray-400">
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-gray-400" />
                              <span>Checking…</span>
                            </span>
                          ) : isThirdPartyDrm ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                              <ShieldAlert size={10} className="text-amber-400" />
                              <span>{drmName}</span>
                            </span>
                          ) : isApplied ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                              <CheckCircle2 size={10} className="text-emerald-400" />
                              <span>Goldberg Deployed</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/25 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                              <span>Steam DRM • Compatible</span>
                            </span>
                          )}
                        </div>

                        {/* Subtitle / DRM Warning */}
                        {isThirdPartyDrm ? (
                          <p className="mt-1.5 text-xs text-amber-300/80 leading-relaxed max-w-2xl">
                            <span className="font-semibold text-amber-300">DRM Alert:</span> This game incorporates external protection ({drmName}). Goldberg only replaces Steamworks and cannot bypass third-party DRM. Please apply a dedicated crack from the <span className="text-white font-medium">Bypass section</span>.
                          </p>
                        ) : isApplied ? (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="text-xs text-gray-400">Player nickname:</span>
                            <input
                              type="text"
                              value={state.nickname || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setGameStates((prev) => ({
                                  ...prev,
                                  [appId]: { ...prev[appId], nickname: val },
                                }));
                              }}
                              className="h-6 w-36 rounded border border-white/10 bg-[#1c1d1e] px-2 font-mono text-xs text-gray-200 outline-none hover:border-white/20 focus:border-white/30"
                              placeholder="Nickname"
                            />
                            <button
                              type="button"
                              onClick={() => handleSaveGameNickname(game)}
                              className="inline-flex h-6 items-center gap-1 rounded border border-white/10 bg-white/[0.05] px-2 text-[11px] text-gray-300 hover:bg-white/[0.1] hover:text-white"
                            >
                              <Save size={10} />
                              <span>Save</span>
                            </button>
                          </div>
                        ) : (
                          <p className="mt-1 text-xs text-gray-400">
                            Standard Steam DRM. Ready for one-click Goldberg emulator deployment.
                          </p>
                        )}

                        {state.error && (
                          <p className="mt-1.5 text-xs text-red-400">{state.error}</p>
                        )}
                      </div>

                      {/* Right: Action Buttons */}
                      <div className="flex shrink-0 items-center gap-2">
                        {isThirdPartyDrm ? (
                          <button
                            type="button"
                            onClick={() => handleOpenManageBypass(game)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/20 bg-amber-500/10 px-3 text-xs font-medium text-amber-200 transition-colors hover:border-amber-400/30 hover:bg-amber-500/20"
                          >
                            <ExternalLink size={12} />
                            <span>Apply from Bypass Section</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handleApplyGoldberg(game)}
                              disabled={state.loading}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.08] px-3.5 text-xs font-medium text-white transition-colors hover:border-white/20 hover:bg-white/[0.15] disabled:opacity-40"
                            >
                              {state.loading ? (
                                <>
                                  <span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-r-transparent" />
                                  <span>Deploying…</span>
                                </>
                              ) : (
                                <>
                                  <Cpu size={12} />
                                  <span>{isApplied ? 'Re-apply Goldberg' : 'Apply Goldberg'}</span>
                                </>
                              )}
                            </button>

                            {isApplied && (
                              <button
                                type="button"
                                onClick={() => handleRemoveGoldberg(game)}
                                disabled={state.loading}
                                title="Remove Goldberg emulator and restore original DLLs"
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20"
                              >
                                <Trash2 size={12} />
                                <span>Remove</span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: GLOBAL GOLDBERG SETTINGS */}
        {subTab === 'settings' && (
          <div className="max-w-2xl space-y-6">
            <div>
              <h3 className="text-sm font-semibold text-white">Global Emulator Configuration</h3>
              <p className="mt-1 text-xs text-gray-400 leading-relaxed">
                Settings saved here write directly to <span className="font-mono text-gray-300">%APPDATA%\Goldberg SteamEmu Saves\settings\</span>. Any game running with the Goldberg emulator inherits these global defaults unless overridden per-game.
              </p>
            </div>

            <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#222324]">
              {/* Account Name */}
              <div className="flex flex-col gap-2 border-b border-white/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h4 className="text-xs font-semibold text-white">Default Player Nickname</h4>
                  <p className="text-[11px] text-gray-400">Username used for LAN co-op sessions and local profile saves (account_name.txt).</p>
                </div>
                <input
                  type="text"
                  value={globalConfig.accountName}
                  onChange={(e) => setGlobalConfig({ ...globalConfig, accountName: e.target.value })}
                  placeholder="DeadStream Player"
                  className="h-8 w-full sm:w-56 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none hover:border-white/20 focus:border-white/30"
                />
              </div>

              {/* SteamID64 */}
              <div className="flex flex-col gap-2 border-b border-white/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h4 className="text-xs font-semibold text-white">Custom SteamID64</h4>
                  <p className="text-[11px] text-gray-400">64-bit numerical Steam identifier (user_steam_id.txt).</p>
                </div>
                <input
                  type="text"
                  value={globalConfig.userSteamId}
                  onChange={(e) => setGlobalConfig({ ...globalConfig, userSteamId: e.target.value })}
                  placeholder="76561197960287930"
                  className="h-8 w-full sm:w-56 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none hover:border-white/20 focus:border-white/30"
                />
              </div>

              {/* Language */}
              <div className="flex flex-col gap-2 border-b border-white/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h4 className="text-xs font-semibold text-white">Default Language</h4>
                  <p className="text-[11px] text-gray-400">Language reported to the game by Steamworks API (language.txt).</p>
                </div>
                <select
                  value={globalConfig.language}
                  onChange={(e) => setGlobalConfig({ ...globalConfig, language: e.target.value })}
                  className="h-8 w-full sm:w-56 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 text-xs text-gray-200 outline-none hover:border-white/20 focus:border-white/30"
                >
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Broadcast Port */}
              <div className="flex flex-col gap-2 border-b border-white/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h4 className="text-xs font-semibold text-white">LAN Broadcast Port</h4>
                  <p className="text-[11px] text-gray-400">Port used for local multiplayer peer discovery (default: 4788).</p>
                </div>
                <input
                  type="number"
                  value={globalConfig.listenPort}
                  onChange={(e) => setGlobalConfig({ ...globalConfig, listenPort: Number(e.target.value) || 4788 })}
                  placeholder="4788"
                  className="h-8 w-full sm:w-56 rounded-lg border border-white/10 bg-[#1c1d1e] px-2.5 font-mono text-xs text-gray-200 outline-none hover:border-white/20 focus:border-white/30"
                />
              </div>

              {/* Offline Mode */}
              <div className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h4 className="text-xs font-semibold text-white">Offline Mode</h4>
                  <p className="text-[11px] text-gray-400">Disable all socket listeners and LAN discovery for completely silent gameplay (offline.txt).</p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={globalConfig.offline}
                    onChange={(e) => setGlobalConfig({ ...globalConfig, offline: e.target.checked })}
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 bg-white/10 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-white" />
                </label>
              </div>
            </div>

            <div className="flex items-center justify-between">
              {configFeedback.text ? (
                <div
                  className={`flex items-center gap-2 text-xs ${
                    configFeedback.type === 'error' ? 'text-red-400' : 'text-emerald-400'
                  }`}
                >
                  {configFeedback.type === 'error' ? <ShieldAlert size={14} /> : <CheckCircle2 size={14} />}
                  <span>{configFeedback.text}</span>
                </div>
              ) : (
                <div />
              )}

              <button
                type="button"
                onClick={handleSaveGlobalConfig}
                disabled={savingGlobalConfig}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-gray-100 disabled:opacity-40"
              >
                {savingGlobalConfig ? (
                  <>
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-black border-r-transparent" />
                    <span>Saving…</span>
                  </>
                ) : (
                  <>
                    <Save size={13} />
                    <span>Save Global Settings</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* TAB 3: GOLDBERG SAVES & LOCAL STORAGE */}
        {subTab === 'saves' && (
          <div className="space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Goldberg Save Files</h3>
                <p className="mt-1 text-xs text-gray-400">
                  Save games and remote storage managed by Goldberg are stored isolated in AppData.
                </p>
              </div>

              <button
                type="button"
                onClick={handleOpenSavesFolder}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
              >
                <FolderOpen size={13} />
                <span>Open in Explorer</span>
              </button>
            </div>

            {loadingSaves ? (
              <div className="p-8 text-center text-xs text-gray-500">Scanning save directories…</div>
            ) : savesList.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-[#222324] p-10 text-center">
                <HardDrive size={32} className="mx-auto text-gray-600 mb-3" />
                <h3 className="text-sm font-semibold text-gray-300">No Goldberg save files found</h3>
                <p className="mt-1 text-xs text-gray-500">
                  Save files will appear in %APPDATA%\Goldberg SteamEmu Saves as you play games with the Goldberg emulator.
                </p>
              </div>
            ) : (
              <div className="grid gap-3">
                {savesList.map((save) => {
                  const game = gameMap.get(save.app_id);
                  const title = game?.title || game?.name || `App ${save.app_id}`;
                  const sizeMb = (save.sizeBytes / (1024 * 1024)).toFixed(2);
                  const dateStr = save.modifiedTimestamp
                    ? new Date(save.modifiedTimestamp * 1000).toLocaleDateString(undefined, {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : 'Recently';

                  return (
                    <div
                      key={save.app_id}
                      className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#222324] p-4 transition-all hover:border-white/15"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2.5">
                          <h4 className="text-sm font-semibold text-white truncate max-w-md">{title}</h4>
                          <span className="font-mono text-[11px] text-gray-500">AppID: {save.app_id}</span>
                        </div>
                        <p className="mt-1 text-xs text-gray-400">
                          Size: <span className="font-mono text-gray-300">{sizeMb} MB</span> • Last modified: {dateStr}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (window.__TAURI_INTERNALS__) {
                              invoke('open_external_url', { url: save.path }).catch(() => {});
                            }
                          }}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-gray-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white"
                        >
                          <FolderOpen size={12} />
                          <span>Open Save Folder</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
