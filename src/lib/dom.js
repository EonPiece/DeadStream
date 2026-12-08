export const bindInert = (isInert) => (el) => {
  if (el) el.inert = Boolean(isInert);
};
