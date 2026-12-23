import { mergeChains, foldRecords, chainOf } from '../core/session-chain.js';
import { toolInputNode, toolPreview } from './code.js';
import { element, basename } from './dom.js';
import { summaryCard } from './summary.js';
import { renderMarkdown } from './markdown.js';
import { getHarness } from '../core/catalog.js';
import { normalizeMetrics, sessionOutcomes, recordedCost } from '../core/metrics.js';
import { loadPrices, knownPrices, rowCost, groupCostText, formatCost } from '../core/pricing.js';
import { renderSessionStats } from './session-stats.js';
import { renderItemAnalytics } from './item-analytics.js';
import { agentColor, agentTile, filterTiles, relativeTime, row } from './ui.js';
import { workdirRow } from './workdir.js';

const $ = selector => document.querySelector(selector);
const date = value => value ? new Date(value * 1000).toLocaleString(undefined, {month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'}) : '—';
const PAGE_SIZE = 25;
const compact = value => Intl.NumberFormat(undefined, {notation:'compact', maximumFractionDigits:1}).format(value);
const full = value => value.toLocaleString();
const sum = tokens => tokens ? (tokens.input || 0) + (tokens.cacheRead || 0) + (tokens.cacheWrite || 0) + (tokens.output || 0) : 0;

/** All tokens a session used, its subagents included; null when none were recorded. */
export function sessionTokens(session) {
  if (!session.tokens && !session.subagents) return null;
  const own = sum(session.tokens), subagents = sum(session.subagents?.tokens);
  return {own, subagents, subagentCount:session.subagents?.count || 0, total:own+subagents};
}

/** How full the context window was after the latest call, 0–100; null when unknown. */
export function contextPercent(session) {
  const {used, window} = session.context || {};
  return used >= 0 && window > 0 ? Math.min(100, used/window*100) : null;
}

/** A column cell with nothing recorded: a muted dash, explained on hover. */
function emptyCell(cell, title) {
  cell.classList.add('is-empty'); cell.append(element('span', '', '—')); cell.title = title;
  return cell;
}

// Column headings of the sessions table; each sorts by its column.
const COLUMNS = [
  {label:'Session', className:'is-session', sort:'title'},
  {label:'Errors', className:'is-errors', sort:'errors'},
  {label:'Context', className:'is-context', sort:'context'},
  {label:'Tokens', className:'is-tokens', sort:'tokens'},
  {label:'Cost', className:'is-cost', sort:'cost'},
];

function contextCell(session) {
  const cell = element('span', 'session-context'), percent = contextPercent(session);
  if (percent === null) return emptyCell(cell, 'Context window not reported');
  const {used, window} = session.context;
  const meter = element('span', `context-meter${percent >= 80 ? ' is-high' : ''}`), fill = element('span');
  fill.style.width = `${percent}%`; meter.append(fill);
  meter.setAttribute('role', 'img'); meter.setAttribute('aria-label', `Context ${percent.toFixed(0)}% full`);
  cell.append(meter, element('span', '', `${percent.toFixed(0)}%`));
  cell.title = `${full(used)} of ${full(window)} tokens in context after the latest call`;
  return cell;
}

function tokensCell(session) {
  const cell = element('span', 'session-tokens'), tokens = sessionTokens(session);
  if (!tokens) return emptyCell(cell, 'Tokens not reported');
  cell.append(element('strong', '', compact(tokens.total)));
  const t = session.tokens || {};
  cell.title = [`Input ${full(t.input || 0)}`, `Cache read ${full(t.cacheRead || 0)}`, `Cache write ${full(t.cacheWrite || 0)}`, `Output ${full(t.output || 0)}`,
    ...(tokens.subagentCount ? [`Subagents ${full(tokens.subagents)}`] : []), `Total ${full(tokens.total)}`].join('\n');
  return cell;
}

/**
 * What each session cost (`harness:sessionId` → { reported, cost, costKinds }):
 * every usage record priced on its own (a cost the agent recorded wins), so
 * long-context requests get their own rates. See pricing.js.
 */
export function sessionCosts(rows, prices) {
  const costs = new Map();
  for (const row of rows) {
    if (!row.sessionId || !row.reported) continue;
    const key = `${row.harness}:${row.sessionId}`;
    const entry = costs.get(key) || { reported: true, cost: 0, costKinds: { recorded: 0, estimated: 0, free: 0, unpriced: 0 } };
    const spent = rowCost(row, prices, recordedCost(row));
    entry.cost += spent.amount; entry.costKinds[spent.kind]++;
    costs.set(key, entry);
  }
  return costs;
}

function costCell(spent) {
  const cell = element('span', 'session-cost');
  if (!spent) return emptyCell(cell, 'No usage records for this session');
  const text = groupCostText(spent);
  cell.append(element('strong', '', text));
  const { estimated, recorded, unpriced, free } = spent.costKinds;
  cell.title = [`${formatCost(spent.cost)} USD`,
    estimated ? 'Estimated at API list prices from the tokens reported. On a subscription you don’t pay this.' : '',
    recorded ? `${recorded} ${recorded === 1 ? 'cost' : 'costs'} reported by the agent` : '',
    unpriced ? `${unpriced} ${unpriced === 1 ? 'call' : 'calls'} without a price` : '',
    free && !estimated && !recorded ? 'Runs on this computer: free' : ''].filter(Boolean).join('\n');
  if (text === 'No price' || text === 'Free (local)') cell.classList.add('is-muted');
  return cell;
}

/** Share of a session's calls that failed, 0–100; null when no calls were recorded. */
export function errorPercent(outcome) {
  return outcome && outcome.ok + outcome.errors > 0 ? outcome.errors / (outcome.ok + outcome.errors) * 100 : null;
}

function errorCell(outcome) {
  const percent = errorPercent(outcome);
  if (percent === null) return emptyCell(element('span', 'session-errors'), 'No calls recorded');
  const cell = element('span', `session-errors${percent >= 20 ? ' is-high' : percent === 0 ? ' is-none' : ''}`);
  cell.append(element('strong', '', `${percent < 1 && percent > 0 ? '<1' : percent.toFixed(0)}%`));
  const calls = outcome.ok + outcome.errors;
  cell.title = `${full(outcome.errors)} of ${full(calls)} recorded call${calls === 1 ? '' : 's'} failed (tool errors, refusals and API errors)`;
  return cell;
}

export function combineSessions(local, conversations) {
  const ids = new Set(local.map(session => `${session.harness}:${session.sessionId}`));
  // A chat already listed by any of its agent sessions (current or before a clear) isn't added again.
  const listed = chat => chainOf(chat).some(part => ids.has(`${part.harness}:${part.id}`));
  return [...local, ...conversations.filter(chat => !listed(chat)).map(chat => ({
    id:`noai:${chat.id}`, sessionId:chat.resumeId || chat.id, title:chat.title, harness:chat.harness, model:chat.model,
    projectPath:chat.projectPath, startedAt:Date.parse(chat.createdAt)/1000, updatedAt:Date.parse(chat.updatedAt)/1000,
    messageCount:chat.messages.length, conversation:chat, sourcePath:'Saved in Noai',
  }))];
}

// The tool's name (the first line of its activity text), e.g. "Bash".
const toolName = text => (text || '').split('\n')[0].trim() || 'Tool';
// One collapsible line per tool call ("Bash · git status"), holding its input and, once it arrives, its output.
function appendActivities(article, activities) {
  for (const activity of activities) {
    if (!activity.text?.trim()) continue;
    if (activity.kind === 'output') {
      const step = article.querySelector('.session-tool-step:not(.has-output)');
      const target = step?.querySelector('details') || (() => { const details = element('details', ''); details.append(element('summary', '', 'Tool output')); const wrap = element('div', 'session-tool-step'); wrap.append(details); article.append(wrap); return details; })();
      target.append(element('p', 'job-tool-label', activity.isError ? 'Error' : 'Output'), element('pre', `job-tool-io${activity.isError ? ' is-error' : ''}`, activity.text));
      const owner = target.closest('.session-tool-step'); owner.classList.add('has-output'); if (activity.isError) owner.classList.add('is-failed');
      continue;
    }
    const details = element('details');
    if (activity.kind === 'thinking') { details.append(element('summary', '', 'Recorded thinking'), element('pre', '', activity.text)); article.append(details); continue; }
    const [name, ...rest] = activity.text.split('\n');
    const input = rest.join('\n').trim(), preview = toolPreview(input);
    const summary = element('summary');
    summary.append(element('span', 'job-tool-name', name.trim() || 'Tool'), ...(preview ? [element('code', 'job-tool-preview', preview)] : []));
    details.append(summary);
    if (input) details.append(toolInputNode(name, input));
    const wrap = element('div', 'session-tool-step'); wrap.append(details); article.append(wrap);
  }
}

export function initSessions({list, detail, getConversations, fetchMetrics, navigate, native, onInsight = () => {}}) {
  let lastPage = 0;
  let sessions = [], page = 0, selected = null, generation = 0, loading = null, listScroll = 0;
  const body = $('#sessions-body'), search = $('#sessions-search'), sort = $('#sessions-sort');
  const modelSelect = $('#sessions-model'), folderSelect = $('#sessions-folder');
  // Updated: a segmented control in the Filter popover.
  const periodInputs = [...document.querySelectorAll('input[name="sessions-period"]')];
  const periodSelect = {
    get value() { return periodInputs.find(input => input.checked)?.value || ''; },
    set value(next) { for (const input of periodInputs) input.checked = input.value === String(next || ''); },
  };
  const flagInputs = [...document.querySelectorAll('.sessions-filter-flags input[data-flag]')];
  const flags = () => Object.fromEntries(flagInputs.filter(input => input.checked).map(input => [input.dataset.flag, true]));
  let agent = '';
  // Calls and failures per session (`harness:sessionId`), from the metrics importer.
  let outcomes = new Map();
  const outcomeOf = session => outcomes.get(`${session.harness}:${session.sessionId}`);
  // What each session cost, from the same records (estimated at API prices).
  let metricRows = [], costs = new Map();
  const costOf = session => costs.get(`${session.harness}:${session.sessionId}`);
  // Sort and filters are remembered on this device.
  const saved = (() => { try { return JSON.parse(localStorage.getItem('noai.sessionsView') || '{}') || {}; } catch { return {}; } })();
  if ([...sort.options].some(option => option.value === saved.sort)) sort.value = saved.sort;
  periodSelect.value = ['1', '7', '30', '90'].includes(saved.period) ? saved.period : '';
  for (const input of flagInputs) input.checked = !!saved.flags?.[input.dataset.flag];
  let wantedModel = saved.model || '', wantedFolder = saved.folder || '';
  const remember = () => { try { localStorage.setItem('noai.sessionsView', JSON.stringify({ sort: sort.value, period: periodSelect.value, model: modelSelect.value, folder: folderSelect.value, flags: flags() })); } catch { /* not kept */ } };
  /** Fills a filter menu from the sessions on hand, with a count for each choice. */
  function fillOptions(select, allLabel, values, label = value => value) {
    const wanted = select.value || (select === modelSelect ? wantedModel : wantedFolder);
    const counts = new Map();
    for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
    const options = [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    select.replaceChildren(new Option(allLabel, ''), ...options.map(([value, count]) => { const option = new Option(`${label(value)} (${count})`, value); option.title = value; return option; }));
    select.value = counts.has(wanted) ? wanted : '';
  }
  // Filter tiles: all sessions, then one per agent that has any.
  function renderAgentFilter() {
    const counts = new Map();
    for (const session of sessions) if (session.harness) counts.set(session.harness, (counts.get(session.harness) || 0) + 1);
    if (agent && !counts.has(agent)) agent = '';
    const items = [{ id:'', label:'All sessions', count:sessions.length, icon:'chat', color:'var(--tile-sessions)' },
      ...[...counts].sort((a, b) => b[1]-a[1]).map(([id, count]) => ({ id, label:getHarness(id)?.label || id, count, icon:(getHarness(id)?.label || id).slice(0, 1).toUpperCase(), color:agentColor(id), agent:id }))];
    $('#sessions-filters').replaceChildren(filterTiles(items, agent, id => { agent = id; page = 0; render(); }));
  }
  function matchesFlags(session, only) {
    if (only.errors && !(outcomeOf(session)?.errors > 0)) return false;
    if (only.context && !(contextPercent(session) >= 80)) return false;
    if (only.big && !((sessionTokens(session)?.total || 0) >= 1e6)) return false;
    if (only.noai && !(session.conversation || String(session.id).startsWith('noai:'))) return false;
    if (only.subagents && !(session.subagents?.count > 0)) return false;
    if (only.hideArchived && session.archived) return false;
    return true;
  }
  /** Each filter in use, as a removable chip under the toolbar ("Model: opus ×"). */
  function renderActiveFilters(days, only) {
    const chips = [];
    const chip = (text, clear) => {
      const node = element('button', 'sessions-chip');
      node.type = 'button';
      node.setAttribute('aria-label', `Remove filter: ${text}`);
      node.append(element('span', '', text), element('span', 'sessions-chip-x', '×'));
      node.addEventListener('click', () => { clear(); page = 0; remember(); render(); });
      chips.push(node);
    };
    if (modelSelect.selectedIndex) chip(`Model: ${modelSelect.value || 'Default model'}`, () => { modelSelect.value = ''; wantedModel = ''; });
    if (folderSelect.selectedIndex) chip(`Folder: ${folderSelect.value ? basename(folderSelect.value) : 'No folder'}`, () => { folderSelect.value = ''; wantedFolder = ''; });
    if (days) chip(days === 1 ? 'Updated today' : `Updated in the last ${days} days`, () => { periodSelect.value = ''; });
    for (const input of flagInputs) if (only[input.dataset.flag]) chip(input.nextElementSibling.textContent, () => { input.checked = false; });
    const box = $('#sessions-active-filters');
    box.replaceChildren(...chips);
    box.hidden = !chips.length;
    const count = $('#sessions-filter-count');
    count.hidden = !chips.length;
    count.textContent = String(chips.length);
    $('#sessions-filter-button').classList.toggle('is-active', chips.length > 0);
  }
  function render() {
    renderAgentFilter();
    const query = search.value.trim().toLowerCase();
    const inAgent = sessions.filter(session => !agent || session.harness === agent);
    fillOptions(modelSelect, 'All models', inAgent.map(session => session.model || ''), value => value || 'Default model');
    fillOptions(folderSelect, 'All folders', inAgent.map(session => session.projectPath || ''), value => value ? basename(value) : 'No folder');
    const days = Number(periodSelect.value) || 0;
    const since = days ? (() => { const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1)); return start.getTime() / 1000; })() : 0;
    const model = modelSelect.value, folder = folderSelect.value, only = flags();
    const filtered = inAgent.filter(session => (!modelSelect.selectedIndex || (session.model || '') === model)
      && (!folderSelect.selectedIndex || (session.projectPath || '') === folder)
      && (!since || session.updatedAt >= since)
      && matchesFlags(session, only)
      && (!query || [session.title,session.projectPath,session.model,session.sessionId].some(value => value?.toLowerCase().includes(query))));
    renderActiveFilters(days, only);
    $('#sessions-clear').hidden = !(modelSelect.selectedIndex || folderSelect.selectedIndex || days || Object.keys(only).length || query || agent);
    const order = {
      title:(a,b) => a.title.localeCompare(b.title),
      oldest:(a,b) => a.updatedAt-b.updatedAt,
      tokens:(a,b) => (sessionTokens(b)?.total ?? -1)-(sessionTokens(a)?.total ?? -1) || b.updatedAt-a.updatedAt,
      context:(a,b) => (contextPercent(b) ?? -1)-(contextPercent(a) ?? -1) || b.updatedAt-a.updatedAt,
      errors:(a,b) => (errorPercent(outcomeOf(b)) ?? -1)-(errorPercent(outcomeOf(a)) ?? -1) || b.updatedAt-a.updatedAt,
      cost:(a,b) => (costOf(b)?.cost ?? -1)-(costOf(a)?.cost ?? -1) || b.updatedAt-a.updatedAt,
      'fewest-tokens':(a,b) => (sessionTokens(a)?.total ?? Infinity)-(sessionTokens(b)?.total ?? Infinity) || b.updatedAt-a.updatedAt,
      messages:(a,b) => (b.messageCount || 0)-(a.messageCount || 0) || b.updatedAt-a.updatedAt,
      duration:(a,b) => ((b.updatedAt-(b.startedAt || b.updatedAt)) - (a.updatedAt-(a.startedAt || a.updatedAt))) || b.updatedAt-a.updatedAt,
    }[sort.value] || ((a,b) => b.updatedAt-a.updatedAt);
    filtered.sort(order);
    const pages = Math.max(1, Math.ceil(filtered.length/PAGE_SIZE)); page = Math.min(page, pages-1);
    const head = element('div', 'sessions-head');
    head.setAttribute('role', 'row');
    for (const column of COLUMNS) {
      const button = element('button', `sessions-head-cell ${column.className}${sort.value === column.sort ? ' is-sorted' : ''}`, column.label);
      button.type = 'button'; button.setAttribute('role', 'columnheader');
      button.title = `Sort by ${column.label.toLowerCase()}`;
      if (sort.value === column.sort) button.setAttribute('aria-sort', column.sort === 'title' ? 'ascending' : 'descending');
      button.addEventListener('click', () => { sort.value = sort.value === column.sort ? 'recent' : column.sort; sort.dispatchEvent(new Event('change')); });
      head.append(button);
    }
    body.replaceChildren(...(filtered.length ? [head] : []));
    for (const session of filtered.slice(page*PAGE_SIZE, (page+1)*PAGE_SIZE)) {
      const label = getHarness(session.harness)?.label || session.harness || 'Agent';
      const where = session.projectPath ? basename(session.projectPath) : '';
      const item = row({
        leading: agentTile(session.harness, label),
        title: session.title || 'Untitled session',
        subtitle: [where, session.model || 'Default model', relativeTime(session.updatedAt), session.archived ? 'Archived' : session.conversation ? 'Noai' : ''].filter(Boolean).join(' · '),
        trailing: [errorCell(outcomeOf(session)), contextCell(session), tokensCell(session), costCell(costOf(session))],
        onClick: () => void open(session),
      });
      item.classList.add('session-row');
      item.title = `${session.title || 'Untitled session'}\n${session.projectPath || 'No project'} · ${label} · ${session.messageCount} messages\nUpdated ${date(session.updatedAt)}`;
      body.append(item);
    }
    $('#sessions-empty').hidden = filtered.length > 0;
    $('#sessions-page').textContent = filtered.length ? `${page*PAGE_SIZE+1}–${Math.min(filtered.length,(page+1)*PAGE_SIZE)} of ${filtered.length} · Page ${page+1} of ${pages}` : '';
    $('#sessions-previous').disabled = $('#sessions-first').disabled = page === 0;
    $('#sessions-next').disabled = $('#sessions-last').disabled = page === pages-1;
    lastPage = pages-1;
  }
  async function refresh() {
    if (loading) return loading;
    $('#sessions-status').textContent = native ? 'Reading local histories…' : 'Local histories are available in the desktop app.';
    $('#sessions-refresh').disabled = true;
    loading = (async () => {
      try {
        const [data, metrics] = await Promise.all([list(), fetchMetrics ? fetchMetrics().catch(() => null) : null]);
        if (metrics) { metricRows = normalizeMetrics(metrics.records || []); outcomes = sessionOutcomes(metricRows); costs = sessionCosts(metricRows, knownPrices()); }
        sessions = mergeChains(combineSessions(data.sessions || [], getConversations()), getConversations()); render();
        // Prices not known yet: show the table now, the costs once they arrive.
        if (metricRows.length) void loadPrices(metricRows).then(changed => { if (changed) { costs = sessionCosts(metricRows, knownPrices()); render(); } });
        $('#sessions-status').textContent = data.errors || data.parseErrors ? `${data.errors || 0} unreadable files · ${data.parseErrors || 0} malformed records skipped. Partial histories are shown.` : native ? '' : 'Showing saved Noai conversations';
      } catch (error) { $('#sessions-status').textContent = `Could not read sessions: ${String(error)}`; }
      finally { $('#sessions-refresh').disabled = false; loading = null; }
    })();
    return loading;
  }
  const PAGE = 100;
  let overview = null, earliest = 0, conversationRequest = 0;
  /** One page of a session's messages from `offset`, with the total count. */
  async function fetchPage(session, offset) {
    if (!session.conversation) return detail(session.id, offset);
    const messages = session.conversation.messages || [];
    return {
      messages: messages.slice(offset, offset + PAGE).map(message => ({ role: message.role, text: message.content, at: Date.parse(message.createdAt) / 1000 })),
      nextOffset: messages.length > offset + PAGE ? offset + PAGE : null, total: messages.length,
      records: offset === 0 && fetchMetrics ? (await fetchMetrics()).records || [] : [],
    };
  }
  /** Adds messages to `container` in order; tool-only lines join the agent's turn above them. */
  function renderTranscript(container, messages, session) {
    for (const message of messages) {
      // Tool results arrive as "user" lines and tool calls as text-free agent lines: they belong to the agent's turn above.
      const last = container.lastElementChild;
      if (!message.text && message.activities?.length && last?.classList.contains('is-assistant')) { appendActivities(last, message.activities); continue; }
      const role = ['user','assistant','tool','system','developer','notice'].includes(message.role) ? message.role : 'system';
      const article = element('article', `session-message is-${role === 'user' && !message.text ? 'assistant' : role}`);
      const header = element('header'); header.append(element('strong', '', message.role === 'user' && message.text ? 'You' : ['assistant','user'].includes(message.role) ? getHarness(session.harness)?.label || 'Assistant' : message.role === 'notice' ? 'Warning' : message.role), element('time', '', date(message.at)));
      const copy=element('button','job-copy','Copy');copy.type='button';
      copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText([message.text,...(message.activities || []).map(item=>item.text)].filter(Boolean).join('\n\n'));copy.textContent='Copied';}catch{copy.textContent='Copy unavailable';}});header.append(copy);
      if (role === 'notice') article.append(header, element('div', 'session-message-text', message.text));
      else if (['system','developer','tool','thinking','reasoning'].includes(message.role)) {
        const disclosure = element('details'); disclosure.append(element('summary', '', message.role === 'tool' ? toolName(message.text) : ['thinking','reasoning'].includes(message.role) ? 'Recorded thinking' : 'Session instructions'), element('pre', '', message.text)); article.append(header, disclosure);
      } else if (message.text) article.append(header, message.role === 'user' ? element('div', 'session-message-text', message.text) : renderMarkdown(message.text, 'session-message-text'));
      else article.append(header);
      appendActivities(article, message.activities || []);
      container.append(article);
    }
  }
  async function open(session, push = true) {
    if (!$('#view-sessions').hidden) listScroll = $('.main-content').scrollTop;
    selected = session; overview = null; const request = ++generation;
    if (push) history.pushState({sessionId:session.id}, '', `#session=${encodeURIComponent(session.id)}`);
    navigate('session');
    $('#session-heading').textContent = session.title || 'Untitled session';
    $('#session-id').textContent = session.sessionId || session.id || '';
    $('#session-agent').textContent = `${getHarness(session.harness)?.label || session.harness} · ${session.model || 'Default model'}`;
    $('#session-workdir').replaceChildren(workdirRow(session.projectPath || ''));
    $('#session-meta').textContent = `Started ${date(session.startedAt)} · Updated ${date(session.updatedAt)}${session.parts?.length ? ` · ${session.parts.length + 1} parts (context cleared or compacted); the transcript shows the latest` : ''}`;
    $('#session-source').textContent = `${session.sessionId}\n${session.sourcePath || ''}`;
    $('#session-original-prompt').hidden=true;$('#session-original-prompt').open=false;
    $('#session-statistics').replaceChildren();
    $('#session-summary').replaceChildren(summaryCard(session.projectPath ? [session.projectPath] : [], { refresh: !push }));
    $('#session-detail-status').textContent = 'Opening session…';
    $('.main-content').scrollTop = 0;
    const messages = session.conversation?.messages || [];
    try {
      const data = await fetchPage(session, 0);
      // Earlier parts of a cleared or compacted chat count toward the same session.
      const earlier = await Promise.all((session.parts || []).map(part => detail(part.id, 0).then(page => page.records || [], () => [])));
      if (request !== generation) return;
      overview = data;
      data.records = foldRecords([...earlier.flat(), ...(data.records || [])], getConversations());
      const runIds = new Set(messages.map(message => message.runId).filter(Boolean));
      const rows = normalizeMetrics(data.records || []).filter(row => !session.conversation || runIds.has(row.runId) || row.harness === session.harness && row.sessionId === session.sessionId).map(row => ({...row, runId:session.id}));
      const run = {runId:session.id, historyAvailable:false, elapsedLabel:'Session span', startedAt:session.startedAt, finishedAt:session.updatedAt, events:[]};
      renderSessionStats($('#session-statistics'), session, run, rows, 'Recorded usage for this session.');
      renderItemAnalytics($('#session-analytics'), rows, { what: 'this session' });
      const prompt=data.messages.find(message=>message.role==='user'&&message.text);
      $('#session-original-prompt').hidden=!prompt;
      $('#session-original-prompt p').textContent=prompt?.text || '';
      $('#session-detail-status').textContent = data.parseErrors ? `${data.parseErrors} malformed records skipped; this transcript is partial.` : !data.messages.length ? 'No readable conversation messages in this history.' : '';
    } catch (error) { if (request === generation) $('#session-detail-status').textContent = `Could not open session: ${String(error)}. Use Refresh session to retry.`; }
  }
  /** The conversation on its own page, opened at the newest messages. */
  async function openConversation() {
    const session = selected; if (!session) return;
    const request = ++conversationRequest;
    navigate('session-conversation');
    $('#session-conversation-heading').textContent = session.title || 'Untitled session';
    $('#session-conversation-agent').textContent = `${getHarness(session.harness)?.label || session.harness} · ${session.model || 'Default model'}`;
    $('#session-conversation-id').textContent = session.sessionId || session.id || '';
    const transcript = $('#session-transcript');
    transcript.replaceChildren();
    $('#session-load-earlier').hidden = $('#session-load-more').hidden = true;
    $('#session-conversation-status').textContent = 'Opening conversation…';
    try {
      const total = overview?.total ?? overview?.messages?.length ?? null;
      const start = total == null ? 0 : Math.max(0, total - PAGE);
      const data = start === 0 && overview ? overview : await fetchPage(session, start);
      if (request !== conversationRequest) return;
      earliest = start;
      renderTranscript(transcript, data.messages, session);
      $('#session-conversation-status').textContent = data.parseErrors ? `${data.parseErrors} malformed records skipped; this transcript is partial.` : !data.messages.length ? 'No readable conversation messages in this history.' : '';
      showNewer(data, session);
      $('#session-load-earlier').hidden = earliest === 0;
      $('#session-load-earlier').textContent = `Load earlier messages (${earliest})`;
      toBottom();
      $('#session-conversation-heading').focus({ preventScroll: true });
    } catch (error) { if (request === conversationRequest) $('#session-conversation-status').textContent = `Could not open the conversation: ${String(error)}`; }
  }
  function showNewer(data, session) {
    $('#session-load-more').hidden = data.nextOffset == null;
    $('#session-load-more').onclick = async () => {
      $('#session-load-more').disabled = true;
      try { const next = await fetchPage(session, data.nextOffset); renderTranscript($('#session-transcript'), next.messages, session); showNewer(next, session); }
      catch (error) { $('#session-conversation-status').textContent = `Could not load more messages: ${String(error)}`; }
      finally { $('#session-load-more').disabled = false; }
    };
  }
  // Earlier messages go above, keeping the messages on screen where they were.
  $('#session-load-earlier').addEventListener('click', async () => {
    const session = selected, button = $('#session-load-earlier'); if (!session || !earliest) return;
    button.disabled = true;
    try {
      const offset = Math.max(0, earliest - PAGE);
      const data = await fetchPage(session, offset);
      const page = element('div'); renderTranscript(page, data.messages.slice(0, earliest - offset), session);
      const main = $('.main-content'), before = main.scrollHeight;
      $('#session-transcript').prepend(...page.children);
      main.scrollTop += main.scrollHeight - before;
      earliest = offset;
      button.hidden = earliest === 0;
      button.textContent = `Load earlier messages (${earliest})`;
    } catch (error) { $('#session-conversation-status').textContent = `Could not load earlier messages: ${String(error)}`; }
    finally { button.disabled = false; }
  });
  function toTop() { $('.main-content').scrollTop = 0; }
  function toBottom() { const main = $('.main-content'); main.scrollTop = main.scrollHeight; requestAnimationFrame(() => { main.scrollTop = main.scrollHeight; }); }
  $('#session-conversation-top').addEventListener('click', toTop);
  $('#session-conversation-bottom').addEventListener('click', toBottom);
  $('#session-conversation-back').addEventListener('click', () => { ++conversationRequest; navigate('session'); $('#session-open-conversation').focus({ preventScroll: true }); });
  // Opened from a chat's stats: the back button returns to that chat.
  let backToChat = null;
  function setBackToChat(handler) {
    backToChat = handler;
    $('#session-back').textContent = handler ? '← Back to chat' : '← All sessions';
  }
  function back() {
    if (backToChat) { const handler = backToChat; setBackToChat(null); handler(); return; }
    ++generation; history.pushState({}, '', '#sessions'); navigate('sessions'); render(); $('.main-content').scrollTop=listScroll;
  }
  /** Shows a chat's session page; Back goes to `onBack` instead of the list. */
  async function openFromChat(id, onBack) {
    setBackToChat(onBack);
    history.pushState({ sessionId: id }, '', `#session=${encodeURIComponent(id)}`);
    await route();
  }
  $('#session-open-conversation').addEventListener('click', () => void openConversation());
  $('#session-insight').addEventListener('click', () => { if (selected) onInsight(selected); });
  $('#session-back').addEventListener('click', back);
  $('#session-refresh').addEventListener('click', () => { if (selected) void open(selected, false); });
  $('#sessions-refresh').addEventListener('click', () => void refresh());
  search.addEventListener('input', () => { page = 0; render(); });
  sort.addEventListener('change', () => { page = 0; remember(); render(); });
  for (const select of [modelSelect, folderSelect, ...periodInputs, ...flagInputs]) select.addEventListener('change', () => {
    wantedModel = modelSelect.value; wantedFolder = folderSelect.value;
    page = 0; remember(); render();
  });
  $('#sessions-clear').addEventListener('click', () => {
    agent = ''; search.value = ''; modelSelect.value = ''; folderSelect.value = ''; periodSelect.value = '';
    for (const input of flagInputs) input.checked = false;
    wantedModel = ''; wantedFolder = ''; page = 0; remember(); render();
  });
  // The Filter popover: opens under its button, closes on Done, Escape or a click elsewhere.
  const filterButton = $('#sessions-filter-button'), filterMenu = $('#sessions-filter-menu');
  const setMenu = open => {
    filterMenu.hidden = !open;
    filterButton.setAttribute('aria-expanded', String(open));
    if (open) (filterMenu.querySelector('select, input') || filterMenu).focus();
  };
  filterButton.addEventListener('click', () => setMenu(filterMenu.hidden));
  $('#sessions-filter-done').addEventListener('click', () => { setMenu(false); filterButton.focus(); });
  filterMenu.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); setMenu(false); filterButton.focus(); } });
  document.addEventListener('pointerdown', event => { if (!filterMenu.hidden && !event.target.closest('.sessions-filter-wrap')) setMenu(false); });
  $('#sessions-previous').addEventListener('click', () => { page--; render(); });
  $('#sessions-next').addEventListener('click', () => { page++; render(); });
  $('#sessions-first').addEventListener('click', () => { page = 0; render(); });
  $('#sessions-last').addEventListener('click', () => { page = lastPage; render(); });
  async function route() {
    if (!location.hash.startsWith('#session=') && backToChat) setBackToChat(null);
    if (location.hash.startsWith('#session=')) {
      let id; try { id = decodeURIComponent(location.hash.slice(9)); } catch { return; }
      if (!sessions.length) await refresh();
      const session = sessions.find(item => item.id === id);
      if (session) await open(session, false);
      else { navigate('sessions'); $('#sessions-status').textContent = 'That session is no longer available. Refresh to check local histories.'; }
    } else if (location.hash === '#sessions' || selected) { ++generation; navigate('sessions'); }
  }
  window.addEventListener('popstate', () => void route());
  return {refresh, route, openFromChat};
}
