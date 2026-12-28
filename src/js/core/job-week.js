// The Jobs page's week: when each job runs today, on the next six days, and later.
// Times are worked out from the job's next run and interval, the way the
// scheduler repeats them (a fixed number of seconds apart).

export const DAYS = 7;
const HALF_DAY = 43200, DAY = 86400;

/** Local midnight `offset` days from `now` (epoch seconds), so days stay right when clocks change. */
export function dayStart(now, offset = 0) {
  const date = new Date(now * 1000);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime() / 1000;
}

/** When the job runs next, or null. While it runs, a repeating job's next time is worked out from the run's own. */
export function nextRun(task, run, now) {
  if (['paused', 'cancelled'].includes(task.status)) return null;
  if (Number.isFinite(task.nextRunAt)) return task.nextRunAt;
  const base = run?.scheduledAt || run?.startedAt;
  if (!task.intervalSeconds || !base || !['running', 'waiting'].includes(task.status)) return null;
  return base + (Math.floor(Math.max(0, now - base) / task.intervalSeconds) + 1) * task.intervalSeconds;
}

/** Runs in [from, to): how many, and the first one's time. */
export function runsBetween(next, interval, from, to) {
  if (next == null) return { count: 0, at: null };
  const at = interval && next < from ? next + Math.ceil((from - next) / interval) * interval : next;
  if (at < from || at >= to) return { count: 0, at: null };
  return { count: interval ? 1 + Math.floor((to - 1 - at) / interval) : 1, at };
}

/** "6 PM", "6:12 PM" or "18:12", as this computer writes times. */
export function clock(at) {
  return new Date(at * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }).replace(/:00(?=\s*[AP]M)/i, '');
}

/**
 * One job's row: `today` ({count, at} still to come), `week` (the next six days as
 * {span, count, label, at}; three or more days alike become one wide span) and
 * `later` (the next run's time when it's past the week, else null).
 */
export function jobWeek(task, run, now) {
  const next = nextRun(task, run, now), interval = task.intervalSeconds || 0;
  const starts = Array.from({ length: DAYS + 1 }, (_, day) => dayStart(now, day));
  // An overdue job is still due today.
  const today = runsBetween(next == null ? null : Math.max(next, starts[0]), interval, starts[0], starts[1]);
  if (today.count && next < starts[0]) today.at = next;
  const days = starts.slice(1, DAYS).map((from, index) => {
    const { count, at } = runsBetween(next, interval, from, starts[index + 2]);
    if (!count) return { count: 0, at: null, label: '' };
    if (task.offHoursOnly) return { count, at, label: 'Off hours', wide: 'Off hours each day' };
    // Several a day: the usual number, so 4 one day and 5 the next reads as one habit.
    const full = interval <= HALF_DAY && next <= from + interval;
    if (interval && full) {
      const usual = Math.round(DAY / interval), exact = DAY % interval === 0;
      return { count, at, label: `${usual} runs`, wide: `${exact ? '' : 'About '}${usual} runs a day` };
    }
    return count > 1 ? { count, at, label: `${count} runs`, wide: `${count} runs a day` } : { count, at, label: clock(at), wide: `${clock(at)} each day` };
  });
  const week = [];
  for (let from = 0; from < days.length;) {
    let to = from + 1;
    while (to < days.length && days[from].count && days[to].label === days[from].label) to++;
    if (to - from > 2) week.push({ ...days[from], span: to - from, label: days[from].wide });
    else for (const day of days.slice(from, to)) week.push({ ...day, span: 1 });
    from = to;
  }
  return { next, today, week, later: next != null && next >= starts[DAYS] ? next : null };
}
