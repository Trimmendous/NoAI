export function waitKind(reason = '') {
  if (/^held by your usage budget:/i.test(String(reason).trim())) return 'reserve';
  return /^connection problem\b/i.test(String(reason).trim()) ? 'connection' : 'limit';
}

export const RETRY_NOTICE = 'Noai is checking whether this run can start again.';

export const WAIT_TEXT = {
  reserve: { title: 'Usage reserve reached', status: 'Waiting for your usage reserve', retry: 'Checking again' },
  connection: { title: 'Connection lost', status: 'Connection lost', retry: 'Retrying' },
  limit: { title: 'Usage limit reached', status: 'Waiting for the usage limit to reset', retry: 'Resuming' },
};

/** "3:42 PM", with the date when it isn't today. */
export function clockTime(seconds, now = Date.now()) {
  const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

/** How long a wait lasted: "40 sec", "26 min", "1 hr 5 min". */
export function waitedText(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `${total} sec`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}
