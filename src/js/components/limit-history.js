import { element } from './dom.js';
import { agentColor, agentTile } from './ui.js';
import { hiddenUsageHistory, limitName, planUsage, setUsageHistoryShown, usageColumns } from '../core/limit-history.js';

// Dashboard › Usage history: how much of each plan you used out of what was
// available. One card per agent (switched on and off at the top), one column
// per usage window: the whole column is what you could have used, the filled
// part is what you did.

const LIMIT_KEY = 'noai.limitHistory.limit';
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(Math.round(value));
const percent = share => `${Math.round(share * 100)}%`;
const day = at => new Date(at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
const time = at => new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;
const level = share => (share >= .9 ? ' is-bad' : share >= .75 ? ' is-warn' : '');

function span(start, end) {
  if (start === end) return `${day(start)}, ${time(start)}`;
  if (end - start > 86400) return `${day(start)} – ${day(end)}`;
  return `${day(start)}, ${time(start)} – ${day(start) === day(end) ? '' : `${day(end)}, `}${time(end)}`;
}

function columnTitle(column) {
  if (column.by === 'day') return day(column.start);
  if (column.by === 'week') return `${day(column.start)} – ${day(column.end)}`;
  return `${span(column.start, column.end)}${column.current ? ' (now)' : ''}`;
}
function columnValue(column, bucket) {
  const parts = [`${percent(column.share)} used${column.by ? ' on average' : column.current ? ' so far' : ''}`];
  if (column.by) parts.push(plural(column.count, bucket ? 'reading' : 'window'), `highest ${percent(column.peak)}`);
  else if (column.tokens > 0) parts.push(`${compact(column.tokens)} tokens recorded here`);
  return parts.join(' · ');
}

function chart(columns, usage, bucket, focusKey) {
  const wrap = element('div', 'usage-history-chart');
  const axis = element('div', 'usage-history-axis');
  axis.setAttribute('aria-hidden', 'true');
  for (const text of ['100%', '50%', '0%']) axis.append(element('span', '', text));
  const body = element('div', 'usage-history-body');
  body.style.setProperty('--count', String(columns.length));
  const plot = element('div', 'usage-history-plot');
  plot.setAttribute('role', 'group');
  plot.setAttribute('aria-label', 'Share of the limit used. Use the arrow keys to move between columns.');
  const readout = element('p', 'usage-history-readout');
  const title = element('strong'), value = element('span');
  readout.append(title, value);
  const nodes = columns.map((column, index) => {
    const node = element('button', `usage-history-column${level(column.peak)}${column.current ? ' is-current' : ''}`);
    node.type = 'button';
    node.dataset.focus = `${focusKey}|${column.start}`;
    node.setAttribute('aria-label', `${columnTitle(column)}: ${columnValue(column, bucket)}`);
    const track = element('span', 'usage-history-track'), fill = element('span', 'usage-history-fill');
    fill.style.setProperty('height', `${Math.max(column.share > 0 ? 2 : 0, column.share * 100)}%`);
    track.append(fill);
    node.append(track);
    node.addEventListener('pointerenter', () => show(index));
    node.addEventListener('focus', () => show(index));
    node.addEventListener('click', () => show(index));
    return node;
  });
  function show(index) {
    nodes.forEach((node, at) => { node.classList.toggle('is-active', at === index); node.tabIndex = at === index ? 0 : -1; });
    title.textContent = columnTitle(columns[index]);
    value.textContent = columnValue(columns[index], bucket);
  }
  plot.addEventListener('keydown', event => {
    const at = nodes.indexOf(document.activeElement);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: nodes.length - 1 }[event.key];
    if (at < 0 || next === undefined) return;
    event.preventDefault();
    nodes[Math.max(0, Math.min(nodes.length - 1, next))].focus();
  });
  plot.append(...nodes);
  if (columns.length > 1) {
    const average = element('span', 'usage-history-average');
    average.setAttribute('aria-hidden', 'true');
    average.style.setProperty('bottom', `${usage.share * 100}%`);
    plot.append(average);
  }
  const dates = element('div', 'usage-history-dates');
  dates.setAttribute('aria-hidden', 'true');
  const last = columns.at(-1);
  if (columns.length > 1) dates.append(element('span', '', day(columns[0].start)));
  dates.append(element('span', '', last.current ? 'Now' : day(last.start)));
  body.append(plot, dates);
  wrap.append(axis, body);
  show(columns.length - 1);
  return [wrap, readout];
}

