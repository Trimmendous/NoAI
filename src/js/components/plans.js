import { recordSamples, planPaces, firstLimit } from '../core/pace.js';
import { recordCycles, limitTracking, limitHistoryPlans, toggleLimitHistoryPlan } from '../core/limit-history.js';
import { element } from './dom.js';
import { agentTile, relativeTime } from './ui.js';

// Dashboard › Your plans: every subscription Noai can read, with each usage
// window's live countdown. Window lengths come from the provider (a 5-hour or
// weekly window for Claude today); when a length is reported, Noai also shows
// how far through the window you are and whether you're on pace.

/** "4h 12m 08s", "2d 3h", "45s". */
export function countdown(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  if (d) return `${d}d ${h}h ${String(m).padStart(2, '0')}m`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
  if (m) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

export const duration = seconds => {
  const s = Math.max(0, Math.round(seconds));
  if (s >= 86400) return `${Math.round(s / 3600 / 24 * 10) / 10} days`;
  if (s >= 3600) { const h = Math.floor(s / 3600), m = Math.round(s % 3600 / 60); return m ? `${h} h ${m} min` : `${h} h`; }
  return `${Math.max(1, Math.round(s / 60))} min`;
};

/**
 * Where a window stands at `now`: how much time has passed, and (with enough
 * elapsed time) when the limit would run out at the current rate.
 */
export function windowPace(window, now) {
  const used = Math.max(0, Math.min(100, window.usedPercent ?? 0));
  const left = window.resetsAt ? Math.max(0, window.resetsAt - now) : null;
  if (!window.windowSeconds || left === null) return { used, left, elapsed: null, runsOutIn: null };
  const elapsed = Math.min(1, Math.max(0, 1 - left / window.windowSeconds));
  const spent = elapsed * window.windowSeconds;
  // Too early in the window, or nothing used: no projection.
  if (used <= 0 || spent < 300) return { used, left, elapsed, runsOutIn: null };
  const runsOutIn = (100 - used) / (used / spent);
  return { used, left, elapsed, runsOutIn: runsOutIn < left ? runsOutIn : null };
}

/** The short figure beside a window: the count left when reported ("498 left"), else "28% used". */
export function usedText(window) {
  return Number.isFinite(window.remaining) && Number.isFinite(window.limit) && window.limit > 0
    ? `${Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(Math.round(window.remaining))}${window.unit ? ` ${window.unit}` : ''} left`
    : `${Math.round(window.usedPercent)}% used`;
}

// The tick runs every second: only touch the page when something changed, so
// nothing repaints (or flickers under the blurred toolbar) for no reason.
function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
function setAttr(node, name, value) { if (node.getAttribute(name) !== value) node.setAttribute(name, value); }

/** A plan card's limit history switch: a small chart glyph that tints when its history shows. */
function historyToggle(snapshot, onToggle) {
  const button = element('button', 'plans-history-toggle');
  button.type = 'button';
  const glyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  glyph.setAttribute('viewBox', '0 0 24 24'); glyph.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4 19h16M6 15l4-4 3 3 5-6');
  glyph.append(path);
  button.append(glyph);
  const sync = () => {
    const on = limitHistoryPlans().includes(snapshot.id);
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', `${snapshot.label} limit history`);
    button.title = on ? `Hide ${snapshot.label}’s limit history` : `Show ${snapshot.label}’s limit history below. It’s recorded in the background either way.`;
  };
  button.addEventListener('click', () => { toggleLimitHistoryPlan(snapshot.id); sync(); onToggle(); });
  sync();
  return button;
}

export function initPlans(container, { onReset, openAccounts, onHistoryToggle = () => {} }) {
  let snapshots = [], timer = null, resetAsked = new Set();

  function render(list = snapshots) {
    snapshots = list || [];
    // Keep a short history of each limit, for the recent pace and the caps.
    recordSamples(snapshots);
    recordCycles(snapshots);
    const plans = snapshots.filter(snapshot => snapshot.windows?.some(window => window.usedPercent != null || window.resetsAt));
    const head = element('div', 'plans-head');
    head.append(element('h3', '', 'Your plans'));
    const tools = element('div', 'plans-head-tools');
    const more = element('button', 'text-button', 'Accounts');
    more.type = 'button';
    more.addEventListener('click', openAccounts);
    tools.append(more);
    head.append(tools);
    if (!plans.length) {
      container.replaceChildren(head, element('p', 'plans-empty', 'No subscriptions detected yet. Sign in to Claude Code or Codex, and their usage limits appear here with live countdowns.'));
      stop();
      return;
    }
    const grid = element('div', 'plans-grid');
    for (const snapshot of plans) {
      const card = element('article', 'plan-card');
      const top = element('div', 'plan-card-head');
      const copy = element('div', 'plan-card-copy');
      // Compact: name and plan on one line; the account and refresh time are in Accounts.
      copy.append(element('strong', '', snapshot.label), element('span', '', snapshot.plan || ''));
      if (snapshot.fetchedAt) top.title = `Updated ${relativeTime(snapshot.fetchedAt).toLowerCase()}`;
      top.append(agentTile(snapshot.id, snapshot.label, 'is-small'), copy);
      if (limitTracking()) top.append(historyToggle(snapshot, onHistoryToggle));
      card.dataset.provider = snapshot.id;
      // The limit you'll hit first at this pace (filled in by tick).
      card.append(top, element('p', 'plan-headline'));
      (snapshot.windows || []).forEach((window, index) => {
        const row = element('div', 'plan-window');
        row.dataset.index = String(index);
        row.dataset.resetsAt = window.resetsAt || '';
        row.dataset.windowSeconds = window.windowSeconds || '';
        row.dataset.used = window.usedPercent ?? '';
        row.dataset.expired = window.expired ? '1' : '';
        const label = element('div', 'plan-window-label');
        label.append(element('span', '', window.label.replace(/ limit$/i, '')), element('strong', 'plan-used', window.usedPercent != null ? usedText(window) : '—'));
        const meter = element('div', 'plan-meter');
        meter.setAttribute('role', 'meter');
        meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', '100');
        meter.setAttribute('aria-valuenow', String(Math.round(window.usedPercent ?? 0)));
        meter.setAttribute('aria-label', `${window.label}: ${Math.round(window.usedPercent ?? 0)}% used`);
        const fill = element('span', 'plan-meter-fill'), mark = element('span', 'plan-meter-time');
        meter.append(fill, mark);
        const foot = element('div', 'plan-window-foot');
        foot.append(element('span', 'plan-countdown'), element('span', 'plan-pace'));
        row.append(label, meter, foot);
        card.append(row);
      });
      grid.append(card);
    }
    container.replaceChildren(head, grid);
    tick();
    start();
  }

  // Once a second: countdowns, the time marker and the pace line.
  function tick() {
    const now = Date.now() / 1000;
    const paces = new Map();
    for (const card of container.querySelectorAll('.plan-card[data-provider]')) {
      const snapshot = snapshots.find(item => item.id === card.dataset.provider);
      if (!snapshot) continue;
      const list = planPaces(snapshot, now);
      paces.set(card, list);
      const first = firstLimit(snapshot, list);
      const headline = card.querySelector('.plan-headline');
      setText(headline, first ? `At this pace your ${first.label.replace(/ limit$/i, '').toLowerCase()} limit runs out first, in ${duration(first.runsOutIn)}` : list.some(item => item.basis) ? 'On pace to stay within your limits' : '');
      if (headline.classList.contains('is-warn') !== !!first) headline.classList.toggle('is-warn', !!first);
    }
    for (const row of container.querySelectorAll('.plan-window')) {
      const smart = paces.get(row.closest('.plan-card'))?.[Number(row.dataset.index)];
      const window = { resetsAt: Number(row.dataset.resetsAt) || null, windowSeconds: Number(row.dataset.windowSeconds) || null, usedPercent: row.dataset.used === '' ? null : Number(row.dataset.used) };
      // Past its reset, a window is empty until the agent is used again.
      const expired = row.dataset.expired === '1' || (window.resetsAt && window.resetsAt <= now);
      if (expired) { window.usedPercent = window.usedPercent == null ? null : 0; window.resetsAt = null; }
      const usedNode = row.querySelector('.plan-used');
      if (expired && usedNode && window.usedPercent === 0) setText(usedNode, '0% used');
      const pace = windowPace(window, now);
      const level = pace.used >= 90 ? 'is-bad' : pace.used >= 75 ? 'is-warn' : '';
      setAttr(row, 'class', `plan-window${level ? ` ${level}` : ''}`);
      const fill = row.querySelector('.plan-meter-fill');
      if (fill.style.width !== `${pace.used}%`) fill.style.setProperty('width', `${pace.used}%`);
      const mark = row.querySelector('.plan-meter-time');
      if (mark.hidden !== (pace.elapsed === null)) mark.hidden = pace.elapsed === null;
      // The time marker moves in 0.1% steps, so it isn't restyled every second.
      const left = pace.elapsed === null ? '' : `${Math.round(pace.elapsed * 1000) / 10}%`;
      if (left && mark.style.left !== left) mark.style.setProperty('left', left);
      const countdownNode = row.querySelector('.plan-countdown');
      if (expired) {
        setText(countdownNode, 'Reset · starts again with your next use');
        const key = `${row.dataset.resetsAt}`;
        if (row.dataset.resetsAt && !resetAsked.has(key)) { resetAsked.add(key); onReset(); }
      } else if (pace.left === null) setText(countdownNode, 'Reset not reported');
      else if (pace.left <= 0) {
        setText(countdownNode, 'Resetting now…');
        const key = `${row.dataset.resetsAt}`;
        if (!resetAsked.has(key)) { resetAsked.add(key); onReset(); }
      } else setText(countdownNode, `Resets in ${countdown(pace.left)}`);
      // Only speak up when the limit would run out before it resets; the marker shows the rest.
      const paceNode = row.querySelector('.plan-pace');
      const runsOutIn = expired ? null : smart ? smart.runsOutIn : pace.runsOutIn;
      setText(paceNode, runsOutIn != null ? `Runs out in ${duration(runsOutIn)}` : '');
      const paceTitle = runsOutIn != null ? [
        `At this pace it runs out ${duration(pace.left - runsOutIn)} before the reset`,
        smart?.basis === 'recent' ? 'Based on your last few hours of use' : 'Based on your average use in this window so far',
        smart?.cappedBy ? `Limited by the ${smart.cappedBy.replace(/ limit$/i, '').toLowerCase()} limit, which pauses you when it's full` : '',
      ].filter(Boolean).join('\n') : '';
      if (paceNode.title !== paceTitle) paceNode.title = paceTitle;
      const rowTitle = pace.elapsed !== null ? `${Math.round(pace.elapsed * 100)}% of the window has passed` : '';
      if (row.title !== rowTitle) row.title = rowTitle;
    }
  }
  function start() { if (!timer) timer = setInterval(() => { if (!document.hidden && container.isConnected && container.offsetParent !== null) tick(); }, 1000); }
  function stop() { clearInterval(timer); timer = null; }

  return { render };
}
