/** "In 12 min", "In 2h 5m": how long until a waiting run tries again or a limit resets. */
export function countdown(timestamp, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((timestamp * 1000 - now) / 1000));
  if (!Number.isFinite(seconds)) return 'Time unavailable';
  if (seconds <= 0) return 'Checking availability';
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `In ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `In ${hours}h ${minutes % 60}m`;
}
