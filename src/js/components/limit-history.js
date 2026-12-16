import { element } from './dom.js';
import { limitTimeline } from '../core/limit-history.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
};
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(Math.round(value));
const fullNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const when = at => new Date(at * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const SERIES = [['capacity', 'Max capacity'], ['used', 'Tokens used']];

function axisText(x, y, text, anchor = 'start') {
  const label = svg('text', { x, y, 'text-anchor': anchor, class: 'limit-history-axis' });
  label.textContent = text;
  return label;
}

function lineChart(segments, from, now, visible, bucket, onSelect) {
  const width = 560, height = 162, left = 48, right = width - 9, top = 12, bottom = height - 25;
  let max = 2;
  for (const { points } of segments) {
    for (const point of points) {
      for (const [key] of SERIES) if (visible[key] && point[key] != null) max = Math.max(max, point[key]);
    }
  }
  const x = at => left + (right - left) * (at - from) / Math.max(1, now - from);
  const y = value => bottom - (bottom - top) * value / max;
  const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'limit-history-chart', role: 'group',
    'aria-label': bucket ? 'Token bucket capacity and usage net of refills' : 'Maximum token capacity and cumulative recorded tokens per quota window' });
  for (const value of [0, max / 2, max]) {
    const pos = y(value);
    chart.append(svg('line', { x1: left, x2: right, y1: pos, y2: pos, class: value ? 'limit-history-grid' : 'limit-history-base' }), axisText(left - 6, pos + 4, compact(value), 'end'));
  }
  chart.append(axisText(left, height - 5, when(from)), axisText(right, height - 5, now >= Date.now() / 1000 - 120 ? 'Now' : when(now), 'end'));
  for (const [key] of SERIES) {
    if (!visible[key]) continue;
    for (const segment of segments) {
      const className = `limit-history-line is-${key}${key === 'capacity' && segment.capacityEstimated ? ' is-estimated' : ''}`;
      const draw = points => {
        if (!points.length) return;
        if (points.length === 1) {
          const [{ at, [key]: value }] = points;
          chart.append(svg('circle', { cx: x(at), cy: y(value), r: 2.5, class: `${className} limit-history-point` }));
          return;
        }
        const path = points.map(({ at, [key]: value }, index) =>
          `${index ? (bucket ? 'L' : 'H') : 'M'}${x(at).toFixed(2)}${index && !bucket ? 'V' : ' '}${y(value).toFixed(2)}`).join(' ');
        chart.append(svg('path', { d: path, class: className }));
      };
      let contiguous = [];
      for (const point of segment.points) {
        if (point[key] == null) { draw(contiguous); contiguous = []; }
        else contiguous.push(point);
      }
      draw(contiguous);
    }
  }
  const choices = segments.flatMap(segment => segment.points
    .filter(point => SERIES.some(([key]) => visible[key] && point[key] != null))
    .map(point => ({ point, estimated: segment.capacityEstimated })));
  const marker = svg('line', { class: 'limit-history-selection', y1: top, y2: bottom, 'aria-hidden': 'true' });
  const plot = svg('rect', {
    class: 'limit-history-plot', x: left, y: top, width: right - left, height: bottom - top,
    tabindex: 0, role: 'button', 'aria-haspopup': 'dialog',
  });
  let selected = choices.length - 1;

  function select(index) {
    selected = index;
    const { point } = choices[index];
    const position = x(point.at);
    marker.setAttribute('x1', position);
    marker.setAttribute('x2', position);
    plot.setAttribute('aria-label', `Open token details for ${when(point.at)}. Use arrow keys to choose a time.`);
  }

  plot.addEventListener('click', event => {
    const transform = chart.getScreenCTM();
    if (event.detail && transform) {
      const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
      let horizontal = Infinity;
      let vertical = Infinity;
      choices.forEach(({ point }, index) => {
        const dx = Math.abs(cursor.x - x(point.at));
        const dy = Math.min(...SERIES.filter(([key]) => visible[key] && point[key] != null)
          .map(([key]) => Math.abs(cursor.y - y(point[key]))));
        if (dx < horizontal || (dx === horizontal && dy < vertical)) {
          horizontal = dx;
          vertical = dy;
          selected = index;
        }
      });
    }
    select(selected);
    plot.focus({ preventScroll: true });
    onSelect(choices[selected], plot);
  });
  plot.addEventListener('keydown', event => {
    if (['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      onSelect(choices[selected], plot);
    } else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
        : selected + (event.key === 'ArrowLeft' ? -1 : 1);
      select(Math.max(0, Math.min(choices.length - 1, next)));
    }
  });
  select(selected);
  chart.append(marker, plot);
  return chart;
}

