

export const isValidGameId = (appId) => Number.isSafeInteger(Number(appId)) && Number(appId) > 0;
