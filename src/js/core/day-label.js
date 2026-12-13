// Day labels for long chats: "Today", "Yesterday", "Monday" (this past week),
// "Mon, Dec 8" (this year), "Dec 8, 2025" (other years).

/** A local calendar day as YYYY-M-D, for telling days apart. */
export function dayKey(time) {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function dayLabel(time, now = Date.now()) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return '';
  const start = value => { const day = new Date(value); day.setHours(0, 0, 0, 0); return day; };
  const days = Math.round((start(now) - start(date)) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return date.toLocaleDateString([], { weekday: 'long' });
  if (date.getFullYear() === new Date(now).getFullYear()) return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "Monday, December 8, 2026 at 3:42 PM", for hovering a message's time. */
export function fullDateTime(time) {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { dateStyle: 'full', timeStyle: 'short' });
}
