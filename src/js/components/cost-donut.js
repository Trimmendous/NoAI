// Dashboard › Where the money goes: a donut of what the selection cost, split
// into fresh input, cache reads, cache writes and output. Costs an agent
// reported itself can't be split, so they're one grey slice. The legend beside
// it gives every part's amount and share, and a table has the exact values.
import { element } from './dom.js';
import { formatCost } from '../core/pricing.js';

/** In ring order: no two neighbours (the last touches the first) share a look. */
export const COST_PARTS = [
  ['input', 'Fresh input'],
  ['cacheRead', 'Cache reads'],
  ['cacheWrite', 'Cache writes'],
  ['output', 'Output'],
  ['recorded', 'Reported by agents (not split)'],
];

function svgNode(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/** The parts with a cost, largest share first only in the legend; the ring keeps COST_PARTS order. */
export function costSlices(split) {
  const total = COST_PARTS.reduce((sum, [key]) => sum + Math.max(0, split?.[key] || 0), 0);
  return {
    total,
    slices: COST_PARTS.map(([key, label]) => ({ key, label, amount: Math.max(0, split?.[key] || 0) }))
      .filter(slice => slice.amount > 0)
      .map(slice => ({ ...slice, share: total ? slice.amount / total : 0 })),
  };
}

const percent = share => share >= 0.995 ? '100%' : share < 0.001 ? '<0.1%' : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;

/** An arc of the ring from `start` to `end` (fractions of a turn, 0 at 12 o'clock). */
function arc(start, end, outer, inner, c) {
  const point = (fraction, radius) => {
    const angle = fraction * 2 * Math.PI - Math.PI / 2;
    return [c + radius * Math.cos(angle), c + radius * Math.sin(angle)];
  };
  const large = end - start > 0.5 ? 1 : 0;
  const [x1, y1] = point(start, outer), [x2, y2] = point(end, outer);
  const [x3, y3] = point(end, inner), [x4, y4] = point(start, inner);
  return `M${x1} ${y1}A${outer} ${outer} 0 ${large} 1 ${x2} ${y2}L${x3} ${y3}A${inner} ${inner} 0 ${large} 0 ${x4} ${y4}Z`;
}

export function renderCostDonut(container, report, { note = '' } = {}) {
  container.replaceChildren();
  const { total, slices } = costSlices(report.costSplit);
  if (!total) {
    container.append(element('p', 'metrics-empty', report.usageReports ? 'No cost for this selection: these models have no price, or run on this computer.' : 'No usage in this selection yet.'));
    return;
  }
  const size = 220, c = size / 2, outer = 104, inner = 66;
  const svg = svgNode('svg', { viewBox: `0 0 ${size} ${size}`, class: 'cost-donut', role: 'group', 'aria-label': `Cost by kind of token, ${formatCost(total)} in all` });
  const readout = element('p', 'chart-readout cost-donut-readout', 'Hover or focus a slice for its amount.');
  readout.setAttribute('aria-live', 'polite');
  const center = element('div', 'cost-donut-center');
  const centerValue = element('strong', '', `${report.costKinds?.estimated ? '≈ ' : ''}${formatCost(total, { short: true })}`);
  const centerLabel = element('span', '', 'in all');
  center.append(centerValue, centerLabel);
  const show = slice => {
    for (const node of svg.querySelectorAll('.cost-slice')) node.classList.toggle('is-dim', !!slice && node.dataset.key !== slice.key);
    for (const node of legend.querySelectorAll('li')) node.classList.toggle('is-active', !!slice && node.dataset.key === slice.key);
    centerValue.textContent = slice ? formatCost(slice.amount, { short: true }) : `${report.costKinds?.estimated ? '≈ ' : ''}${formatCost(total, { short: true })}`;
    centerLabel.textContent = slice ? percent(slice.share) : 'in all';
    readout.textContent = slice ? `${slice.label}: ${formatCost(slice.amount)} · ${percent(slice.share)} of ${formatCost(total)}` : 'Hover or focus a slice for its amount.';
  };
  let at = 0;
  for (const slice of slices) {
    const end = at + slice.share;
    // A single part is a full ring (an arc can't close on itself).
    const path = slices.length === 1
      ? svgNode('path', { d: `${arc(0, 0.5, outer, inner, c)}${arc(0.5, 0.99999, outer, inner, c)}` })
      : svgNode('path', { d: arc(at, end, outer, inner, c) });
    path.setAttribute('class', `cost-slice series-${slice.key}`);
    path.dataset.key = slice.key;
    path.setAttribute('tabindex', '0');
    path.setAttribute('role', 'img');
    path.setAttribute('aria-label', `${slice.label}: ${formatCost(slice.amount)}, ${percent(slice.share)}`);
    path.addEventListener('pointerenter', () => show(slice));
    path.addEventListener('focus', () => show(slice));
    path.addEventListener('pointerleave', () => show(null));
    path.addEventListener('blur', () => show(null));
    svg.append(path);
    at = end;
  }
  const ring = element('div', 'cost-donut-ring');
  ring.append(svg, center);
  // The legend names every part with its amount and share (identity never rests on colour alone).
  const legend = element('ol', 'cost-donut-legend');
  for (const slice of [...slices].sort((a, b) => b.amount - a.amount)) {
    const item = element('li');
    item.dataset.key = slice.key;
    item.append(element('i', `swatch series-${slice.key}`), element('span', 'cost-donut-name', slice.label), element('strong', '', formatCost(slice.amount)), element('span', 'cost-donut-share', percent(slice.share)));
    item.addEventListener('pointerenter', () => show(slice));
    item.addEventListener('pointerleave', () => show(null));
    legend.append(item);
  }
  const body = element('div', 'cost-donut-body');
  body.append(ring, legend);
  container.append(body, readout);
  if (note) container.append(element('p', 'cost-donut-note', note));
  const details = element('details', 'chart-data');
  details.append(element('summary', '', 'Exact chart values'));
  const wrap = element('div', 'metrics-table-wrap');
  const table = element('table', 'metrics-table');
  const head = element('tr');
  for (const name of ['Part', 'USD', 'Share']) { const th = element('th', '', name); th.scope = 'col'; head.append(th); }
  const thead = element('thead'); thead.append(head);
  const tbody = element('tbody');
  for (const slice of slices) {
    const row = element('tr');
    row.append(element('td', '', slice.label), element('td', '', slice.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })), element('td', '', percent(slice.share)));
    tbody.append(row);
  }
  table.append(thead, tbody);
  wrap.append(table);
  details.append(wrap);
  container.append(details);
}
