// Dashboard → Limit history: one small bar chart per tracked limit, a bar per
// window showing how much of it you used, so you can see whether you're
// getting everything your plan allows. A token bucket shows its level instead.
import { element } from './dom.js';
import { cyclesWithTokens, utilization } from '../core/limit-history.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => { const node = document.createElementNS(SVG, tag); for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value)); return node; };
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(Math.round(value));
const when = seconds => new Date(seconds * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const MAX_BARS = 30;

function describe(cycle) {
  const parts = [`${when(cycle.start)} – ${when(cycle.end)}${cycle.current ? ' (now)' : ''}`, `${Math.round(cycle.peak)}% used`];
  parts.push(cycle.used ? `${compact(cycle.used)} tokens used` : 'no tokens recorded here');
  if (cycle.left != null) parts.push(`${cycle.estimated ? '≈' : ''}${compact(cycle.left)} tokens ${cycle.current ? 'left' : 'left unused'}`);
  return parts;
}

function barChart(cycles) {
  const shown = cycles.slice(-MAX_BARS);
  const width = 560, height = 120, top = 8, bottom = 18, left = 34;
  const plot = height - top - bottom;
  const step = (width - left) / Math.max(shown.length, 8);
  const bar = Math.max(4, Math.min(22, step - 4));
  const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'limit-history-chart', role: 'img', 'aria-label': 'Share of each window used, oldest first' });
  for (const share of [0, 50, 100]) {
    const y = top + plot * (1 - share / 100);
    chart.append(svg('line', { x1: left, x2: width, y1: y, y2: y, class: share === 0 ? 'limit-history-base' : 'limit-history-grid' }));
    const label = svg('text', { x: left - 6, y: y + 3, class: 'limit-history-axis', 'text-anchor': 'end' }); label.textContent = `${share}%`; chart.append(label);
  }
  shown.forEach((cycle, index) => {
    const x = left + index * step + (step - bar) / 2;
    const used = plot * Math.min(100, cycle.peak) / 100;
    const group = svg('g', { class: `limit-history-bar${cycle.current ? ' is-current' : ''}`, tabindex: 0, role: 'img', 'aria-label': describe(cycle).join(', ') });
    // The whole window as a faint track, the used share filled; rounded at the data end.
    group.append(svg('rect', { x, y: top, width: bar, height: plot, rx: 3, class: 'limit-history-track' }));
    if (used > 0) group.append(svg('rect', { x, y: top + plot - used, width: bar, height: used, rx: Math.min(3, used / 2), class: 'limit-history-used' }));
    group.append(svg('rect', { x: x - (step - bar) / 2, y: top, width: step, height: plot, class: 'limit-history-hit' }));
    group.dataset.tip = describe(cycle).join('\n');
    chart.append(group);
  });
  const last = shown.at(-1);
  if (last) { const label = svg('text', { x: width, y: height - 4, class: 'limit-history-axis', 'text-anchor': 'end' }); label.textContent = last.current ? 'now' : when(last.end); chart.append(label); }
  const first = shown[0];
  if (first && shown.length > 1) { const label = svg('text', { x: left, y: height - 4, class: 'limit-history-axis' }); label.textContent = when(first.start); chart.append(label); }
  return chart;
}

function bucketChart(levels, limit) {
  const width = 560, height = 80, top = 6, bottom = 14;
  const plot = height - top - bottom;
  const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'limit-history-chart', role: 'img', 'aria-label': 'Token bucket level over time' });
  chart.append(svg('line', { x1: 0, x2: width, y1: top + plot, y2: top + plot, class: 'limit-history-base' }));
  const from = levels[0].at, to = Math.max(levels.at(-1).at, from + 1);
  const points = levels.map(level => `${((level.at - from) / (to - from) * width).toFixed(1)},${(top + plot * Math.min(100, level.used) / 100).toFixed(1)}`);
  chart.append(svg('polyline', { points: points.join(' '), class: 'limit-history-level' }));
  const label = svg('text', { x: width, y: height - 2, class: 'limit-history-axis', 'text-anchor': 'end' }); label.textContent = limit ? `full = ${compact(limit)} tokens` : ''; chart.append(label);
  return chart;
}

