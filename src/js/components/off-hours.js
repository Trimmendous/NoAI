// Settings › Automation › Off hours: a different window per weekday and a
// switch for US federal holidays. The background service decides when the
// window is open (scheduled_tasks.rs `OffHours`); this only edits the setting.
import { element } from './dom.js';

const el = (tag, className, children) => { const node = element(tag, className); node.append(...children); return node; };

/** Monday first, as most calendars show it; `index` is the stored position (0 = Sunday). */
export const WEEK = [
  { index: 1, name: 'Monday' }, { index: 2, name: 'Tuesday' }, { index: 3, name: 'Wednesday' },
  { index: 4, name: 'Thursday' }, { index: 5, name: 'Friday' }, { index: 6, name: 'Saturday' }, { index: 0, name: 'Sunday' },
];

export const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export const minutesOf = value => { const [h, m] = String(value).split(':').map(Number); return Number.isInteger(h) && Number.isInteger(m) ? h * 60 + m : null; };

/** Seven days (Sunday first) that start out like the everyday window. */
export function weekFrom(off) {
  return Array.from({ length: 7 }, () => ({ on: true, startMinute: off.startMinute ?? 1320, endMinute: off.endMinute ?? 420 }));
}

/** Changes one day of `days` (Sunday first), returning a new array. All day is a window that starts and ends at the same minute. */
export function changeDay(days, index, change) {
  return days.map((day, at) => {
    if (at !== index) return day;
    const next = { ...day, ...change };
    if (change.allDay === true) { next.startMinute = 0; next.endMinute = 0; }
    if (change.allDay === false && next.startMinute === next.endMinute) { next.startMinute = 1320; next.endMinute = 420; }
    delete next.allDay;
    return next;
  });
}

export function initOffHours({ host, save }) {
  let current = null;
  const rows = new Map();
  const row = ({ index, name }) => {
    const on = element('input'); on.type = 'checkbox'; on.id = `off-hours-day-${index}`;
    const label = el('label', 'off-hours-day-name', [on, element('span', '', name)]);
    const allDay = element('input'); allDay.type = 'checkbox';
    const start = element('input'); start.type = 'time'; start.className = 'text-field'; start.setAttribute('aria-label', `${name} start`);
    const end = element('input'); end.type = 'time'; end.className = 'text-field'; end.setAttribute('aria-label', `${name} end`);
    const times = el('span', 'off-hours-day-times', [start, element('span', '', 'to'), end]);
    times.querySelector('span').setAttribute('aria-hidden', 'true');
    const all = el('label', 'off-hours-all-day', [allDay, element('span', '', 'All day')]);
    const node = el('div', 'ui-row no-leading off-hours-day', [el('span', 'ui-row-copy', [label]), el('span', 'ui-row-trailing', [all, times])]);
    node.dataset.day = String(index);
    const change = value => { if (current) save({ days: changeDay(current, index, value) }); };
    on.addEventListener('change', () => change({ on: on.checked }));
    allDay.addEventListener('change', () => change({ allDay: allDay.checked }));
    start.addEventListener('change', () => { const minute = minutesOf(start.value); if (minute !== null) change({ startMinute: minute }); });
    end.addEventListener('change', () => { const minute = minutesOf(end.value); if (minute !== null) change({ endMinute: minute }); });
    rows.set(index, { node, on, allDay, start, end, all, times });
    return node;
  };
  host.replaceChildren(...WEEK.map(row));

  /** Shows `days` (Sunday first), leaving a field alone while it's being edited. */
  function show(days) {
    current = days;
    if (!days) return;
    for (const [index, parts] of rows) {
      const day = days[index] || { on: false, startMinute: 1320, endMinute: 420 };
      const allDay = day.startMinute === day.endMinute;
      parts.on.checked = day.on;
      parts.allDay.checked = allDay;
      parts.node.classList.toggle('is-off', !day.on);
      parts.all.hidden = !day.on;
      parts.times.hidden = !day.on || allDay;
      if (document.activeElement !== parts.start) parts.start.value = clock(day.startMinute);
      if (document.activeElement !== parts.end) parts.end.value = clock(day.endMinute);
    }
  }
  return { show };
}
