// Insight reports: an agent's read of how your work went, for a time frame
// (Dashboard), one session or one job. The daemon gathers the data and starts
// a read-only run (`start_insight_report`); its text arrives as run events,
// which fill the report here. Reports are kept on this computer (the last 30).
import { element } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { row, group } from './ui.js';
import { HARNESSES, getHarness, preferredHarness, harnessOptionLabel } from '../core/catalog.js';

const $ = selector => document.querySelector(selector);
const KEY = 'noai.insightReports';
const LIMIT = 30;
const DAY = 86400;
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
const when = seconds => new Date(seconds * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** The time frames offered on the Dashboard, as `[from, to]` in Unix seconds. */
export function timeFrame(choice, now = Date.now() / 1000, custom = {}) {
  const to = Math.floor(now);
  const days = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 }[choice];
  if (days) return [to - days * DAY, to];
  if (choice === 'custom') {
    const from = Date.parse(`${custom.from}T00:00:00`) / 1000;
    const end = Date.parse(`${custom.to}T23:59:59`) / 1000;
    return Number.isFinite(from) && Number.isFinite(end) && from < end ? [Math.floor(from), Math.floor(Math.min(end, to))] : null;
  }
  return null;
}

/** Links to placeholder addresses (example.com, .invalid…) become plain text: report links must be real. */
export function dropPlaceholderLinks(text) {
  return String(text || '').replace(/\[([^\]]+)\]\(https?:\/\/(?:[^/)\s]*\.)?(?:example\.(?:com|org|net)|[^/)\s]+\.invalid|example\.invalid)(?:[/?#][^)\s]*)?\)/gi, '$1');
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
    // A report still "writing" when the app closed never got its ending.
    return (Array.isArray(saved) ? saved : []).filter(item => item && typeof item.id === 'string')
      .map(item => item.status === 'writing' ? { ...item, status: 'interrupted' } : item);
  } catch { return []; }
}

