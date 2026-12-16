import { element } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { HARNESSES, getHarness, preferredHarness, harnessOptionLabel } from '../core/catalog.js';
import { normalizeMetrics } from '../core/metrics.js';
import { digestWindows, liveWindow, digestFacts } from '../core/digest-stats.js';

const $ = selector => document.querySelector(selector);

/** Next epoch second at local `HH:MM`, strictly in the future. */
export function nextLocalOccurrence(time, now = new Date()) {
  const [hours, minutes] = String(time).split(':').map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return 0;
  const next = new Date(now);
  next.setHours(hours, minutes, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return Math.floor(next.getTime() / 1000);
}

export function localTimeOf(epochSeconds) {
  const date = new Date(epochSeconds * 1000);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** The digest is the agent's final message; earlier blocks are preamble. */
export function digestText(run) {
  const texts = (run?.events || []).filter(event => event.type === 'text' && event.text?.trim());
  return texts.at(-1)?.text || '';
}

export function isEnabled(task) {
  return !!task && !['disabled', 'cancelled'].includes(task.status);
}

// Days are local weekdays as 7 bits (bit 0 = Sunday). The scheduler stores them
// counted from the first run's day instead, so it never needs a time zone.
export const DAY_PRESETS = { daily: 0x7f, weekdays: 0b0111110, weekends: 0b1000001 };
export function presetOf(mask) {
  return Object.entries(DAY_PRESETS).find(([, value]) => value === mask)?.[0] || 'custom';
}
/** Local weekday bits → bits counted from the weekday of `startAt`. */
export function toAnchorDays(mask, startAt) {
  const first = new Date(startAt * 1000).getDay();
  let relative = 0;
  for (let k = 0; k < 7; k++) if (mask & (1 << ((first + k) % 7))) relative |= 1 << k;
  return relative;
}
/** Bits counted from the weekday of `anchorAt` → local weekday bits. */
export function fromAnchorDays(relative, anchorAt) {
  if (relative == null) return 0x7f;
  const first = new Date(anchorAt * 1000).getDay();
  let mask = 0;
  for (let k = 0; k < 7; k++) if (relative & (1 << k)) mask |= 1 << ((first + k) % 7);
  return mask;
}
/** The next local `HH:MM` on one of the chosen weekdays. */
export function nextDigestTime(time, mask, now = new Date()) {
  const first = nextLocalOccurrence(time, now);
  if (!first) return 0;
  const date = new Date(first * 1000);
  for (let i = 0; i < 7 && !(mask & (1 << date.getDay())); i++) date.setDate(date.getDate() + 1);
  return Math.floor(date.getTime() / 1000);
}

const WEEKDAYS = [[1, 'M', 'Monday'], [2, 'T', 'Tuesday'], [3, 'W', 'Wednesday'], [4, 'T', 'Thursday'], [5, 'F', 'Friday'], [6, 'S', 'Saturday'], [0, 'S', 'Sunday']];
const SEEN_KEY = 'noai.digestSeen';
const when = seconds => new Date(seconds * 1000).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const shortWhen = seconds => new Date(seconds * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

export function initDigest({ get, set, runNow, getModels, getCustomModels, getRuntime, fetchMetrics, fetchJobRuns, onUnread = () => {}, native, toast }) {
  const form = $('#digest-form');
  const enabledNode = $('#digest-enabled');
  const repeatNode = $('#digest-repeat');
  const daysNode = $('#digest-days');
  const harnessNode = $('#digest-harness');
  const modelNode = $('#digest-model');
  const customNode = $('#digest-custom-model');
  const status = $('#digest-form-status');
  const instructionsNode = $('#digest-instructions');
  const output = $('#digest-output');
  const strip = $('#digest-strip');
  const months = $('#digest-months');
  const facts = $('#digest-facts');
  const modelCache = new Map();
  let state = { task: null, runs: [], instructions: null };
  let rows = [], jobRuns = [], factsLoaded = false;
  let selected = null; // a run id, or 'now'
  let days = 0x7f;
  let pickDays = false; // "on chosen days" shows the day chips even for a preset's days
  let editing = false;
  let busy = false;
  let seen = (() => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch { return null; } })();

  // ---- Schedule: one sentence of menus, saved as soon as something changes.

  function renderHarnesses() {
    const previous = harnessNode.value;
    const detected = getRuntime()?.harnesses || [];
    harnessNode.replaceChildren(...HARNESSES.filter(item => item.available).map(item => new Option(harnessOptionLabel(item, detected), item.id)));
    harnessNode.value = state.task?.harness || (editing && previous) || preferredHarness(detected, previous);
  }

  function updateCustom() {
    customNode.hidden = modelNode.value !== '__custom__';
    $('#digest-custom-model-label').hidden = customNode.hidden;
    customNode.required = !customNode.hidden;
  }

  async function renderModels(chosen = modelNode.value) {
    const harness = harnessNode.value;
    const discovered = modelCache.get(harness) || [];
    const custom = (getCustomModels()?.[harness] || []).filter(id => !discovered.some(item => item.id === id)).map(id => ({ id, label: id }));
    const choices = [...discovered, ...custom];
    const known = !chosen || choices.some(item => item.id === chosen) || chosen === '__custom__';
    modelNode.replaceChildren(new Option('Agent default', ''), ...choices.map(item => new Option(item.label || item.id, item.id)), new Option('Custom model…', '__custom__'));
    if (known) modelNode.value = chosen;
    else { modelNode.value = '__custom__'; customNode.value = chosen; }
    updateCustom();
    if (modelCache.has(harness) || !native) return;
    modelCache.set(harness, []);
    try {
      const found = await getModels(harness);
      modelCache.set(harness, (Array.isArray(found) ? found : []).map(item => typeof item === 'string' ? { id: item, label: item } : item));
      if (harnessNode.value === harness) void renderModels(modelNode.value === '__custom__' ? customNode.value : modelNode.value);
    } catch { /* Keep defaults and custom IDs. */ }
  }

  function renderDays() {
    const preset = pickDays ? 'custom' : presetOf(days);
    repeatNode.value = preset;
    daysNode.hidden = preset !== 'custom';
    daysNode.replaceChildren(...WEEKDAYS.map(([day, letter, name]) => {
      const chip = element('button', `digest-day${days & (1 << day) ? ' is-on' : ''}`, letter);
      chip.type = 'button';
      chip.title = name;
      chip.setAttribute('aria-label', name);
      chip.setAttribute('aria-pressed', String(!!(days & (1 << day))));
      chip.addEventListener('click', () => {
        const next = days ^ (1 << day);
        if (!(next & 0x7f)) { status.textContent = 'Keep at least one day.'; return; }
        days = next; renderDays(); void save();
      });
      return chip;
    }));
  }

  function scheduleLabel(task) {
    if (!native) return 'Open the desktop app to schedule a digest.';
    if (!isEnabled(task)) return 'Off. Turn it on to get a digest on schedule.';
    if (task.status === 'running') return 'Writing one now';
    return task.nextRunAt ? `Next digest ${when(task.nextRunAt)}` : 'On';
  }

  function renderSettings() {
    const task = state.task;
    $('#digest-schedule-status').textContent = scheduleLabel(task);
    $('.digest-schedule').classList.toggle('is-off', !isEnabled(task));
    if (editing) return;
    enabledNode.checked = isEnabled(task);
    instructionsNode.value = state.instructions || '';
    if (task?.anchorAt) $('#digest-time').value = localTimeOf(task.anchorAt);
    days = task?.anchorAt ? fromAnchorDays(task.digestDays ?? null, task.anchorAt) : 0x7f;
    pickDays = pickDays || presetOf(days) === 'custom';
    renderDays();
    renderHarnesses();
    if (task?.harness) harnessNode.value = task.harness;
    void renderModels(task?.model || '');
  }

  function model() {
    if (modelNode.value === '__custom__') return customNode.value.trim() || null;
    return modelNode.value || null;
  }

  async function save(event) {
    event?.preventDefault();
    if (busy || !native) return;
    if (modelNode.value === '__custom__' && !customNode.value.trim()) return;
    const startAt = nextDigestTime($('#digest-time').value, days);
    if (enabledNode.checked && !startAt) { status.textContent = 'Choose a time.'; return; }
    if (!enabledNode.checked && !state.task) { editing = false; return; }
    busy = true;
    status.textContent = 'Saving…';
    try {
      const instructions = instructionsNode.value.trim() || null;
      const task = await set({ enabled: enabledNode.checked, harness: harnessNode.value, model: model(), startAt, autoResume: true, instructions,
        days: days === 0x7f ? null : toAnchorDays(days, startAt) });
      editing = false;
      state = { ...state, task, instructions };
      status.textContent = '';
      renderSettings();
      if (selected === 'now') renderReader();
    } catch (error) {
      status.textContent = String(error.message || error);
    } finally { busy = false; }
  }

  // ---- The strip: every digest, oldest to newest, then "Now".

  const isSeen = run => !seen || seen.includes(run.runId);
  function markSeen(run) {
    if (!run || isSeen(run)) return;
    seen = [...seen, run.runId].slice(-500);
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* not kept */ }
    onUnread(unreadCount());
  }
  const unreadCount = () => (state.runs || []).filter(run => run.status === 'completed' && digestText(run) && !isSeen(run)).length;

  function renderStrip() {
    const runs = [...(state.runs || [])].filter(run => Number.isFinite(run.startedAt)).sort((a, b) => a.startedAt - b.startedAt);
    const nodes = [], jumps = [];
    let month = '';
    const thisYear = new Date().getFullYear();
    for (const run of runs) {
      const date = new Date(run.startedAt * 1000);
      const key = `${date.getFullYear()}-${date.getMonth()}`;
      if (key !== month) {
        month = key;
        // Just the month's name, so it can't be read as a date.
        const name = date.toLocaleDateString(undefined, { month: 'long', ...(date.getFullYear() !== thisYear && { year: 'numeric' }) });
        const label = element('div', 'digest-month', name);
        label.setAttribute('role', 'presentation');
        nodes.push(label);
        const jump = element('button', 'digest-month-jump', date.toLocaleDateString(undefined, { month: 'short', ...(date.getFullYear() !== thisYear && { year: '2-digit' }) }));
        jump.type = 'button';
        jump.title = `Jump to ${name}`;
        jump.addEventListener('click', () => { label.scrollIntoView({ inline: 'start', block: 'nearest', behavior: 'smooth' }); });
        jumps.push(jump);
      }
      const failed = run.status !== 'completed' && run.status !== 'running';
      const tile = element('button', `digest-day-tile${failed ? ' is-failed' : ''}${run.status === 'running' ? ' is-running' : ''}${run.status === 'completed' && !isSeen(run) ? ' is-unread' : ''}`);
      tile.type = 'button';
      tile.setAttribute('role', 'option');
      tile.dataset.run = run.runId;
      tile.title = `${when(run.startedAt)}${failed ? ' · Not written' : run.status === 'running' ? ' · Writing' : ''}`;
      tile.append(element('small', '', date.toLocaleDateString(undefined, { weekday: 'short' })), element('strong', '', String(date.getDate())), element('i', ''));
      tile.addEventListener('click', () => select(run.runId));
      nodes.push(tile);
    }
    const now = element('button', 'digest-day-tile is-now');
    now.type = 'button';
    now.setAttribute('role', 'option');
    now.dataset.run = 'now';
    now.title = 'What has happened since the last digest, counted on this computer';
    now.append(element('small', '', 'Since'), element('strong', '', 'Now'), element('i', ''));
    now.addEventListener('click', () => select('now'));
    nodes.push(now);
    strip.replaceChildren(...nodes);
    months.replaceChildren(...jumps);
    months.hidden = jumps.length < 2;
    markSelected();
  }

  function markSelected() {
    for (const tile of strip.querySelectorAll('.digest-day-tile')) {
      const on = tile.dataset.run === selected;
      tile.classList.toggle('is-selected', on);
      tile.setAttribute('aria-selected', String(on));
    }
  }

  function select(id, scroll = false) {
    selected = id;
    markSelected();
    renderReader();
    const tile = strip.querySelector('.digest-day-tile.is-selected');
    if (scroll && tile) strip.scrollLeft = tile.offsetLeft - strip.clientWidth + tile.offsetWidth + 24;
  }

  // ---- Facts (counted here, no model) and the digest itself.

  function fact(label, value, note = '', tone = '') {
    const card = element('div', `digest-fact${tone ? ` is-${tone}` : ''}`);
    card.append(element('span', 'digest-fact-label', label), element('strong', '', value), element('small', '', note));
    return card;
  }

  function renderFacts(since, until) {
    if (!factsLoaded) { facts.replaceChildren(element('p', 'digest-facts-note', native ? 'Counting…' : 'Facts are counted in the desktop app.')); return; }
    const data = digestFacts(rows, jobRuns.filter(run => run.taskId !== state.task?.id), since, until);
    const change = data.tokenChange == null ? 'No earlier period to compare' : `${data.tokenChange >= 0 ? '+' : ''}${data.tokenChange.toFixed(0)}% vs the period before`;
    const grid = element('div', 'digest-facts-grid');
    grid.append(
      fact('Sessions', String(data.sessions), data.topModel ? `Mostly ${data.topModel}` : 'Agent sessions and Noai chats'),
      fact('Tokens', data.tokens == null ? '—' : compact(data.tokens), data.tokens == null ? 'Not reported by your agents' : change),
      fact('Job runs', String(data.jobRuns), data.jobFailed ? `${data.jobFailed} didn’t finish${data.failedTitles.length ? `: ${data.failedTitles.join(', ')}` : ''}` : data.jobRuns ? 'All finished' : 'None ran', data.jobFailed ? 'bad' : ''),
      fact('Calls that worked', data.callRate == null ? '—' : `${Math.round(data.callRate * 100)}%`, data.callRate == null ? 'No calls recorded' : `${compact(data.callErrors)} failed (tools, limits, API)`, data.callRate != null && data.callRate < 0.9 ? 'warn' : ''),
    );
    const span = element('p', 'digest-facts-note', `${shortWhen(since)} → ${until >= Date.now() / 1000 - 60 ? 'now' : shortWhen(until)} · Counted on this computer from your local history, without AI`);
    facts.replaceChildren(grid, span);
  }

  function renderReader() {
    const runs = state.runs || [];
    output.replaceChildren();
    if (selected === 'now') {
      const { since, until } = liveWindow(runs);
      renderFacts(since, until);
      output.append(element('p', 'digest-meta', 'Since your last digest'));
      output.append(element('p', 'digest-now-note', isEnabled(state.task) && state.task.nextRunAt
        ? `The numbers above are live. Your next digest, ${when(state.task.nextRunAt)}, will explain this period in plain English.`
        : 'The numbers above are live. Write a digest to have this period explained in plain English.'));
      return;
    }
    const entry = digestWindows(runs).find(item => item.run.runId === selected);
    if (!entry) {
      renderFacts(...Object.values(liveWindow(runs)));
      const empty = element('div', 'content-placeholder');
      empty.append(element('h3', '', 'No digest yet'), element('p', '', 'Turn on the daily digest, or write one now. The facts above are counted without AI either way.'));
      output.append(empty);
      return;
    }
    const { run, since, until } = entry;
    renderFacts(since, until);
    markSeen(run);
    strip.querySelector(`[data-run="${CSS.escape(run.runId)}"]`)?.classList.remove('is-unread');
    output.append(element('p', 'digest-meta', `${when(run.startedAt)} · ${getHarness(run.harness)?.label || run.harness || ''}${run.model ? ` · ${run.model}` : ''}`));
    const text = digestText(run);
    if (run.status === 'running') output.append(element('p', 'digest-pending', text ? 'Still writing…' : 'Writing your digest…'));
    if (text) output.append(renderMarkdown(text));
    else if (run.status !== 'running') output.append(element('p', 'digest-error', `${run.result || 'This digest did not produce a report.'} The facts above don’t need the agent, so they’re complete.`));
  }

  async function loadFacts() {
    if (!native) return;
    try {
      const [metrics, runs] = await Promise.all([fetchMetrics(), fetchJobRuns().catch(() => [])]);
      rows = normalizeMetrics(metrics.records || []);
      jobRuns = runs;
      factsLoaded = true;
    } catch { factsLoaded = true; }
  }

  async function refresh() {
    try {
      const [next] = await Promise.all([get(), loadFacts()]);
      state = next;
      // First time: digests written before this count as read.
      if (!seen) { seen = (state.runs || []).map(run => run.runId); try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* not kept */ } }
      const runs = state.runs || [];
      if (!selected || (selected !== 'now' && !runs.some(run => run.runId === selected))) {
        selected = [...runs].sort((a, b) => b.startedAt - a.startedAt).find(run => digestText(run) || run.status === 'running')?.runId || 'now';
      }
      renderSettings();
      renderStrip();
      select(selected, true);
      onUnread(unreadCount());
    } catch (error) {
      status.textContent = `Could not load the digest: ${error.message || error}`;
    }
  }

  async function writeNow() {
    if (busy || !native) return;
    if (!isEnabled(state.task)) {
      enabledNode.checked = true;
      await save();
      if (!isEnabled(state.task)) return;
    }
    busy = true;
    try {
      await runNow();
      selected = null;
      toast('Writing a digest now');
      setTimeout(() => void refresh(), 1500);
    } catch (error) {
      status.textContent = String(error.message || error);
    } finally { busy = false; }
  }

  form.addEventListener('submit', save);
  form.addEventListener('input', () => { editing = true; status.textContent = ''; });
  // Menus save straight away; the time and instructions when you leave them.
  for (const node of [enabledNode, harnessNode, modelNode, $('#digest-time'), customNode, instructionsNode]) node.addEventListener('change', () => {
    if (node === harnessNode) { modelNode.value = ''; void renderModels(''); }
    if (node === modelNode) { updateCustom(); if (!customNode.hidden) { customNode.focus(); return; } }
    void save();
  });
  repeatNode.addEventListener('change', () => {
    pickDays = repeatNode.value === 'custom';
    if (!pickDays) days = DAY_PRESETS[repeatNode.value];
    renderDays();
    if (repeatNode.value === 'custom') daysNode.querySelector('.digest-day')?.focus();
    void save();
  });
  $('#digest-run-now').addEventListener('click', () => void writeNow());
  $('#digest-refresh').addEventListener('click', () => void refresh());
  for (const node of [$('#digest-run-now'), enabledNode, instructionsNode, repeatNode, harnessNode, modelNode, $('#digest-time')]) node.disabled = !native;
  renderDays();
  renderHarnesses();
  void renderModels('');

  function onRuntime() {
    if (editing) return;
    const before = harnessNode.value;
    renderHarnesses();
    if (harnessNode.value !== before) void renderModels(state.task?.model || '');
  }

  /** Just the unread count, for the sidebar dot, without redrawing the page. */
  async function checkUnread() {
    if (!native) return;
    try {
      const next = await get();
      if (!seen) { seen = (next.runs || []).map(run => run.runId); try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* not kept */ } }
      state = editing ? { ...next, task: state.task } : next;
      onUnread(unreadCount());
    } catch { /* digest unavailable */ }
  }

  return { refresh, onRuntime, checkUnread };
}