function table(cycles) {
  const details = element('details', 'limit-history-table');
  details.append(element('summary', '', 'Show as a table'));
  const grid = element('table');
  const head = element('tr'); for (const name of ['Window', 'Used', 'Tokens used', 'Tokens left']) head.append(element('th', '', name));
  grid.append(head);
  for (const cycle of [...cycles].reverse()) {
    const row = element('tr');
    row.append(element('td', '', `${when(cycle.start)} – ${when(cycle.end)}${cycle.current ? ' (now)' : ''}`), element('td', '', `${Math.round(cycle.peak)}%`), element('td', '', cycle.used ? compact(cycle.used) : '—'), element('td', '', cycle.left == null ? '—' : `${cycle.estimated ? '≈' : ''}${compact(cycle.left)}`));
    grid.append(row);
  }
  details.append(grid);
  return details;
}

export function initLimitHistory(container) {
  const tip = element('div', 'limit-history-tip'); tip.hidden = true; tip.setAttribute('role', 'tooltip');
  const show = target => {
    const group = target.closest?.('.limit-history-bar');
    if (!group) { tip.hidden = true; return; }
    tip.replaceChildren(...group.dataset.tip.split('\n').map((line, index) => element(index ? 'span' : 'strong', '', line)));
    tip.hidden = false;
    const box = group.getBoundingClientRect(), host = container.getBoundingClientRect();
    tip.style.left = `${Math.min(host.width - 230, Math.max(0, box.left - host.left + box.width / 2 - 110))}px`;
    tip.style.top = `${box.top - host.top - tip.offsetHeight - 8}px`;
  };
  container.addEventListener('pointerover', event => show(event.target));
  container.addEventListener('pointerleave', () => { tip.hidden = true; });
  container.addEventListener('focusin', event => show(event.target));
  container.addEventListener('focusout', () => { tip.hidden = true; });

  function render(history, rows = [], now = Date.now() / 1000) {
    const entries = Object.values(history || {}).filter(entry => entry.bucket ? entry.levels?.length > 1 : (entry.cycles?.length || entry.current));
    container.hidden = !entries.length;
    if (!entries.length) return;
    const heading = element('div', 'plans-head limit-history-head');
    heading.append(element('h3', '', 'Limit history'), element('p', '', 'How much of each limit you used, window by window. Tall bars mean you got the most out of your plan; short ones left tokens unused.'));
    const grid = element('div', 'limit-history-grid-cards');
    entries.sort((a, b) => a.providerLabel.localeCompare(b.providerLabel) || (a.windowSeconds || Infinity) - (b.windowSeconds || Infinity));
    // Limits with no finished window yet share one card until they have a bar to show.
    const collecting = entries.filter(entry => !entry.bucket && !entry.cycles?.length);
    for (const entry of entries.filter(item => !collecting.includes(item))) {
      const card = element('article', 'limit-history-card');
      const title = element('h4', '');
      title.append(element('span', '', entry.providerLabel), element('span', 'limit-history-limit', entry.label));
      card.append(title);
      if (entry.bucket) {
        const latest = entry.levels.at(-1);
        card.append(element('p', 'limit-history-summary', `${latest.remaining != null ? `${compact(latest.remaining)} tokens in the bucket now` : 'Level now'} · ${Math.round(100 - latest.used)}% full`), bucketChart(entry.levels, entry.limit));
        grid.append(card);
        continue;
      }
      const cycles = cyclesWithTokens(entry, rows, now);
      const stats = utilization(cycles);
      const current = cycles.find(cycle => cycle.current);
      const lines = [];
      if (stats) lines.push(`${Math.round(stats.average)}% used on average over ${stats.windows} window${stats.windows === 1 ? '' : 's'}`, `${stats.full} used up`);
      if (stats?.left != null) lines.push(`${stats.estimated ? '≈' : ''}${compact(stats.left)} tokens left unused`);
      if (current) lines.push(`now ${Math.round(current.peak)}%${current.left != null ? `, ${current.estimated ? '≈' : ''}${compact(current.left)} left` : ''}`);
      card.append(element('p', 'limit-history-summary', lines.join(' · ') || 'Collecting: a bar appears for each window as it ends.'), barChart(cycles), table(cycles));
      grid.append(card);
    }
    if (collecting.length) {
      const card = element('article', 'limit-history-card limit-history-collecting');
      card.append(element('h4', '', 'Still collecting'), element('p', 'limit-history-summary', 'A bar appears for each limit once a window ends. Using the agent fills them in.'));
      const list = element('ul');
      for (const entry of collecting) {
        const item = element('li', '', `${entry.providerLabel} · ${entry.label} `);
        item.append(element('span', '', entry.current ? `now ${Math.round(entry.current.peak)}%` : ''));
        list.append(item);
      }
      card.append(list);
      grid.append(card);
    }
    container.replaceChildren(heading, grid, tip);
  }
  return { render };
}