export function initInsights({ start, getModels, getRuntime, navigate, toast, native }) {
  let reports = load();
  let openId = null;
  let pending = null; // the scope the dialog is for
  let showAll = false;
  const modelCache = new Map();

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(reports.slice(0, LIMIT))); } catch { /* not kept */ }
  }
  const find = id => reports.find(item => item.id === id);
  function update(id, change) {
    reports = reports.map(item => item.id === id ? { ...item, ...change(item) } : item);
    save();
    if (openId === id) renderReport();
    renderList();
  }

  // ---- The dialog -----------------------------------------------------------
  function renderAgents() {
    const node = $('#insight-agent');
    const detected = getRuntime()?.harnesses || [];
    const installed = HARNESSES.filter(item => detected.some(found => found.id === item.id && found.installed));
    node.replaceChildren(...(installed.length ? installed : HARNESSES).map(item => new Option(harnessOptionLabel(item, detected), item.id)));
    node.value = preferredHarness(detected, node.value);
  }
  async function renderModels() {
    const harness = $('#insight-agent').value, node = $('#insight-model');
    const fill = list => node.replaceChildren(new Option('Agent default', ''), ...list.map(item => new Option(item.label || item.id, item.id)));
    fill(modelCache.get(harness) || []);
    if (modelCache.has(harness) || !native) return;
    modelCache.set(harness, []);
    try {
      const found = await getModels(harness);
      modelCache.set(harness, (Array.isArray(found) ? found : []).map(item => typeof item === 'string' ? { id: item, label: item } : item));
      if ($('#insight-agent').value === harness) fill(modelCache.get(harness));
    } catch { /* Agent default still works. */ }
  }
  function syncCustom() {
    $('#insight-custom').hidden = $('#insight-range').value !== 'custom';
  }

  /**
   * Opens the dialog. `scope` is `{kind:'range'}` (time frame chosen here,
   * starting from `range`), `{kind:'session', id}` or `{kind:'job', id}`.
   */
  function openDialog(scope, label, range = '7d') {
    pending = { scope, label };
    $('#insight-scope').textContent = scope.kind === 'range' ? 'Everything your agents did in the time frame you choose: jobs, sessions, usage and errors.' : `About ${label}: its activity, usage, errors and how it went.`;
    $('#insight-range-field').hidden = scope.kind !== 'range';
    $('#insight-range').value = ['24h', '7d', '30d', '90d'].includes(range) ? range : '7d';
    const today = new Date().toISOString().slice(0, 10);
    $('#insight-to').value ||= today;
    $('#insight-from').value ||= new Date(Date.now() - 7 * DAY * 1000).toISOString().slice(0, 10);
    syncCustom();
    $('#insight-dialog-status').textContent = native ? '' : 'Insight reports are written by your agents in the desktop app.';
    $('#insight-start').disabled = !native;
    renderAgents();
    void renderModels();
    $('#insight-dialog').showModal();
  }

  async function generate(scope, label, harness, model) {
    const result = await start(scope, harness, model || null);
    const report = {
      id: result.runId, title: result.title, scope, scopeLabel: label, harness, model: model || '',
      status: 'writing', text: '', error: '', facts: result.facts || {}, generatedAt: result.generatedAt || Math.floor(Date.now() / 1000),
    };
    reports = [report, ...reports].slice(0, LIMIT);
    save();
    renderList();
    openReport(report.id);
  }

  $('#insight-range').addEventListener('change', syncCustom);
  $('#insight-agent').addEventListener('change', () => void renderModels());
  $('#insight-cancel').addEventListener('click', () => $('#insight-dialog').close());
  $('#insight-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!pending) return;
    let { scope, label } = pending;
    if (scope.kind === 'range') {
      const range = timeFrame($('#insight-range').value, Date.now() / 1000, { from: $('#insight-from').value, to: $('#insight-to').value });
      if (!range) { $('#insight-dialog-status').textContent = 'Choose a start date before the end date.'; return; }
      scope = { kind: 'range', from: range[0], to: range[1] };
      label = $('#insight-range').value === 'custom' ? `${$('#insight-from').value} to ${$('#insight-to').value}` : $('#insight-range').selectedOptions[0].textContent;
    }
    $('#insight-start').disabled = true;
    $('#insight-dialog-status').textContent = 'Gathering your data…';
    try {
      await generate(scope, label, $('#insight-agent').value, $('#insight-model').value);
      $('#insight-dialog').close();
    } catch (error) {
      $('#insight-dialog-status').textContent = `Could not start the report: ${String(error)}`;
    } finally { $('#insight-start').disabled = false; }
  });

  // ---- Run events -------------------------------------------------------------
  /** Takes the run events of report runs; returns true when the event was one. */
  function onRunEvent(event) {
    const report = find(event.runId);
    if (!report) return false;
    if (event.type === 'text' && event.text) update(report.id, item => ({ text: item.text ? `${item.text}\n\n${event.text}` : event.text }));
    else if (event.type === 'error') update(report.id, () => ({ status: 'error', error: event.text || 'The agent could not finish this report.' }));
    else if (event.type === 'done') update(report.id, item => item.status === 'writing' ? { status: event.text === 'Cancelled' ? 'interrupted' : 'done' } : {});
    return true;
  }

  // ---- The report page ------------------------------------------------------
  function facts(report) {
    const parts = [];
    const f = report.facts || {};
    if (f.sessions != null) parts.push(`${f.sessions.toLocaleString()} session${f.sessions === 1 ? '' : 's'}`);
    if (f.jobRuns) parts.push(`${f.jobRuns.toLocaleString()} job run${f.jobRuns === 1 ? '' : 's'}`);
    if (f.tokens) parts.push(`${compact(f.tokens)} tokens`);
    return parts.join(' · ');
  }
  function renderReport() {
    const report = find(openId);
    if (!report) return;
    $('#insight-heading').textContent = report.title;
    $('#insight-meta').textContent = [report.scopeLabel, `Written by ${getHarness(report.harness)?.label || report.harness}${report.model ? ` (${report.model})` : ''}`, when(report.generatedAt)].filter(Boolean).join(' · ');
    $('#insight-facts').textContent = facts(report) ? `Based on ${facts(report)}` : '';
    $('#insight-status').textContent = report.status === 'writing' ? 'Writing the report…' : report.status === 'error' ? `The report stopped: ${report.error}` : report.status === 'interrupted' ? 'This report was interrupted before it finished.' : '';
    $('#insight-body').replaceChildren(...(report.text ? [renderMarkdown(dropPlaceholderLinks(report.text), 'message-markdown')] : []));
    $('#insight-copy').disabled = !report.text;
  }
  function openReport(id) {
    openId = id;
    navigate('insight');
    renderReport();
  }
  $('#insight-back').addEventListener('click', () => navigate('home'));
  $('#insight-copy').addEventListener('click', async () => {
    const report = find(openId);
    try { await navigator.clipboard.writeText(report?.text || ''); toast('Report copied as Markdown.'); }
    catch { toast('Could not copy the report.', 'error'); }
  });
  $('#insight-delete').addEventListener('click', () => {
    reports = reports.filter(item => item.id !== openId);
    save(); renderList(); navigate('home');
  });
  $('#insight-again').addEventListener('click', async () => {
    const report = find(openId);
    if (!report) return;
    // A time frame is written again for the same span, ending now.
    const scope = report.scope.kind === 'range' ? { kind: 'range', from: Math.floor(Date.now() / 1000) - (report.scope.to - report.scope.from), to: Math.floor(Date.now() / 1000) } : report.scope;
    try { await generate(scope, report.scopeLabel, report.harness, report.model); }
    catch (error) { toast(`Could not start the report: ${String(error)}`, 'error'); }
  });

  // ---- The list on the Dashboard ----------------------------------------------
  function renderList() {
    const node = $('#insight-reports');
    if (!node) return;
    node.hidden = !reports.length;
    if (!reports.length) { node.replaceChildren(); return; }
    const rows = reports.slice(0, showAll ? LIMIT : 5).map(report => row({
      title: report.title,
      subtitle: [report.scopeLabel, when(report.generatedAt), report.status === 'writing' ? 'Writing…' : report.status === 'error' ? 'Stopped with an error' : report.status === 'interrupted' ? 'Interrupted' : ''].filter(Boolean).join(' · '),
      onClick: () => openReport(report.id),
    }));
    if (reports.length > 5) rows.push(row({ title: showAll ? 'Show fewer' : `Show all ${reports.length}`, className: 'ui-row-more', onClick: () => { showAll = !showAll; renderList(); } }));
    node.replaceChildren(group('Insight reports', rows, 'Insight reports'));
  }
  renderList();

  return { openDialog, onRunEvent, renderList, isReportRun: id => !!find(id) };
}
