// The Jobs page: what needs you, what's running and what's unread side by side,
// then the coming week as a grid. Repeating jobs come first, one-time jobs under
// them. Ended jobs have a tab of their own. Drawn by scheduled-tasks.js, which owns the data.
import { getHarness } from '../core/catalog.js';
import { costTitle, groupCostText, unpricedNote } from '../core/pricing.js';
import { clock, dayStart, jobWeek } from '../core/job-week.js';
import { basename, element } from './dom.js';
import { icon as uiIcon } from './ui.js';

const $ = selector => document.querySelector(selector);
const PROBLEM = new Set(['failed', 'needs_attention']);
const SEARCH_FROM = 20;
const ICONS = {
  // The two marks are drawn whole, ring and all, so nothing can sit off-centre in them.
  repeat: ['M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 0 0 0-21z', 'M7 11.5V11a2.2 2.2 0 0 1 2.2-2.2H17', 'M14.8 6.6L17 8.8 14.8 11', 'M17 12.5v.5a2.2 2.2 0 0 1-2.2 2.2H7', 'M9.2 17.4L7 15.2 9.2 13'],
  once: ['M6 1.5h12A4.5 4.5 0 0 1 22.5 6v12a4.5 4.5 0 0 1-4.5 4.5H6A4.5 4.5 0 0 1 1.5 18V6A4.5 4.5 0 0 1 6 1.5z', 'M9.8 9l2.7-2v10'],
  play: ['M8 5.5v13l10.5-6.5z'],
  alert: ['M12 8v5', 'M12 16.5v.01', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
  pause: ['M9 6v12', 'M15 6v12'],
  wait: ['M6 3h12', 'M6 21h12', 'M7 3c0 5 10 6 10 9s-10 4-10 9', 'M17 3c0 5-10 6-10 9s10 4 10 9'],
  done: ['M5 12.5l4.5 4.5L19 7.5'],
  previous: ['M15 6l-6 6 6 6'],
  next: ['M9 6l6 6-6 6'],
};
function glyph(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[kind]) { const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.append(path); }
  return svg;
}
/** The mark that tells repeating (a round loop) from one-time (a square 1). */
function kindMark(task) {
  const mark = element('span', `job-kind is-${task.intervalSeconds ? 'repeat' : 'once'}`);
  mark.setAttribute('aria-hidden', 'true');
  mark.append(glyph(task.intervalSeconds ? 'repeat' : 'once'));
  return mark;
}

