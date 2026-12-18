import { Component, lazy, Suspense, useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import MainApp from './app/MainApp';
import { toGame } from './data/gameCatalog';
import { initStorageSync, isStorageHydrated } from './lib/storage';
import { loadBackendApiUrl, loadCachedSteamAppDetails } from './lib/preferences';
import { getDirectGame } from './lib/directGames';

const ManageGameWindow = lazy(() =>
  import('./views/ManageGameWindow').then((m) => ({ default: m.ManageGameWindow }))
);

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }
  componentDidCatch(error, errorInfo) {
    console.error('DeadStream unhandled UI error:', error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <main className="flex h-screen w-screen flex-col items-center justify-center bg-[#161616] px-6 text-center text-gray-300">
          <div className="max-w-lg rounded-xl border border-white/10 bg-[#242525] p-8 shadow-2xl flex flex-col items-center">
            <h1 className="text-xl font-bold text-white mb-2">Something went wrong</h1>
            <p className="text-xs text-gray-400 mb-4 break-words font-mono bg-black/40 p-3 rounded-lg border border-white/5 w-full text-left overflow-auto max-h-40">
              {String(this.state.error?.stack || this.state.error?.message || this.state.error)}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-white text-black font-normal px-5 py-2 text-xs hover:bg-gray-200 transition-colors shadow-sm"
            >
              Reload Application
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

const ManageGameWindowRoute = () => {
  const params = new URLSearchParams(window.location.search);
  const requestedAppId = Number(params.get('appId'));
  const cachedGame = loadCachedSteamAppDetails()[requestedAppId];
  const directGame = getDirectGame(requestedAppId);
  const resolvedTitle = cachedGame?.name || directGame?.title || `Game ${requestedAppId}`;
  const game = requestedAppId > 0
    ? toGame({
        ...cachedGame,
        ...directGame,
        appId: requestedAppId,
        name: resolvedTitle,
        title: resolvedTitle,
      })
    : null;

  if (!game) {
    return (
      <main className="flex h-screen w-screen items-center justify-center bg-[#161616] px-6 text-center text-gray-300">
        <div>
          <h1 className="text-lg font-semibold text-white">Game unavailable</h1>
          <p className="mt-2 text-sm text-gray-400">Return to your library and open Manage again.</p>
          <button type="button" onClick={() => getCurrentWindow().close()} className="mt-5 rounded-md bg-white/[0.08] px-4 py-2 text-sm text-white hover:bg-white/[0.13]">Close window</button>
        </div>
      </main>
    );
  }

  return (
    <Suspense fallback={null}>
      <ManageGameWindow game={game} backendApiUrl={loadBackendApiUrl()} />
    </Suspense>
  );
};

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const isManage = params.get('window') === 'manage';
  const [storageReady, setStorageReady] = useState(() => isManage || isStorageHydrated());

  useEffect(() => {
    if (storageReady) return undefined;
    let active = true;
    initStorageSync().finally(() => {
      if (active) setStorageReady(true);
    });
    return () => {
      active = false;
    };
  }, [storageReady]);

  if (!storageReady) {
    return <main className="h-screen w-screen bg-[#161616]" />;
  }

  return (
    <ErrorBoundary>
      {isManage ? <ManageGameWindowRoute /> : <MainApp />}
    </ErrorBoundary>
  );
}