function valueText(value, estimated = false) {
  return value == null ? 'Unavailable' : `${estimated ? '≈' : ''}${compact(value)}`;
}

function table(segments, bucket) {
  const details = element('details', 'limit-history-table');
  details.append(element('summary', '', 'Show as a table'));
  const grid = element('table');
  const head = element('thead');
  const headings = element('tr');
  for (const label of [bucket ? 'Reading' : 'Quota window', 'Max capacity', bucket ? 'Used after refills' : 'Tokens used']) {
    const cell = element('th', '', label);
    cell.scope = 'col';
    headings.append(cell);
  }
  head.append(headings);
  const body = element('tbody');
  const readings = bucket
    ? segments[0].points.slice(-30).reverse().map(point => ({ point }))
    : segments.slice(-30).reverse().map(segment => ({
      point: segment.points.at(-1), start: segment.cycle.start, estimated: segment.capacityEstimated,
    }));
  for (const { point, start, estimated } of readings) {
    const row = element('tr');
    row.append(element('td', '', start == null ? when(point.at) : `${when(start)} – ${when(point.at)}`),
      element('td', '', valueText(point.capacity, estimated)), element('td', '', valueText(point.used)));
    body.append(row);
  }
  grid.append(head, body);
  details.append(grid);
  return details;
}

