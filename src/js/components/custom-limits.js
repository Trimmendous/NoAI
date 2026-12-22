// Accounts › ⋯ › Set limits (or right-click a card): token and request caps
// you choose per agent, optionally per model, over windows that reset when
// you say. The daemon counts usage and holds jobs; this is the editor and the
// bars on the card.
import { element } from './dom.js';

const PERIODS = { 18000: '5-hour', 86400: 'daily', 604800: 'weekly', 2592000: '30-day' };

/** The end of the window `now` (seconds) falls in, as `custom_limits::period` works it out. */
export function periodEnd(limit, at) {
  const now = Math.floor(at);
  const every = Math.max(60, Number(limit.everySeconds) || 0);
  const anchor = Number(limit.anchor) || 0;
  if (now < anchor) return anchor - Math.floor((anchor - now - 1) / every) * every;
  return anchor + (Math.floor((now - anchor) / every) + 1) * every;
}

/** "5-hour", "weekly", "12-hour", "3-day". */
export function periodName(seconds) {
  if (PERIODS[seconds]) return PERIODS[seconds];
  if (seconds % 86400 === 0) return `${seconds / 86400}-day`;
  if (seconds % 3600 === 0) return `${seconds / 3600}-hour`;
  return `${Math.max(1, Math.round(seconds / 60))}-minute`;
}

const count = value => {
  const n = Number(value) || 0;
  if (n >= 1e9) return `${+(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`;
  if (n >= 1e6) return `${+(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`;
  return String(Math.round(n));
};