function bar(parts, label) {
  const track = element('div', 'usage-history-bar');
  track.setAttribute('role', 'img');
  track.setAttribute('aria-label', label);
  for (const { share, color } of parts) {
    const fill = element('span');
    fill.style.setProperty('width', `${share * 100}%`);
    fill.style.setProperty('background', color);
    track.append(fill);
  }
  return track;
}

export function initLimitHistory(container) {
  // The Dashboard's time frame (`since`…`until`, null = all time / now) and agent filter.
  let history = {}, rows = [], now = 0, since = null, until = null, harness = '', enabled = true;
  let chosen = {};
  try { chosen = JSON.parse(localStorage.getItem(LIMIT_KEY) || '{}') || {}; } catch { /* start over */ }

  const heading = element('div', 'plans-head usage-history-head');
  heading.append(element('h3', '', 'Usage history'), element('p', '', 'How much of each plan you used, out of what was available.'));
  const chips = element('div', 'usage-history-chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Agents shown');
  const total = element('div', 'usage-history-total');
  const grid = element('div', 'usage-history-cards');
  container.replaceChildren(heading, chips, total, grid);

  /** Every agent with something recorded: { id, label, entries }, shortest window first. */
  function agents() {
    const found = new Map();
    for (const [key, entry] of Object.entries(history)) {
      if (harness && entry.provider !== harness) continue;
      if (!(entry.bucket ? entry.levels?.length : entry.cycles?.length || entry.current)) continue;
      if (!found.has(entry.provider)) found.set(entry.provider, { id: entry.provider, label: entry.providerLabel || entry.provider, entries: [] });
      found.get(entry.provider).entries.push({ key, ...entry });
    }
    const list = [...found.values()].sort((a, b) => a.label.localeCompare(b.label));
    for (const agent of list) agent.entries.sort((a, b) => (a.windowSeconds || Infinity) - (b.windowSeconds || Infinity) || a.label.localeCompare(b.label));
    return list;
  }

  function limitPicker(agent, selected) {
    const names = agent.entries.map(entry => limitName(entry, agent.entries));
    if (names.length === 1) return element('span', 'usage-history-limit', names[0]);
    const select = element('select', 'ui-popup');
    select.setAttribute('aria-label', `${agent.label} limit`);
    select.dataset.focus = `limit|${agent.id}`;
    agent.entries.forEach((entry, index) => {
      const option = element('option', '', names[index]);
      option.value = entry.key;
      option.selected = entry === selected;
      select.append(option);
    });
    select.addEventListener('change', () => {
      chosen = { ...chosen, [agent.id]: select.value };
      try { localStorage.setItem(LIMIT_KEY, JSON.stringify(chosen)); } catch { /* not kept */ }
      draw();
    });
    return select;
  }

  function card(agent, entry, usage) {
    const node = element('article', 'usage-history-card');
    node.dataset.provider = agent.id;
    const top = element('div', 'usage-history-card-head');
    top.append(agentTile(agent.id, agent.label, 'is-small'), element('h4', '', agent.label), limitPicker(agent, entry));
    node.append(top);
    if (!usage) {
      node.append(element('p', 'usage-history-note', 'Nothing recorded for this limit in this time frame.'));
      return node;
    }
    const headline = element('p', 'usage-history-headline');
    // The open window first: it's the number Accounts shows. Then how finished windows went.
    if (usage.now != null) headline.append(element('strong', '', percent(usage.now)), element('span', '', 'used so far in this window'));
    if (!usage.current) {
      const past = element('span', usage.now != null ? 'usage-history-past' : '');
      past.append(element('strong', '', percent(usage.share)), element('span', '', entry.bucket ? 'used on average' : usage.count === 1 ? 'used in the last finished window' : 'used on average in finished windows'));
      headline.append(...(usage.now != null ? [past] : past.childNodes));
    }
    node.append(headline);
    const facts = [];
    if (usage.available != null) {
      const about = usage.estimated ? '≈ ' : '';
      facts.push(`${compact(usage.used)} of ${about}${compact(usage.available)} tokens${usage.covered < usage.count ? ` (in ${usage.covered} of ${plural(usage.count, 'window')})` : ''}`);
    }
    facts.push(plural(usage.count, entry.bucket ? 'reading' : usage.current ? 'open window' : 'finished window'));
    if (usage.full) facts.push(`${usage.full} at 95% or more`);
    node.append(element('p', 'usage-history-note', facts.join(' · ')));
    const columns = usageColumns(usage.windows);
    node.append(...chart(columns, usage, entry.bucket, entry.key));
    const each = { day: 'day, averaged', week: 'week, averaged' }[columns[0].by] || (entry.bucket ? 'reading' : 'window');
    node.append(element('p', 'usage-history-key', `Each column is one ${each}.${columns.length > 1 ? ' The dashed line is your average.' : ''}`));
    return node;
  }

  /** All shown agents together, once at least two have token figures to add up. */
  function drawTotal(shown) {
    const known = shown.filter(({ usage }) => usage?.available > 0);
    total.hidden = known.length < 2;
    total.replaceChildren();
    if (total.hidden) return;
    const available = known.reduce((sum, { usage }) => sum + usage.available, 0);
    const used = known.reduce((sum, { usage }) => sum + usage.used, 0);
    const about = known.some(({ usage }) => usage.estimated) ? '≈ ' : '';
    const top = element('div', 'usage-history-total-head');
    top.append(element('strong', '', `${about}${percent(used / available)} used together`), element('span', '', `${compact(used)} of ${about}${compact(available)} tokens`));
    total.append(top, bar(known.map(({ agent, usage }) => ({ share: usage.used / available, color: agentColor(agent.id) })), `${percent(used / available)} of available tokens used`));
  }

  function draw() {
    const all = enabled ? agents() : [];
    container.hidden = !all.length;
    // A redraw keeps the keyboard where it was.
    const focused = container.contains(document.activeElement) ? document.activeElement.dataset.focus : '';
    const off = hiddenUsageHistory();
    const end = until == null ? now : Math.min(until, now);
    chips.replaceChildren(...all.map(agent => {
      const on = !off.includes(agent.id);
      const chip = element('button', 'usage-history-chip');
      chip.type = 'button';
      chip.dataset.focus = `chip|${agent.id}`;
      chip.setAttribute('aria-pressed', String(on));
      chip.title = `${on ? 'Hide' : 'Show'} ${agent.label}. It’s recorded either way.`;
      chip.append(agentTile(agent.id, agent.label, 'is-small'), element('span', '', agent.label));
      chip.addEventListener('click', () => { setUsageHistoryShown(agent.id, !on); draw(); });
      return chip;
    }));
    const shown = all.filter(agent => !off.includes(agent.id)).map(agent => {
      const options = agent.entries.map(entry => ({ agent, entry, usage: planUsage(entry, rows, since, end) }));
      // Your pick, else the limit with the most to show.
      return options.find(option => option.entry.key === chosen[agent.id])
        || options.reduce((best, option) => ((option.usage?.windows.length || 0) > (best.usage?.windows.length || 0) ? option : best));
    });
    drawTotal(shown);
    grid.replaceChildren(...shown.map(({ agent, entry, usage }) => card(agent, entry, usage)));
    if (all.length && !shown.length) grid.append(element('p', 'usage-history-note', 'Choose an agent above to see its history.'));
    if (focused) [...container.querySelectorAll('[data-focus]')].find(node => node.dataset.focus === focused)?.focus({ preventScroll: true });
  }

  function render(next, nextRows = [], at = Date.now() / 1000) {
    history = next || {};
    rows = nextRows;
    now = at;
    draw();
  }
  /** The Dashboard's time frame and agent filter, and whether history is recorded at all. */
  function configure(options) {
    const key = () => JSON.stringify([since, until, harness, enabled]);
    const before = key();
    if ('since' in options) since = options.since ?? null;
    if ('until' in options) until = options.until ?? null;
    if ('harness' in options) harness = options.harness || '';
    if ('enabled' in options) enabled = !!options.enabled;
    if (before === key()) return;
    if (now) draw(); else container.hidden = true;
  }
  return { render, configure };
}
