// Insights: a metrics report, computed here from your recorded history, with
// no agent writing anything. Everything on the Dashboard and more, for a time
// frame and optionally one agent, or narrowed to one session or one job:
// headline numbers, usage and calls over time, tokens by agent, model and
// project, the tools used, when you work (day × hour), what went wrong, the
// heaviest sessions, jobs and their runs, and subagents. Export
// as PDF saves the report as a file.
import { element } from './dom.js';
import { icon } from './ui.js';
import { renderUsageChart } from './usage-chart.js';
import { renderOutcomesChart } from './outcomes-chart.js';
import { renderSubagents } from './subagents.js';
import { normalizeMetrics, summarizeMetrics, outcomeTotals, sessionOutcomes, recordedCost } from '../core/metrics.js';
import { getHarness } from '../core/catalog.js';
import { loadPrices, knownPrices, rowCost, formatCost, costValue, costNote, costTitle, unpricedNote, groupCostText } from '../core/pricing.js';
import { renderCostDonut } from './cost-donut.js';

const $ = selector => document.querySelector(selector);
const DAY = 86400;
export function localInputDate(date, offset = 0) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
}

export function reportStart(metricStart, runs, agent) {
  return runs.reduce((start, run) => (!agent || run.harness === agent) && run.startedAt > 0
    ? Math.min(start, run.startedAt) : start, metricStart);
}
const PRESETS = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 };
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
const number = value => Math.round(value).toLocaleString();
const percent = value => value === null || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(1)}%`;
const agentName = id => getHarness(id)?.label || id || 'Unknown agent';
const folder = path => !path ? 'Not recorded' : /[\\/]\.noai[\\/]/.test(path) ? 'Automatic workspaces' : path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const dateLabel = seconds => new Date(seconds * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const duration = seconds => !Number.isFinite(seconds) || seconds < 0 ? '—' : seconds < 60 ? `${Math.round(seconds)}s` : seconds < 3600 ? `${Math.round(seconds / 60)} min` : `${Math.floor(seconds / 3600)}h ${Math.round(seconds % 3600 / 60)}m`;

/** `[from, to]` (Unix seconds) for a preset or custom dates; `from` is null for All time. */
export function timeFrame(choice, now = Date.now() / 1000, custom = {}) {
  const to = Math.floor(now);
  if (PRESETS[choice]) return [to - PRESETS[choice] * DAY, to];
  if (choice === 'all') return [null, to];
  if (choice === 'custom') {
    const from = Date.parse(`${custom.from}T00:00:00`) / 1000;
    const end = Date.parse(`${custom.to}T23:59:59`) / 1000;
    return Number.isFinite(from) && Number.isFinite(end) && from < end ? [Math.floor(from), Math.floor(Math.min(end, to))] : null;
  }
  return null;
}

/** Calls (model replies and tool calls) by local weekday (0 = Monday) and hour. */
export function activityGrid(rows) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const row of rows) {
    if (!(row.type === 'activity' || row.reported)) continue;
    const date = new Date(row.at * 1000);
    grid[(date.getDay() + 6) % 7][date.getHours()]++;
  }
  return grid;
}

/** Reported tokens per key (`keyOf(row)`), largest first. */
export function tokensBy(rows, keyOf) {
  const totals = new Map();
  for (const row of rows) {
    if (!row.reported) continue;
    const key = keyOf(row);
    totals.set(key, (totals.get(key) || 0) + row.inputTokens + row.outputTokens);
  }
  return [...totals].map(([name, tokens]) => ({ name, tokens })).sort((a, b) => b.tokens - a.tokens);
}

// ---- Pieces ----------------------------------------------------------------

function stat(label, value, note, kind, color, title = '') {
  const card = element('div', 'ui-filter ui-stat metrics-stat');
  card.style.setProperty('--filter', color);
  const top = element('span', 'ui-filter-top'), mark = element('span', 'ui-filter-icon');
  mark.append(icon(kind));
  const strong = element('strong', 'metrics-stat-value', value);
  if (title) strong.title = title;
  top.append(mark, strong);
  card.append(top, element('span', 'ui-filter-label metric-label', label), element('small', '', note));
  return card;
}

function section(title, note = '') {
  const node = element('section', 'insight-section');
  const head = element('div', 'insight-section-head');
  head.append(element('h3', '', title));
  if (note) head.append(element('p', '', note));
  node.append(head);
  return node;
}

/**
 * Ranked horizontal bars, one hue, largest first: name, bar and value on one
 * row. Each row shows its exact value on hover and keyboard focus.
 */
function rankedBars(items, { format = compact, unit = '', empty = 'Nothing recorded.', limit = 10 } = {}) {
  const list = element('div', 'insight-bars');
  if (!items.length) { list.append(element('p', 'metrics-empty', empty)); return list; }
  const shown = items.slice(0, limit);
  const rest = items.slice(limit);
  if (rest.length) shown.push({ name: `${rest.length} more`, value: rest.reduce((sum, item) => sum + item.value, 0), muted: true });
  const max = Math.max(1, ...shown.map(item => item.value));
  const total = items.reduce((sum, item) => sum + item.value, 0);
  for (const item of shown) {
    const row = element('div', `insight-bar-row${item.muted ? ' is-muted' : ''}`);
    row.tabIndex = 0;
    const exact = `${item.name}: ${format === compact ? number(item.value) : format(item.value)}${unit ? ` ${unit}` : ''} (${percent(total ? item.value / total : null)})`;
    row.title = exact;
    row.setAttribute('aria-label', exact);
    const name = element('span', 'insight-bar-name');
    if (item.leading) name.append(item.leading);
    name.append(element('span', 'insight-bar-label', item.name));
    const track = element('span', 'insight-bar-track'), fill = element('span', 'insight-bar-fill');
    fill.style.width = `${Math.max(item.value > 0 ? 1.5 : 0, item.value / max * 100)}%`;
    track.append(fill);
    row.append(name, track, element('span', 'insight-bar-value', format(item.value)));
    list.append(row);
  }
  return list;
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Day × hour heatmap, one hue from light to dark. Cells show their count on hover/focus. */
function heatmap(grid) {
  const max = Math.max(0, ...grid.flat());
  const wrap = element('div', 'insight-heatmap');
  if (!max) { wrap.append(element('p', 'metrics-empty', 'No calls recorded in this time frame.')); return wrap; }
  const table = element('div', 'insight-heat-grid');
  table.setAttribute('role', 'img');
  const busiest = grid.flatMap((row, day) => row.map((count, hour) => ({ count, day, hour }))).sort((a, b) => b.count - a.count)[0];
  table.setAttribute('aria-label', `Calls by weekday and hour. Busiest: ${DAYS[busiest.day]} ${String(busiest.hour).padStart(2, '0')}:00 with ${busiest.count} calls.`);
  table.append(element('span'));
  for (let hour = 0; hour < 24; hour++) table.append(element('span', 'insight-heat-hour', hour % 3 === 0 ? String(hour).padStart(2, '0') : ''));
  grid.forEach((row, day) => {
    table.append(element('span', 'insight-heat-day', DAYS[day]));
    row.forEach((count, hour) => {
      // Five steps of the accent; empty hours stay the fill gray.
      const step = count ? Math.min(5, Math.ceil(count / max * 5)) : 0;
      const cell = element('span', `insight-heat-cell step-${step}`);
      cell.title = `${DAYS[day]} ${String(hour).padStart(2, '0')}:00 · ${number(count)} call${count === 1 ? '' : 's'}`;
      table.append(cell);
    });
  });
  const legend = element('div', 'insight-heat-legend');
  legend.append(element('span', '', 'Fewer'));
  for (let step = 0; step <= 5; step++) legend.append(element('span', `insight-heat-cell step-${step}`));
  legend.append(element('span', '', 'More'), element('span', 'insight-heat-note', `Busiest: ${DAYS[busiest.day]} ${String(busiest.hour).padStart(2, '0')}:00 (${number(busiest.count)} calls)`));
  wrap.append(table, legend);
  return wrap;
}

function table(headers, rows, { numeric = [] } = {}) {
  const wrap = element('div', 'metrics-table-wrap insight-table-wrap');
  const node = element('table', 'metrics-table insight-table');
  const head = element('tr');
  headers.forEach((label, index) => { const th = element('th', numeric.includes(index) ? 'is-number' : '', label); th.scope = 'col'; head.append(th); });
  const thead = element('thead'); thead.append(head);
  const body = element('tbody');
  for (const cells of rows) {
    const tr = element('tr');
    cells.forEach((cell, index) => { const td = element('td', numeric.includes(index) ? 'is-number' : ''); td.append(cell instanceof Node ? cell : document.createTextNode(String(cell))); tr.append(td); });
    body.append(tr);
  }
  node.append(thead, body);
  wrap.append(node);
  return wrap;
}

// ---- The report -------------------------------------------------------------

export function initInsights({ fetchMetrics, fetchSessions, fetchJobRuns, openSession, openJob, toast, print }) {
  let scope = { kind: 'all' };
  let range = '7d', custom = { from: '', to: '' }, agent = '';
  let cache = null, cacheAt = 0, loading = null, ready = false;
  try { const saved = localStorage.getItem('noai.insightRange'); if (saved && (PRESETS[saved] || saved === 'all')) range = saved; } catch { /* default */ }

  async function data(force = false) {
    if (cache && !force && Date.now() - cacheAt < 15000) return cache;
    if (loading) return loading;
    loading = (async () => {
      const [metrics, sessions, runs] = await Promise.all([
        fetchMetrics().catch(() => ({ records: [] })),
        fetchSessions().catch(() => ({ sessions: [] })),
        fetchJobRuns().catch(() => []),
      ]);
      cache = { rows: normalizeMetrics(metrics?.records || []), sessions: sessions?.sessions || [], runs: runs || [] };
      await loadPrices(cache.rows);
      cacheAt = Date.now();
      return cache;
    })();
    try { return await loading; } finally { loading = null; }
  }

  function syncControls() {
    for (const input of document.querySelectorAll('input[name="insight-range"]')) input.checked = input.value === range;
    $('#insight-custom').hidden = range !== 'custom';
    const now = new Date();
    const today = localInputDate(now);
    $('#insight-to').value = custom.to || today;
    $('#insight-from').value = custom.from || localInputDate(now, -7);
    $('#insight-scope').hidden = scope.kind === 'all';
    $('#insight-scope-label').textContent = scope.kind === 'session' ? `Session: ${scope.title}` : scope.kind === 'job' ? `Job: ${scope.title}` : '';
  }

  /** Opens Insights for everything (`{kind:'all'}`), a session or a job. */
  async function open(next = { kind: 'all' }) {
    scope = next;
    // One session or job reads best across all of its time.
    if (scope.kind !== 'all') range = 'all';
    syncControls();
    await render(true);
  }

  async function render(force = false) {
    const body = $('#insight-body');
    body.classList.add('is-loading');
    $('#insight-status').textContent = cache ? '' : 'Reading your history…';
    let source;
    try { source = await data(force); }
    catch (error) { $('#insight-status').textContent = `Could not read your history: ${String(error)}`; body.classList.remove('is-loading'); return; }
    const frame = timeFrame(range, Date.now() / 1000, custom);
    if (!frame) { $('#insight-status').textContent = 'Choose a start date before the end date.'; body.classList.remove('is-loading'); return; }
    const [from, to] = frame;
    const sessionKey = session => `${session.harness}:${session.sessionId}`;
    const sessionsByKey = new Map(source.sessions.map(session => [sessionKey(session), session]));

    // The rows this report covers: everything, one session, or one job's runs and sessions.
    let rows = source.rows, runs = source.runs;
    if (scope.kind === 'session') {
      const session = source.sessions.find(item => item.id === scope.id);
      rows = session ? rows.filter(row => row.harness === session.harness && row.sessionId === session.sessionId) : [];
      runs = [];
    } else if (scope.kind === 'job') {
      runs = runs.filter(run => run.taskId === scope.id);
      const ids = new Set(runs.map(run => run.runId)), sessions = new Set(runs.flatMap(run => run.sessionIds || []));
      rows = rows.filter(row => ids.has(row.runId) || (row.sessionId && sessions.has(row.sessionId)));
    }
    // Agent filter options come from what's in scope.
    const agents = [...new Set(rows.map(row => row.harness))].sort();
    const agentNode = $('#insight-agent');
    agentNode.replaceChildren(new Option('All agents', ''), ...agents.map(id => new Option(agentName(id), id)));
    if (!agents.includes(agent)) agent = '';
    agentNode.value = agent;

    const report = summarizeMetrics(rows, { harness: agent, range: range === 'custom' ? 'all' : range, from: range === 'custom' ? from : null }, to, knownPrices());
    const inFrame = report.rows;
    const start = from ?? reportStart(report.from, runs, agent);
    const runsInFrame = runs.filter(run => run.startedAt >= start && run.startedAt <= to && (!agent || run.harness === agent));
    const outcomes = outcomeTotals(report.outcomes);
    const activeDays = new Set(inFrame.map(row => new Date(row.at * 1000).toDateString()));
    const busiestDay = [...report.daily].sort((a, b) => b.total - a.total)[0];

    $('#insight-heading').textContent = scope.kind === 'all' ? 'Insights' : `Insights · ${scope.title}`;
    $('#insight-meta').textContent = `${dateLabel(start)} – ${dateLabel(to)}${agent ? ` · ${agentName(agent)}` : ''}`;
    $('#insight-status').textContent = '';
    body.classList.remove('is-loading');
    if (!inFrame.length && !runsInFrame.length) {
      body.replaceChildren(element('p', 'metrics-empty insight-empty', range === 'all' ? 'Nothing recorded yet. Numbers appear once your agents report tokens or tool calls.' : 'Nothing recorded in this time frame. Try a longer one.'));
      ready = false;
      $('#insight-export').disabled = true;
      return;
    }

    // 1. Headline numbers.
    const succeeded = runsInFrame.filter(run => run.status === 'completed').length;
    const failedRuns = runsInFrame.filter(run => ['failed', 'needs_attention'].includes(run.status)).length;
    const change = report.comparison?.percent;
    const tiles = element('div', 'metrics-totals insight-tiles');
    tiles.append(
      stat('Tokens', report.usageReports ? compact(report.tokens) : '—', report.usageReports ? `${compact(report.input)} in · ${compact(report.output)} out${change == null || range === 'all' ? '' : ` · ${change >= 0 ? '+' : ''}${change.toFixed(0)}% vs previous`}` : 'Not reported', 'bolt', 'var(--tile-home)', report.usageReports ? `${number(report.tokens)} tokens` : ''),
      stat('Cache hits', percent(report.cacheRate), report.cached ? `${compact(report.cached)} input tokens served from cache` : 'Cached reads ÷ all input', 'stack', 'var(--tile-chat)'),
      stat('Sessions', number(report.runs), scope.kind === 'session' ? 'This session' : 'Agent sessions and Noai runs', 'chat', 'var(--tile-jobs)'),
      stat('Job runs', number(runsInFrame.length), runsInFrame.length ? `${number(succeeded)} succeeded · ${number(failedRuns)} failed` : 'No job runs', 'repeat', 'var(--tile-jobs)'),
      stat('Tool calls', number(report.toolCount), report.tools[0] ? `Most used: ${report.tools[0].name}` : 'None recorded', 'cpu', 'var(--tile-settings)'),
      stat('Success rate', percent(outcomes.rate), `${number(outcomes.ok)} worked · ${number(outcomes.errors)} failed`, 'done', 'var(--tile-chat)'),
      stat('Cost', costValue(report), costNote(report), 'coin', 'var(--tile-accounts)', costTitle(report)),
      stat('Active days', number(activeDays.size), busiestDay?.total ? `Busiest: ${dateLabel(busiestDay.at)} (${compact(busiestDay.total)} tokens)` : 'Days with any activity', 'clock', 'var(--tile-home)'),
    );

    // 2. Over time.
    const usage = section('Token usage over time', 'Input (fresh and cached) and output, per period.');
    const usageChart = element('div'); renderUsageChart(usageChart, report, { metric: 'total', style: 'bar' }); usage.append(usageChart);
    const calls = section('Calls and errors over time', 'Model replies and tool calls that worked, against every kind of failure.');
    const callsChart = element('div'); renderOutcomesChart(callsChart, report, { style: 'bar' }); calls.append(callsChart);

    // 2b. Cost: what the tokens would cost at API list prices (pricing.js).
    const prices = knownPrices();
    const spend = row => rowCost(row, prices, recordedCost(row));
    const money = section('Where the money goes', report.costKinds.estimated ? 'Estimated at API list prices from the tokens your agents reported. On a subscription you don’t pay this.' : 'Costs your agents reported.');
    const moneyChart = element('div'); renderCostDonut(moneyChart, report, { note: unpricedNote(report) }); money.append(moneyChart);
    // Per agent and per model, summed from the agent × model groups.
    const costBars = keyOf => {
      const totals = new Map();
      for (const group of report.groups) if (group.cost > 0) totals.set(keyOf(group), (totals.get(keyOf(group)) || 0) + group.cost);
      return rankedBars([...totals].map(([name, value]) => ({ name, value })).sort((x, y) => y.value - x.value), { format: formatCost, empty: 'No cost in this time frame.' });
    };
    const costByAgent = section('Cost by agent');
    costByAgent.append(costBars(group => agentName(group.harness)));
    const costByModel = section('Cost by model');
    costByModel.append(costBars(group => group.model || 'Default model'));
    const costs = element('div', 'insight-grid');
    const costLists = element('div', 'insight-stack');
    costLists.append(costByAgent, costByModel);
    costs.append(money, costLists);

    // 3. Breakdowns.
    const byAgent = section('Tokens by agent');
    byAgent.append(rankedBars(report.harnesses.map(item => ({ name: agentName(item.name), value: item.tokens })), { unit: 'tokens', empty: 'No token usage reported.' }));
    const byModel = section('Tokens by model');
    byModel.append(rankedBars(report.models.map(item => ({ name: item.name, value: item.tokens })), { unit: 'tokens', empty: 'No token usage reported.' }));
    const projectOf = row => folder(sessionsByKey.get(`${row.harness}:${row.sessionId}`)?.projectPath);
    const byProject = section('Tokens by project', 'The folder each session worked in.');
    byProject.append(rankedBars(tokensBy(inFrame, projectOf).map(item => ({ name: item.name, value: item.tokens })), { unit: 'tokens', empty: 'No token usage reported.' }));
    const tools = section('Tools used', `${number(report.toolCount)} calls to ${number(report.tools.length)} tools.`);
    tools.append(rankedBars(report.tools.map(item => ({ name: item.name, value: item.count })), { format: number, unit: 'calls', empty: 'No tool calls recorded.', limit: 12 }));
    const breakdowns = element('div', 'insight-grid');
    breakdowns.append(byAgent, byModel, byProject, tools);

    // 4. When you work.
    const when = section('When you work', 'Calls by weekday and hour of the day, in your time zone.');
    when.append(heatmap(activityGrid(inFrame)));

    // 5. What went wrong.
    const problems = section('What went wrong', outcomes.errors ? `${number(outcomes.errors)} failures out of ${number(outcomes.ok + outcomes.errors)} calls.` : 'No failures recorded.');
    problems.append(rankedBars([
      ['Tool errors', report.outcomes.toolError], ['Refusals', report.outcomes.refusal], ['Rate limits', report.outcomes.rateLimit],
      ['Connection errors', report.outcomes.connection], ['API errors', report.outcomes.apiError], ['Failed job runs', failedRuns],
    ].filter(([, value]) => value > 0).map(([name, value]) => ({ name, value })), { format: number, empty: 'Nothing failed in this time frame.' }));

    // 6. Sessions: the heaviest ones in the frame (or this one).
    const perSession = new Map();
    for (const row of inFrame) {
      if (!row.sessionId) continue;
      const key = `${row.harness}:${row.sessionId}`;
      const entry = perSession.get(key) || { key, tokens: 0, tools: 0, last: 0, reported: false, cost: 0, costKinds: { recorded: 0, estimated: 0, free: 0, unpriced: 0 } };
      if (row.reported) { entry.tokens += row.inputTokens + row.outputTokens; entry.reported = true; const spent = spend(row); entry.cost += spent.amount; entry.costKinds[spent.kind]++; }
      if (row.type === 'activity') entry.tools++;
      entry.last = Math.max(entry.last, row.at);
      perSession.set(key, entry);
    }
    const health = sessionOutcomes(inFrame);

    // Who wrote the messages, in the sessions active in this frame (whole sessions).
    const touched = [...perSession.keys()].map(key => sessionsByKey.get(key)).filter(Boolean);
    const written = touched.reduce((sum, session) => ({
      human: sum.human + (session.humanMessages || 0), agent: sum.agent + (session.agentMessages || 0), automated: sum.automated + (session.automatedMessages || 0),
    }), { human: 0, agent: 0, automated: 0 });
    // Job runs without a readable transcript still count their prompt and the agent's replies.
    const jobOnly = runsInFrame.filter(run => !(run.sessionIds || []).some(id => touched.some(session => session.sessionId === id)));
    written.automated += jobOnly.length;
    written.agent += jobOnly.reduce((sum, run) => sum + (run.agentMessages || 0), 0);
    const whoTotal = written.human + written.agent + written.automated;
    const who = section('Who wrote the messages', whoTotal ? `${number(whoTotal)} messages in ${number(touched.length + jobOnly.length)} sessions and job runs${written.human ? ` · agents wrote ${(written.agent / written.human).toFixed(1)} for each of yours` : ''}. Whole sessions that were active in this time frame.` : 'No messages recorded.');
    who.append(rankedBars([
      { name: 'You', value: written.human }, { name: 'Agents', value: written.agent }, { name: 'Automated prompts (jobs)', value: written.automated },
    ].filter(item => item.value > 0), { format: number, unit: 'messages', empty: 'No messages recorded in this time frame.' }));
    const topSessions = [...perSession.values()].sort((a, b) => b.tokens - a.tokens || b.tools - a.tools).slice(0, 12);
    const sessionsSection = section(scope.kind === 'session' ? 'This session' : 'Heaviest sessions', scope.kind === 'session' ? '' : `Top ${topSessions.length} of ${perSession.size} sessions by tokens in this time frame.`);
    sessionsSection.append(table(['Session', 'Agent', 'Model', 'Tokens', 'Cost', 'You / Agent', 'Tool calls', 'Errors', 'Context', 'Compactions'], topSessions.map(entry => {
      const session = sessionsByKey.get(entry.key);
      const name = session ? element('button', 'text-button insight-link', session.title || 'Untitled session') : document.createTextNode('Not in local history');
      if (session) { name.type = 'button'; name.addEventListener('click', () => openSession(session.id)); }
      const result = health.get(entry.key);
      const context = session?.context?.window ? percent(session.context.used / session.context.window) : '—';
      const messages = session && session.humanMessages != null ? `${number(session.humanMessages)} / ${number(session.agentMessages || 0)}` : '—';
      return [name, agentName(entry.key.split(':')[0]), session?.model || '—', compact(entry.tokens), groupCostText(entry), messages, number(entry.tools), result ? `${number(result.errors)}${result.rate === null ? '' : ` (${percent(1 - result.rate)})`}` : '—', context, session?.compactions ?? '—'];
    }), { numeric: [3, 4, 5, 6, 7, 8, 9] }));

    // 7. Jobs: per job, or this job's runs.
    const runRows = run => inFrame.filter(row => row.reported && (row.runId === run.runId || (row.sessionId && (run.sessionIds || []).includes(row.sessionId))));
    const runTokens = run => runRows(run).reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
    const addCost = (into, run) => { for (const row of runRows(run)) { const spent = spend(row); into.reported = true; into.cost += spent.amount; into.costKinds[spent.kind]++; } return into; };
    const noCost = () => ({ reported: false, cost: 0, costKinds: { recorded: 0, estimated: 0, free: 0, unpriced: 0 } });
    let jobsSection = null;
    if (scope.kind === 'job') {
      jobsSection = section('Runs', `${number(runsInFrame.length)} runs in this time frame.`);
      jobsSection.append(table(['Started', 'Status', 'Duration', 'Tokens', 'Cost'], [...runsInFrame].sort((a, b) => b.startedAt - a.startedAt).slice(0, 50).map(run => [
        new Date(run.startedAt * 1000).toLocaleString(), run.status.replace('_', ' '), duration((run.finishedAt || 0) - run.startedAt), compact(runTokens(run)), groupCostText(addCost(noCost(), run)),
      ]), { numeric: [2, 3, 4] }));
    } else if (runsInFrame.length) {
      const byJob = new Map();
      for (const run of runsInFrame) {
        const entry = byJob.get(run.taskId) || { id: run.taskId, title: run.title || 'Job', runs: 0, ok: 0, failed: 0, time: 0, timed: 0, tokens: 0, ...noCost() };
        entry.runs++;
        if (run.status === 'completed') entry.ok++;
        if (['failed', 'needs_attention'].includes(run.status)) entry.failed++;
        if (run.finishedAt) { entry.time += run.finishedAt - run.startedAt; entry.timed++; }
        entry.tokens += runTokens(run);
        addCost(entry, run);
        byJob.set(run.taskId, entry);
      }
      jobsSection = section('Jobs', `${number(runsInFrame.length)} runs of ${number(byJob.size)} jobs.`);
      jobsSection.append(table(['Job', 'Runs', 'Succeeded', 'Failed', 'Typical run', 'Tokens', 'Cost'], [...byJob.values()].sort((a, b) => b.runs - a.runs).map(entry => {
        const name = element('button', 'text-button insight-link', entry.title);
        name.type = 'button';
        name.addEventListener('click', () => openJob(entry.id));
        return [name, number(entry.runs), number(entry.ok), number(entry.failed), entry.timed ? duration(entry.time / entry.timed) : '—', compact(entry.tokens), groupCostText(entry)];
      }), { numeric: [1, 2, 3, 4, 5, 6] }));
    }

    // 8. Subagents.
    const subagents = section('Subagents');
    const subagentBody = element('div');
    renderSubagents(subagentBody, inFrame, { range: 'all' }, { heading: 'h4', what: 'this time frame' });
    subagentBody.querySelector('.subagents-title')?.remove();
    subagents.append(subagentBody);

    body.replaceChildren(tiles, usage, calls, costs, breakdowns, when, who, problems, sessionsSection, ...(jobsSection ? [jobsSection] : []), subagents);

    ready = true;
    $('#insight-export').disabled = false;
  }

  // ---- Controls ---------------------------------------------------------------
  for (const input of document.querySelectorAll('input[name="insight-range"]')) {
    input.addEventListener('change', () => {
      range = input.value;
      try { if (range !== 'custom') localStorage.setItem('noai.insightRange', range); } catch { /* not kept */ }
      syncControls();
      // Custom starts from the dates the fields show.
      if (range === 'custom') custom = { from: $('#insight-from').value, to: $('#insight-to').value };
      void render();
    });
  }
  for (const id of ['#insight-from', '#insight-to']) $(id).addEventListener('change', () => { custom = { from: $('#insight-from').value, to: $('#insight-to').value }; void render(); });
  $('#insight-agent').addEventListener('change', event => { agent = event.target.value; void render(); });
  $('#insight-refresh').addEventListener('click', () => void render(true));
  $('#insight-scope-clear').addEventListener('click', () => void open({ kind: 'all' }));
  // Export as PDF: the system print dialog, with the page laid out for paper
  // (no sidebar or controls) and a file name from the report.
  $('#insight-export').addEventListener('click', async () => {
    if (!ready) return;
    const title = document.title;
    document.title = `Noai ${$('#insight-heading').textContent} — ${$('#insight-meta').textContent}`;
    document.body.classList.add('is-printing-insights');
    try { await print(); }
    catch (error) { toast(String(error), 'error'); }
    finally {
      setTimeout(() => { document.title = title; document.body.classList.remove('is-printing-insights'); }, 1500);
    }
  });

  return { open, render };
}