/** "50K tokens and 200 requests every 5 hours, qwen3 only, output ×4". */
export function limitSummary(limit) {
  const caps = [limit.tokens ? `${count(limit.tokens)} tokens` : '', limit.requests ? `${count(limit.requests)} request${limit.requests === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  const w = limit.weights || {};
  const weights = [['input', w.input], ['cached input', w.cached], ['output', w.output]].filter(([, v]) => v != null && Number(v) !== 1).map(([name, v]) => `${name} ×${+Number(v).toFixed(2)}`);
  return [`${caps} per ${periodName(limit.everySeconds).replace(/^daily$/, 'day').replace(/^weekly$/, 'week')} window`, limit.model ? `${limit.model} only` : 'all models', ...(limit.tokens ? weights : [])].join(' · ');
}

/** Form values → a limit, or an error message. `now` and the result's times are seconds. */
export function readLimit(values, id) {
  const whole = raw => (String(raw ?? '').trim() === '' ? null : Number(raw));
  const tokens = whole(values.tokens), requests = whole(values.requests);
  for (const [name, value] of [['token', tokens], ['request', requests]]) {
    if (value !== null && (!Number.isInteger(value) || value < 1)) return { error: `The ${name} limit must be a whole number above zero.` };
  }
  if (tokens === null && requests === null) return { error: 'Set a token limit, a request limit or both.' };
  const everySeconds = values.every === 'custom' ? Math.round(Number(values.hours) * 3600) : Number(values.every);
  if (!Number.isFinite(everySeconds) || everySeconds < 3600 || everySeconds > 366 * 86400) return { error: 'A custom window lasts between 1 and 8,784 hours.' };
  const anchor = Math.floor(new Date(values.next).getTime() / 1000);
  if (!Number.isFinite(anchor)) return { error: 'Pick when the limit next resets.' };
  const weights = {};
  for (const key of ['input', 'cached', 'output']) {
    const value = String(values.weights?.[key] ?? '').trim() === '' ? 1 : Number(values.weights[key]);
    if (!Number.isFinite(value) || value < 0 || value > 1000) return { error: 'Token weights go from 0 to 1000.' };
    weights[key] = value;
  }
  const model = String(values.model || '').trim();
  return { limit: { id, ...(model ? { model } : {}), ...(tokens !== null ? { tokens } : {}), ...(requests !== null ? { requests } : {}), everySeconds, anchor, weights } };
}

/** A `datetime-local` value for an epoch second, in local time. */
function localInput(seconds) {
  const at = new Date(seconds * 1000);
  const pad = n => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function resetText(seconds) {
  const at = new Date(seconds * 1000);
  const today = new Date();
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === today.toDateString()) return `Resets ${time}`;
  return `Resets ${at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

/** The "Your limits" bars on an account card. */
export function customLimitBars(windows, edit) {
  const section = element('div', 'account-bars account-custom-limits');
  const heading = element('div', 'account-custom-heading');
  const title = element('p', 'account-bars-heading', 'Your limits');
  const change = element('button', 'text-button', 'Edit');
  change.type = 'button';
  change.addEventListener('click', edit);
  heading.append(title, change);
  section.append(heading);
  for (const window of windows) {
    const used = Math.max(0, Math.min(100, Number(window.usedPercent) || 0));
    const item = element('div', `account-bar${used >= 100 ? ' is-empty' : used >= 90 ? ' is-bad' : used >= 75 ? ' is-low' : ''}`);
    const spent = Math.max(0, window.limit - window.remaining);
    item.append(element('span', 'account-bar-label', window.label.replace(/^Your /, '').replace(/ · (tokens|requests)$/, '').replace(/^./, c => c.toUpperCase())), element('span', 'account-bar-number', `${count(spent)} of ${count(window.limit)} ${window.unit || ''}`.trim()));
    const track = element('span', 'account-bar-track');
    track.setAttribute('role', 'meter');
    track.setAttribute('aria-label', `${window.label}: ${Math.round(used)}% used`);
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.setAttribute('aria-valuenow', String(Math.round(used)));
    const fill = element('i', '');
    fill.style.width = `${used}%`;
    track.append(fill);
    item.append(track, element('span', 'account-bar-meta', used >= 100 ? `Used up · jobs wait · ${resetText(window.resetsAt).toLowerCase()}` : resetText(window.resetsAt)));
    section.append(item);
  }
  return section;
}

export function initCustomLimits({ get, set, reset, models, onChange, toast }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#limits-dialog'), list = $('#limits-list'), editor = $('#limits-editor'), status = $('#limits-status');
  const field = id => $(`#limit-${id}`);
  let harness = null, label = '', limits = [], windows = [], editing = null, busy = false;

  const usageOf = id => windows.filter(window => window.limitId === id);

  function renderList() {
    if (!limits.length) {
      list.replaceChildren(element('p', 'limits-empty', `No limits yet. Add one to cap how much ${label} uses, for example 200K tokens every 5 hours and 2M a week.`));
      return;
    }
    list.replaceChildren(...limits.map(limit => {
      const item = element('div', 'limits-item');
      const text = element('div', 'limits-item-text');
      const used = usageOf(limit.id).map(window => `${count(Math.max(0, window.limit - window.remaining))} of ${count(window.limit)} ${window.unit}`).join(' · ');
      text.append(element('strong', '', limitSummary(limit)), element('small', '', [used ? `${used} used` : '', resetText(periodEnd(limit, Date.now() / 1000))].filter(Boolean).join(' · ')));
      const actions = element('div', 'limits-item-actions');
      for (const [name, run, danger] of [['Reset now', () => resetOne(limit)], ['Edit', () => openEditor(limit)], ['Delete', () => remove(limit), true]]) {
        const button = element('button', `text-button${danger ? ' is-danger' : ''}`, name);
        button.type = 'button';
        button.disabled = busy;
        button.addEventListener('click', run);
        actions.append(button);
      }
      item.append(text, actions);
      return item;
    }));
  }

  function openEditor(limit = null) {
    editing = limit?.id || null;
    $('#limits-editor-title').textContent = limit ? 'Edit limit' : 'New limit';
    field('model').value = limit?.model || '';
    field('tokens').value = limit?.tokens ?? '';
    field('requests').value = limit?.requests ?? '';
    const every = limit?.everySeconds ?? 18000;
    const preset = ['18000', '86400', '604800', '2592000'].includes(String(every));
    field('every').value = preset ? String(every) : 'custom';
    field('hours').value = preset ? 12 : Math.round(every / 3600);
    $('#limit-hours-field').hidden = preset;
    const now = Date.now() / 1000;
    field('next').value = localInput(limit ? periodEnd(limit, now) : Math.ceil((now + every) / 60) * 60);
    for (const key of ['input', 'cached', 'output']) field(`weight-${key}`).value = limit?.weights?.[key] ?? 1;
    editor.querySelector('.limits-weights').open = !!limit && ['input', 'cached', 'output'].some(key => Number(limit.weights?.[key] ?? 1) !== 1);
    editor.hidden = false;
    $('#limits-add').hidden = true;
    status.textContent = '';
    field(limit ? 'tokens' : 'model').focus();
  }

  function closeEditor() {
    editor.hidden = true;
    $('#limits-add').hidden = false;
    editing = null;
  }

  async function save(next, message) {
    busy = true; renderList();
    try {
      await set(harness, next);
      await reload();
      status.textContent = message;
      onChange();
      return true;
    } catch (error) {
      status.textContent = `Could not save: ${String(error)}`;
      return false;
    } finally { busy = false; renderList(); }
  }

  async function reload() {
    const all = await get();
    limits = all?.[harness]?.limits || [];
    windows = all?.[harness]?.windows || [];
  }

  async function resetOne(limit) {
    busy = true; renderList();
    try {
      await reset(harness, limit.id);
      await reload();
      status.textContent = 'Reset. Usage from now on counts toward a fresh window.';
      onChange();
    } catch (error) { status.textContent = `Could not reset: ${String(error)}`; }
    finally { busy = false; renderList(); }
  }

  async function remove(limit) {
    await save(limits.filter(item => item.id !== limit.id), 'Limit deleted.');
  }

  field('every').addEventListener('change', () => { $('#limit-hours-field').hidden = field('every').value !== 'custom'; });
  $('#limits-add').addEventListener('click', () => openEditor());
  $('#limit-cancel').addEventListener('click', closeEditor);
  $('#limit-save').addEventListener('click', async () => {
    const id = editing || (globalThis.crypto?.randomUUID?.() ?? `limit-${Date.now()}`);
    const result = readLimit({
      model: field('model').value, tokens: field('tokens').value, requests: field('requests').value,
      every: field('every').value, hours: field('hours').value, next: field('next').value,
      weights: { input: field('weight-input').value, cached: field('weight-cached').value, output: field('weight-output').value },
    }, id);
    if (result.error) { status.textContent = result.error; return; }
    const next = editing ? limits.map(item => (item.id === editing ? result.limit : item)) : [...limits, result.limit];
    if (await save(next, editing ? 'Limit saved.' : 'Limit added.')) closeEditor();
  });
  // Enter in a field saves the limit being edited rather than closing the dialog.
  editor.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('input')) { event.preventDefault(); $('#limit-save').click(); }
  });

  return {
    async open(agent, agentLabel) {
      harness = agent; label = agentLabel;
      $('#limits-title').textContent = `Your limits for ${agentLabel}`;
      status.textContent = '';
      closeEditor();
      try { await reload(); } catch (error) { toast(`Could not load limits: ${String(error)}`, 'error'); return; }
      $('#limit-model-options').replaceChildren(...(await Promise.resolve(models(agent)).catch(() => [])).map(model => new Option(model.label || model.id, model.id)));
      renderList();
      dialog.showModal();
      if (!limits.length) openEditor();
    },
  };
}
