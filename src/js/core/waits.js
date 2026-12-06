// Why a run is waiting to resume. The backend's reason for a lost connection
// starts with "Connection problem" (adapters::CONNECTION_REASON); every other
// timed wait is a usage limit. Never call a connection problem a quota wait.
export function waitKind(reason = '') {
  return /^connection problem\b/i.test(String(reason).trim()) ? 'connection' : 'limit';
}

export const WAIT_TEXT = {
  connection: { title: 'Connection lost', status: 'Connection lost', retry: 'Retrying' },
  limit: { title: 'Usage limit reached', status: 'Waiting for the usage limit to reset', retry: 'Resuming' },
};

/** "3:42 PM", with the date when it isn't today. */
export function clockTime(seconds, now = Date.now()) {
  const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}
