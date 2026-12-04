

export const SPACEWAR_APP_ID = 480;
export const STEAMWORKS_REDIST_APP_ID = 228980;
export const IGNORED_STEAM_APP_IDS = new Set([SPACEWAR_APP_ID, STEAMWORKS_REDIST_APP_ID]);

export const isValidGameId = (appId) => {
  const numericId = Number(appId);
  return Number.isSafeInteger(numericId) && numericId > 0 && !IGNORED_STEAM_APP_IDS.has(numericId);
};
