export function pollRetryDelay(failures) {
  return Math.min(60000, 5000 * 2 ** Math.min(4, Math.max(1, failures)));
}