const dateLabel = (at, options) => new Date(at * 1000).toLocaleDateString(undefined, options);
/** "6 PM", "yesterday 6 PM", "Sat 6 PM", "Dec 3", in the past. */
function pastTime(at, now) {
  if (at >= dayStart(now)) return clock(at);
  if (at >= dayStart(now, -1)) return `yesterday ${clock(at)}`;
  if (at >= dayStart(now, -6)) return `${dateLabel(at, { weekday: 'short' })} ${clock(at)}`;
  return farDate(at, now);
}
function farDate(at, now, weekday = false) {
  const sameYear = new Date(at * 1000).getFullYear() === new Date(now * 1000).getFullYear();
  // Next January is plain from December; a date a year away isn't.
  const year = !sameYear && Math.abs(at - now) > 300 * 86400;
  return dateLabel(at, { ...(weekday && !year ? { weekday: 'short' } : {}), month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
}
function length(seconds) {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} sec`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.floor(seconds / 3600)}h ${Math.round(seconds % 3600 / 60)}m`;
}
function typicalLength(runs, runStatus) {
  const took = runs.filter(run => run.finishedAt && runStatus(run) === 'completed').map(run => run.finishedAt - run.startedAt).sort((a, b) => a - b);
  return took.length ? took[took.length >> 1] : null;
}

const FILTERS = [
  ['all', 'Current', job => job.phase !== 'done'],
  ['attention', 'Needs you', job => job.phase === 'you'],
  ['unread', 'Unread', job => job.unread],
  ['running', 'Running', job => job.phase === 'run'],
  ['waiting', 'Waiting', job => job.phase === 'wait'],
  ['repeat', 'Repeats', job => !!job.task.intervalSeconds && job.phase !== 'done'],
  ['once', 'One time', job => !job.task.intervalSeconds && job.phase !== 'done'],
  ['paused', 'Paused', job => job.phase === 'off'],
  ['finished', 'Finished', job => job.phase === 'done'],
];
// Jobs on one page of each part.
const PAGE = { alerts: 3, running: 3, unread: 5, repeats: 20, 'one-time': 20, finished: 20 };

export function createJobsBoard({ runsOf, usageOf, latestRun, runStatus, statusText, intervalLabel, seen, isStopping, openJob, rowActions, resumeButton, stopButtons, retryButton, showForm, button, onRead }) {
  let filter = 'all', query = '', tasks = [], errors = new Map(), signature = '';
  const pageOf = new Map();
  let undoRead = null, undoTimer = null;

  function phase(task, run) {
    const status = task.status === 'running' && run ? runStatus(run) : task.status;
    if (status === 'running') return 'run';
    if (status === 'waiting') return 'wait';
    if (status === 'paused') return 'off';
    if (['cancelled', 'completed'].includes(status)) return 'done';
    return PROBLEM.has(status) || run && PROBLEM.has(runStatus(run)) ? 'you' : 'sched';
  }
  function describe(task, now) {
    const run = latestRun(task);
    const at = run?.finishedAt || run?.startedAt || 0;
    return { task, run, at, phase: phase(task, run), unread: !!seen?.isUnseen(task), ...jobWeek(task, run, now) };
  }
  function matches({ task }) {
    return !query || [task.title, task.prompt, task.projectPath, getHarness(task.harness)?.label, task.model].some(text => String(text || '').toLowerCase().includes(query));
  }
  const problem = job => statusText(PROBLEM.has(job.task.status) ? job.task.status : runStatus(job.run));
  const small = (...parts) => { const node = element('small'); node.append(...parts); return node; };
  const count = value => element('span', 'job-count', String(value));
  function openButton(job, className, key) {
    const node = element('button', className);
    node.type = 'button'; node.dataset.key = `${key}:${job.task.id}`;
    node.addEventListener('click', () => openJob(job.task));
    return node;
  }

  /** The last thing the run said, as one plain line. */
  function resultLine({ task, run }) {
    const said = [...(run?.events || [])].reverse().find(event => ['text', 'error'].includes(event.type) && event.text?.trim())?.text || run?.result || task.lastResult;
    if (typeof said !== 'string') return '';
    const lines = said.split('\n').filter(line => line.trim());
    // A heading ("Summary") says less than the line under it.
    const line = lines.find(item => !/^\s*#/.test(item)) || lines[0] || '';
    return line.replace(/^[\s#>*-]+|[*`]+/g, '').trim().slice(0, 200);
  }

  /** One page of `items` and, when there are more, arrows to the others. */
  function paged(id, items, size, draw) {
    const pages = Math.max(1, Math.ceil(items.length / size)), page = Math.min(pageOf.get(id) || 0, pages - 1), first = page * size;
    pageOf.set(id, page);
    const nodes = items.slice(first, first + size).map(draw);
    if (pages === 1) return nodes;
    const nav = element('nav', 'job-pager'), last = Math.min(first + size, items.length);
    nav.setAttribute('aria-label', `${id[0].toUpperCase()}${id.slice(1)} pages`);
    const arrow = (kind, label, target) => {
      const node = button('', () => { pageOf.set(id, target); render(tasks, errors, true); }, 'job-pager-arrow');
      node.append(glyph(kind)); node.title = label; node.setAttribute('aria-label', label);
      node.dataset.key = `page:${id}:${kind}`; node.disabled = target < 0 || target >= pages;
      return node;
    };
    const where = element('span', '', `${first + 1 === last ? last : `${first + 1}–${last}`} of ${items.length}`);
    // Unread results on the other pages would otherwise go unnoticed.
    const unread = items.filter((job, index) => job.unread && (index < first || index >= last)).length;
    if (unread && id !== 'unread') where.append(` · ${unread} more unread`);
    nav.append(arrow('previous', 'Previous page', page - 1), where, arrow('next', 'Next page', page + 1));
    return [...nodes, nav];
  }

  // ---- What's happening now ----
  function problemCard(job, index, now) {
    const card = element('div', `job-alert${index ? ' is-small' : ''}`);
    const main = openButton(job, 'job-alert-open', 'alert');
    const line = resultLine(job);
    const when = small(element('b', '', `${problem(job)}${job.at ? ` ${pastTime(job.at, now)}` : ''}`));
    if (job.unread) when.append(' ', element('span', 'job-alert-unread', 'Unread'));
    main.append(when, element('strong', '', job.task.title), ...(line ? [element('span', 'job-alert-line', line)] : []), small(kindMark(job.task), intervalLabel(job.task.intervalSeconds)));
    card.append(main);
    const actions = element('div', 'job-alert-actions');
    const again = retryButton(job.task);
    if (again) { again.textContent = 'Try again'; again.dataset.key = `retry:${job.task.id}`; actions.append(again); }
    if (job.unread) { const read = button('Mark as read', () => markRead(job)); read.dataset.key = `alert-read:${job.task.id}`; actions.append(read); }
    if (actions.childElementCount) card.append(actions);
    return card;
  }
  function runningItem(job, _, now) {
    const item = element('div', 'job-live');
    const main = openButton(job, 'job-live-open', 'live');
    const usual = typicalLength(runsOf(job.task), runStatus);
    main.append(element('strong', '', job.task.title), small(kindMark(job.task), `${intervalLabel(job.task.intervalSeconds)}${job.run ? `, started ${pastTime(job.run.startedAt, now)}` : ''}`));
    if (isStopping(job.run)) main.append(small('Stopping…'));
    else if (job.run) main.append(small(`${length(now - job.run.startedAt)} so far${usual == null ? '' : `, usually ${length(usual)}`}`));
    item.append(main);
    const stops = stopButtons(job.task, ' is-compact');
    if (stops.length) { const row = element('div', 'job-live-actions'); row.append(...stops); item.append(row); }
    return item;
  }
  function unreadItem(job, _, now) {
    const item = element('div', 'job-inbox-item');
    const main = openButton(job, 'job-inbox-open', 'unread');
    const status = job.run && runStatus(job.run) !== 'completed' ? statusText(runStatus(job.run)).toLowerCase() : job.task.intervalSeconds ? 'ran' : 'finished';
    main.append(element('span', 'job-unseen-dot'), element('strong', '', job.task.title), small(kindMark(job.task), `${status}${job.at ? ` ${pastTime(job.at, now)}` : ''}`));
    const read = element('button', 'job-inbox-read');
    read.type = 'button'; read.title = 'Mark as read'; read.dataset.key = `read:${job.task.id}`;
    read.setAttribute('aria-label', `Mark ${job.task.title} as read`);
    read.append(uiIcon('done'));
    read.addEventListener('click', () => {
      const at = [...item.parentElement.querySelectorAll('.job-inbox-item')].indexOf(item);
      markRead(job);
      // The keyboard stays in the list, on the next one.
      const rest = document.querySelectorAll('#job-now .job-inbox-read');
      rest[Math.min(at, rest.length - 1)]?.focus({ preventScroll: true });
    });
    item.append(main, read);
    return item;
  }
  function markRead(job) { if (seen.markSeen(job.task)) onRead(); }
  function markAllRead(jobs) {
    if (!seen.markAll(jobs.map(job => job.task))) return;
    undoRead = jobs.map(job => job.task.id);
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undoRead = null; onRead(); }, 8000);
    onRead();
    $('#job-inbox-undo')?.focus({ preventScroll: true });
  }
  function renderNow(jobs, shown, now) {
    const unread = jobs.filter(job => job.unread);
    // Something new since: the undo no longer describes what's on screen.
    if (unread.length) { undoRead = null; clearTimeout(undoTimer); }
    const newest = (a, b) => b.at - a.at;
    // A one-time job that failed leaves once you've read it; one that repeats stays until it works.
    const problems = shown.filter(job => job.phase === 'you' && (job.unread || job.task.intervalSeconds)).sort((a, b) => b.unread - a.unread || newest(a, b));
    const running = shown.filter(job => job.phase === 'run').sort(newest);
    const others = shown.filter(job => job.unread && job.phase !== 'you').sort(newest);
    const columns = [];
    if (problems.length) {
      const column = element('section', 'job-alerts'); column.setAttribute('aria-label', 'Needs you');
      column.append(...paged('alerts', problems, PAGE.alerts, (job, index) => problemCard(job, index, now)));
      columns.push(column);
    }
    if (running.length) {
      const column = element('section', 'job-running'), title = element('h3');
      title.append(glyph('play'), 'Running now ', count(running.length));
      column.append(title, ...paged('running', running, PAGE.running, (job, index) => runningItem(job, index, now)));
      columns.push(column);
    }
    if (others.length || undoRead) {
      const column = element('section', 'job-inbox'), title = element('h3');
      column.id = 'job-inbox';
      if (others.length) {
        const all = button('Mark all as read', () => markAllRead(unread), 'text-button'); all.dataset.key = 'read-all';
        title.append(problems.some(job => job.unread) ? 'Other unread results ' : 'Unread results ', count(others.length), all);
      } else {
        const undo = button('Undo', () => { const ids = undoRead; undoRead = null; clearTimeout(undoTimer); seen.markUnseen(ids); onRead(); }, 'text-button');
        undo.id = 'job-inbox-undo'; undo.dataset.key = 'undo';
        title.className = 'is-cleared';
        title.append(`Marked ${undoRead.length} as read `, undo);
      }
      column.append(title, ...paged('unread', others, PAGE.unread, (job, index) => unreadItem(job, index, now)));
      columns.push(column);
    }
    const box = $('#job-now');
    box.hidden = !columns.length;
    box.className = `job-now is-${columns.length}`;
    box.replaceChildren(...columns);
  }

  // ---- The week ----
  function state(kind, icon, text, extra = '') {
    const node = element('span', `job-state is-${kind}`), label = element('b');
    label.append(...(icon ? [glyph(icon)] : []), text);
    node.append(label, ...(extra ? [element('span', '', extra)] : []));
    return node;
  }
  function todayCell(job, now) {
    const { today, run, at } = job;
    const next = today.count ? `next ${clock(today.at)}` : '';
    if (job.phase === 'run') return state('run', 'play', isStopping(run) ? 'Stopping…' : 'Running', next);
    if (job.phase === 'you') return state('you', 'alert', problem(job), next);
    if (job.phase === 'wait') {
      const until = run?.retryAt;
      return state('wait', 'wait', until > now ? `Waiting until ${until < dayStart(now, 1) ? clock(until) : `${dateLabel(until, { weekday: 'short' })} ${clock(until)}`}` : 'Waiting for reset');
    }
    if (today.count) {
      const node = element('span', 'job-state');
      node.append(element('span', 'job-pad', today.at <= now ? 'Due now' : job.task.offHoursOnly ? 'Off hours' : clock(today.at)));
      if (today.count > 1) node.append(element('span', '', `+${today.count - 1} more`));
      return node;
    }
    return at >= dayStart(now) ? element('small', 'job-ran', `Ran ${clock(at)}`) : '';
  }
  function nextWords(job, now) {
    if (job.phase !== 'sched' || job.next == null) return '';
    if (job.next < dayStart(now, 1)) return '';
    if (job.next < dayStart(now, 2)) return `Tomorrow ${clock(job.next)}`;
    if (job.next < dayStart(now, 7)) return `${dateLabel(job.next, { weekday: 'short' })} ${clock(job.next)}`;
    return farDate(job.next, now, true);
  }
  /** "Paused, usually 9 AM": when it would run, as far as its schedule says one time. */
  function pausedWords({ task }, now) {
    const at = task.nextRunAt, every = task.intervalSeconds;
    if (!Number.isFinite(at) || task.offHoursOnly) return 'Paused';
    if (every) {
      if (every % 86400) return 'Paused';
      const weekday = every % (7 * 86400) === 0 ? `${dateLabel(at, { weekday: 'short' })} ` : '';
      return `Paused, usually ${weekday}${clock(at)}`;
    }
    if (at < now) return `Paused, was due ${pastTime(at, now)}`;
    return `Paused, due ${at < dayStart(now, 1) ? clock(at) : at < dayStart(now, 2) ? `tomorrow ${clock(at)}` : at < dayStart(now, 7) ? `${dateLabel(at, { weekday: 'short' })} ${clock(at)}` : farDate(at, now, true)}`;
  }
  const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  /** What a job has used over all its runs: its cost, then its tokens. */
  function usageCell(task) {
    const cell = element('span', 'job-week-used'), used = usageOf(task), runs = runsOf(task).length;
    if (!used || !runs) return cell;
    if (!used.reported) { cell.classList.add('is-unknown'); cell.append(small('Not reported')); cell.title = 'The agent hasn’t reported any tokens for this job.'; return cell; }
    cell.append(element('b', '', groupCostText(used)), small(`${compact(used.tokens)} tokens`));
    cell.title = [`${runs === 1 ? '1 run' : `All ${runs} runs`}: ${compact(used.input)} tokens in, ${compact(used.output)} out.`, costTitle(used), unpricedNote(used)].filter(Boolean).join(' ');
    return cell;
  }
  function row(job, now) {
    const { task } = job, ended = job.phase === 'done';
    const wrap = element('div', `job-week-row is-${task.intervalSeconds ? 'repeat' : 'once'} is-${job.phase}${job.unread ? ' is-unread' : ''}`);
    const main = openButton(job, 'job-week-grid job-week-open', 'row');
    const name = element('span', 'job-week-name');
    if (job.unread) { const dot = element('span', 'job-unseen-dot'); dot.title = 'New result since you last opened this job'; name.append(dot); }
    name.append(element('strong', 'job-row-title', task.title));
    const agent = getHarness(task.harness)?.label || task.harness || '';
    const details = [
      task.intervalSeconds ? intervalLabel(task.intervalSeconds) : ended ? 'One time' : '',
      task.offHoursOnly && !ended ? 'off hours only' : '',
      job.phase === 'wait' ? `${agent} limit or connection` : '',
      task.dangerouslyBypassPermissions && !ended ? 'permission bypass' : '',
    ].filter(Boolean);
    if (details.length) name.append(small(details.join(' · ')));
    main.title = [agent, task.projectPath ? basename(task.projectPath) : ''].filter(Boolean).join(' · ');
    const today = element('span', 'job-week-today');
    if (ended) {
      const cancelled = task.status === 'cancelled';
      today.append(state(cancelled ? 'off' : 'done', cancelled ? null : 'done', cancelled ? 'Cancelled' : 'Succeeded', job.at ? `${cancelled ? 'last ran ' : ''}${pastTime(job.at, now)}` : ''));
      main.append(name, today);
    } else if (job.phase === 'off') {
      // One band across the week; Resume sits on its end, outside the row's own button.
      today.className = 'job-week-paused';
      today.append(glyph('pause'), element('span', '', pausedWords(job, now)));
      main.append(name, today);
    } else {
      const cell = todayCell(job, now);
      today.append(cell);
      main.append(name, today);
      for (const day of job.week) {
        const node = element('span', `job-week-day${day.span > 1 ? ` is-span-${day.span}` : ''}`);
        if (day.count) node.append(element('span', day.span > 1 ? 'job-band' : 'job-pad', day.label));
        main.append(node);
      }
      const later = element('span', 'job-week-day is-later');
      if (job.later != null) later.append(element('span', 'job-pad', farDate(job.later, now, true)));
      main.append(later, element('span', 'job-week-next', nextWords(job, now)));
    }
    const used = usageCell(task);
    main.append(used);
    // Read out as a sentence; the cells only make sense next to the day headings.
    const words = nextWords(job, now) || (job.today.count ? `today ${clock(job.today.at)}` : '');
    main.setAttribute('aria-label', [task.title, job.unread ? 'unread' : '', task.intervalSeconds ? intervalLabel(task.intervalSeconds) : 'One time', job.phase === 'sched' ? (words ? `next ${words}` : '') : today.textContent, used.childElementCount ? `used ${[...used.children].map(node => node.textContent).join(', ')}` : ''].filter(Boolean).join(', '));
    wrap.append(main);
    const again = job.phase === 'off' ? resumeButton(task) : null;
    if (again) {
      again.prepend(glyph('play')); again.dataset.key = `resume:${task.id}`;
      again.setAttribute('aria-label', `Resume ${task.title}`);
      wrap.append(again);
    }
    const tools = element('div', 'job-row-tools');
    tools.append(...rowActions(task));
    if (tools.childElementCount) wrap.append(tools);
    return wrap;
  }
  function section(id, label, jobs, now) {
    if (!jobs.length) return null;
    const node = element('section', `job-week-section is-${id}`), title = element('h3');
    title.id = `job-section-${id}`;
    node.setAttribute('aria-labelledby', title.id);
    if (id === 'finished') title.append(glyph('done')); else title.append(kindMark({ intervalSeconds: id === 'repeat' ? 1 : 0 }));
    title.append(label, ' ', count(jobs.length));
    const name = { repeat: 'repeats', once: 'one-time', finished: 'finished' }[id];
    node.append(title, ...paged(name, jobs, PAGE[name], job => row(job, now)));
    return node;
  }
  function weekHead(now) {
    const head = element('div', 'job-week-grid job-week-head');
    head.setAttribute('aria-hidden', 'true');
    const cell = (className, label, detail) => { const node = element('span', className); node.append(element('b', '', label), ...(detail ? [' ', small(detail)] : [])); return node; };
    head.append(element('span'), cell('job-week-today', 'Today', `${dateLabel(now, { weekday: 'short' })} ${new Date(now * 1000).getDate()}, ${clock(now)}`));
    for (let day = 1; day < 7; day++) { const at = dayStart(now, day); head.append(cell('', dateLabel(at, { weekday: 'short' }), String(new Date(at * 1000).getDate()))); }
    head.append(cell('is-later', 'Later'), cell('job-week-used', 'Used so far'));
    return head;
  }
  const RANK = { you: 0, run: 1, wait: 2, sched: 3, off: 4 };
  function renderWeek(shown, now) {
    const coming = (a, b) => RANK[a.phase] - RANK[b.phase] || (a.next ?? Infinity) - (b.next ?? Infinity) || a.task.title.localeCompare(b.task.title);
    const current = shown.filter(job => job.phase !== 'done');
    const repeats = current.filter(job => job.task.intervalSeconds).sort(coming), once = current.filter(job => !job.task.intervalSeconds).sort(coming);
    const finished = shown.filter(job => job.phase === 'done').sort((a, b) => b.at - a.at || (b.task.createdAt || 0) - (a.task.createdAt || 0));
    const box = element('div', 'job-week');
    if (current.length) box.append(weekHead(now));
    box.append(...[section('repeat', 'Repeats', repeats, now), section('once', 'One time', once, now), section('finished', 'Finished', finished, now)].filter(Boolean));
    if (!shown.length) box.append(element('p', 'job-week-empty', query ? `No jobs match “${query}”.` : filter === 'attention' ? 'Nothing needs you. Nice.' : filter === 'unread' ? 'You’ve read every result.' : filter === 'running' ? 'Nothing is running right now.' : filter === 'finished' ? 'Jobs that have ended will show up here.' : filter === 'all' ? 'No current jobs. The ones that have ended are under Finished.' : 'No jobs here.'));
    $('#scheduled-list').replaceChildren(box);
  }

  function renderFilters(jobs) {
    const box = $('#job-filters');
    box.hidden = !jobs.length;
    const scrolled = box.scrollLeft;
    box.replaceChildren(...FILTERS.map(([id, label, test]) => [id, label, jobs.filter(test).length]).filter(([id, , total]) => ['all', 'finished', filter].includes(id) || total).map(([id, label, total]) => {
      const chip = button('', () => { filter = id; pageOf.clear(); render(tasks, errors, true); }, `job-filter is-${id}${filter === id ? ' is-selected' : ''}`);
      chip.dataset.key = `filter:${id}`;
      chip.setAttribute('aria-pressed', String(filter === id));
      if (['repeat', 'once'].includes(id)) chip.append(kindMark({ intervalSeconds: id === 'repeat' ? 1 : 0 }));
      chip.append(label, ' ', count(total));
      return chip;
    }));
    // In a narrow window the tabs scroll sideways: stay put, with the chosen one in view.
    box.scrollLeft = scrolled;
    const chosen = box.querySelector('.is-selected');
    if (chosen && chosen.offsetWidth) {
      const strip = box.getBoundingClientRect(), tab = chosen.getBoundingClientRect();
      if (tab.right > strip.right) box.scrollLeft += tab.right - strip.right + 3;
      else if (tab.left < strip.left) box.scrollLeft -= strip.left - tab.left + 3;
    }
  }

  $('#job-search').addEventListener('input', event => { query = event.target.value.trim().toLowerCase(); pageOf.clear(); render(tasks, errors, true); });

  function render(list, runErrors, force = false) {
    tasks = list; errors = runErrors;
    const now = Math.floor(Date.now() / 1000);
    // The minute is part of it: times and "so far" move on by themselves.
    const next = JSON.stringify([Math.floor(now / 60), tasks, tasks.map(runsOf), tasks.map(usageOf), [...errors], seen?.version()]);
    if (!force && next === signature) return;
    signature = next;
    // Redrawing while a job runs must not throw the keyboard back to the top.
    const held = document.activeElement?.closest('#job-filters, #job-now, #scheduled-list') ? document.activeElement : null;
    const key = held?.dataset.key, tap = held?.dataset.twoTap;
    const jobs = tasks.map(task => describe(task, now));
    renderFilters(jobs);
    $('#job-search-wrap').hidden = jobs.length <= SEARCH_FROM && !query;
    if (!jobs.length) {
      $('#job-now').hidden = true; $('#job-now').replaceChildren();
      const empty = element('div', 'job-week job-week-blank');
      empty.append(element('h3', '', 'No jobs yet'), element('p', '', 'Hand an agent something to do now, later, or every day. It keeps going even when Noai is closed.'), button('Create a job', () => showForm(), 'primary-button'));
      $('#scheduled-list').replaceChildren(empty);
      return;
    }
    // Unread results show under Current even when their job has ended, and a search there finds ended jobs too.
    const found = jobs.filter(matches), picked = found.filter(FILTERS.find(([id]) => id === filter)[2]);
    renderNow(jobs, filter === 'all' ? found : filter === 'finished' ? [] : picked, now);
    renderWeek(filter === 'all' && query ? found : picked, now);
    if (held && !held.isConnected && (key || tap)) {
      const again = document.querySelector(`#view-jobs [data-${key ? 'key' : 'two-tap'}="${CSS.escape(key || tap)}"]`);
      // On the last page the arrow you pressed is off; the other one isn't.
      (again?.disabled ? again.parentElement.querySelector('button:not(:disabled)') : again)?.focus({ preventScroll: true });
    }
  }
  return { render };
}