export function initLimitHistory(container) {
  // The Dashboard's time frame (`since`…`until`, null = all time / now) and the plans switched on.
  let history = {}, rows = [], now = 0, since = null, until = null, harness = '', providers = [];
  const visible = { capacity: true, used: true };
  const heading = element('div', 'plans-head limit-history-head');
  heading.append(element('h3', '', 'Limit history'), element('p', '', 'Tokens used accumulate within each quota window. Dashed capacity is estimated from recorded usage and the provider’s used percentage. Select a point to see its values.'));
  const controls = element('div', 'limit-history-controls');
  for (const [key, title] of SERIES) {
    const label = element('label', '');
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.checked = true;
    toggle.addEventListener('change', () => { visible[key] = toggle.checked; draw(); });
    label.append(toggle, element('span', `limit-history-key is-${key}`, title));
    controls.append(label);
  }
  const grid = element('div', 'limit-history-grid-cards');
  const dialog = element('dialog', 'edit-dialog limit-history-dialog');
  const dialogTitle = element('h3', '', 'Token details');
  dialogTitle.id = `${container.id || 'limit-history'}-point-title`;
  dialog.setAttribute('aria-labelledby', dialogTitle.id);
  const subtitle = element('p', 'limit-history-summary');
  const details = element('dl', 'limit-history-point-values');
  const content = element('div', 'limit-history-point-content');
  content.append(dialogTitle, subtitle, details);
  const close = element('button', 'secondary-button', 'Close');
  close.type = 'button';
  close.autofocus = true;
  close.addEventListener('click', () => dialog.close());
  let selectedPlot;
  dialog.addEventListener('close', () => {
    if (selectedPlot?.isConnected) selectedPlot.focus({ preventScroll: true });
  });
  const actions = element('div', 'dialog-actions');
  actions.append(close);
  dialog.append(content, actions);
  container.replaceChildren(heading, controls, grid, dialog);

  function openPoint(entry, { point, estimated }, plot) {
    selectedPlot = plot;
    subtitle.textContent = `${entry.providerLabel} · ${entry.label} · ${new Date(point.at * 1000).toLocaleString()}`;
    details.replaceChildren();
    for (const [label, value, approximate] of [
      ['Max capacity', point.capacity, estimated],
      [entry.bucket ? 'Tokens used after refills' : 'Tokens used', point.used, false],
    ]) {
      const item = element('div', '');
      const measurement = element('dd');
      measurement.append(element('span', '', value == null ? 'Unavailable' : `${fullNumber.format(value)} tokens`));
      if (value != null && approximate) measurement.append(element('small', '', 'Estimated'));
      item.append(element('dt', '', label), measurement);
      details.append(item);
    }
    dialog.showModal();
  }

  function draw() {
    const entries = Object.values(history).filter(entry => providers.includes(entry.provider) && (!harness || entry.provider === harness)
      && (entry.bucket ? entry.unit === 'tokens' && /bucket/i.test(entry.label) && entry.levels?.length : entry.cycles?.length || entry.current));
    container.hidden = !entries.length;
    grid.replaceChildren();
    if (container.hidden) return;
    const end = until == null ? now : Math.min(until, now);
    const earliest = entries.reduce((first, entry) => Math.min(first,
      entry.levels?.[0]?.at ?? Infinity, entry.cycles?.[0]?.start ?? entry.cycles?.[0]?.end ?? Infinity,
      entry.current?.start ?? Infinity), end - 1);
    const from = since ?? earliest;
    entries.sort((a, b) => a.providerLabel.localeCompare(b.providerLabel) || (a.windowSeconds || Infinity) - (b.windowSeconds || Infinity));
    for (const entry of entries) {
      const segments = limitTimeline(entry, rows, from, end).filter(segment => segment.points.length);
      const card = element('article', 'limit-history-card');
      const title = element('h4', '');
      title.append(element('span', '', entry.providerLabel), element('span', 'limit-history-limit', entry.label));
      card.append(title);
      const last = segments.at(-1);
      const point = last?.points.at(-1);
      if (!point) {
        card.append(element('p', 'limit-history-summary', 'No readings in this time range.'));
      } else {
        const usedLabel = entry.bucket ? 'Bucket used after refills' : 'Recorded tokens used';
        card.append(element('p', 'limit-history-summary',
          `${when(point.at)} · Max capacity ${valueText(point.capacity, last.capacityEstimated)} · ${usedLabel} ${valueText(point.used)}`));
        const anyVisible = segments.some(segment => segment.points.some(point =>
          SERIES.some(([key]) => visible[key] && point[key] != null)));
        if (anyVisible) card.append(lineChart(segments, from, end, visible, entry.bucket, (selection, plot) => openPoint(entry, selection, plot)));
        else card.append(element('p', 'limit-history-summary', visible.capacity || visible.used ? 'Selected data is unavailable.' : 'Turn on a line to show it.'));
        card.append(table(segments, entry.bucket));
      }
      grid.append(card);
    }
  }

  function render(next, nextRows = [], time = Date.now() / 1000) {
    history = next || {};
    rows = nextRows;
    now = time;
    draw();
  }
  /** The Dashboard's time frame and agent filter, and which plans' history to show. */
  function configure(options) {
    const key = () => JSON.stringify([since, until, harness, providers]);
    const before = key();
    if ('since' in options) since = options.since ?? null;
    if ('until' in options) until = options.until ?? null;
    if ('harness' in options) harness = options.harness || '';
    if ('providers' in options) providers = [...(options.providers || [])];
    if (before === key()) return;
    if (now) draw(); else container.hidden = true;
  }
  return { render, configure };
}
