import { getCurrentWindow } from '@tauri-apps/api/window';
import MainApp from './app/MainApp';
import { toGame } from './data/gameCatalog';
import { loadBackendApiUrl, loadCachedSteamAppDetails } from './lib/preferences';
import { ManageGameWindow } from './views/ManageGameWindow';

const ManageGameWindowRoute = () => {
  const params = new URLSearchParams(window.location.search);
  const requestedAppId = Number(params.get('appId'));
  const cachedGame = loadCachedSteamAppDetails()[requestedAppId];
  const game = requestedAppId > 0
    ? toGame({ ...cachedGame, appId: requestedAppId, name: cachedGame?.name || `Steam game ${requestedAppId}` })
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

  return <ManageGameWindow game={game} backendApiUrl={loadBackendApiUrl()} />;
};

export default function App() {
  const params = new URLSearchParams(window.location.search);
  return params.get('window') === 'manage' ? <ManageGameWindowRoute /> : <MainApp />;
}
