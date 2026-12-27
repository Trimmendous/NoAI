import { element } from './dom.js';
import { getHarness } from '../core/catalog.js';
import { normalizeMetrics } from '../core/metrics.js';
import { agentColor, agentLogo, filterTiles, group, pill, row } from './ui.js';
import { describeModel, placeModelCard } from './model-card.js';
import { renderFlocks } from './model-flocks.js';
import { renderSolar } from './model-solar.js';
import { byVendor, hostVendor } from '../core/model-vendor.js';

const LAST_LISTED = 'noai.lastListedModels';

// Models tab: every agent on this computer and the models it can use, from
// what the CLI lists, the user's CLI settings, local history and IDs typed into
// Noai. Nothing is hardcoded. The
// selected agent sits in the middle of a graph with its models around it;
// lines are thicker for models that have been used in the last 30 days.

const $ = selector => document.querySelector(selector);
const NS = 'http://www.w3.org/2000/svg';
const MONTH = 30 * 86400;
const AGENT = Symbol('agent');
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Positions on one or two ellipses around the centre, starting at the top. */
export function layoutNodes(count, { cx, cy, rx, ry }) {
  const twoRings = count > 10;
  return Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + index * 2 * Math.PI / count;
    const scale = twoRings && index % 2 ? .68 : 1;
    return { x: cx + Math.cos(angle) * rx * scale, y: cy + Math.sin(angle) * ry * scale };
  });
}

/**
 * The graph and its details card. Selecting a model, or the agent in the
 * middle, opens the same card as the Flocks view. `selection` is the selected
 * model's ID, AGENT for the agent or null; `onSelect` hears every change, so a
 * refresh can redraw the graph with the card still open.
 */
function renderGraph(agent, models, usage, { selection = null, onSelect = () => {}, onChat = null } = {}) {
  const width = 760, height = models.length > 10 ? 460 : 400, cx = width / 2, cy = height / 2;
  const color = agentColor(agent.id);
  const max = Math.max(1, ...models.map(model => usage.get(model.id) || 0));
  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'model-graph', role: 'group', 'aria-label': `${agent.label} can use ${models.length} model${models.length === 1 ? '' : 's'}. Select one for details.` });
  root.style.setProperty('--agent', color);
  const stage = element('div', 'flock-stage');
  const details = element('div', 'flock-details');
  details.hidden = true;
  details.setAttribute('role', 'dialog');
  details.setAttribute('aria-label', 'Model details');
  details.style.setProperty('--agent', color);
  const picks = new Map(); // model ID (or AGENT) → { node, link }
  let selected = null;

  function select(id, { focus = false } = {}) {
    const pick = picks.get(id);
    if (!pick) return;
    clear(false);
    selected = id;
    root.classList.add('has-selection');
    for (const node of [pick.node, pick.link]) node?.classList.add('is-selected');
    pick.node.setAttribute('aria-expanded', 'true');
    details.replaceChildren(...describeModel({
      agent, models: models.map(model => ({ ...model, used: usage.get(model.id) || 0 })), leader: id === AGENT,
      model: id === AGENT ? null : { ...models.find(model => model.id === id), used: usage.get(id) || 0 },
    }, { onClose: close, onChat, onPick: model => select(model.id, { focus: true }) }));
    details.hidden = false;
    placeModelCard(stage, details, pick.node);
    if (focus) pick.node.focus({ preventScroll: true });
    onSelect(id);
  }
  function clear(notify = true) {
    if (selected === null) return;
    const { node, link } = picks.get(selected);
    for (const item of [node, link]) item?.classList.remove('is-selected');
    node.setAttribute('aria-expanded', 'false');
    root.classList.remove('has-selection');
    selected = null;
    details.hidden = true;
    details.replaceChildren();
    if (notify) onSelect(null);
  }
  /** Closes the card and hands the keyboard back to what opened it. */
  function close() {
    const node = picks.get(selected)?.node;
    clear();
    node?.focus({ preventScroll: true });
  }
  function selectable(node, id, label, link = null) {
    for (const [key, value] of Object.entries({ tabindex: 0, role: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': label })) node.setAttribute(key, value);
    picks.set(id, { node, link });
    const toggle = event => { event.stopPropagation(); if (selected === id) clear(); else select(id); };
    node.addEventListener('click', toggle);
    node.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(event); } });
  }
  const links = svg('g', { class: 'model-links' }), nodes = svg('g', { class: 'model-nodes' });
  const points = layoutNodes(models.length, { cx, cy, rx: width / 2 - 100, ry: height / 2 - 40 });
  models.forEach((model, index) => {
    const { x, y } = points[index];
    const used = usage.get(model.id) || 0;
    // A gentle curve, bowed away from the centre line.
    const mx = (cx + x) / 2 + (y - cy) * .12, my = (cy + y) / 2 - (x - cx) * .12;
    const link = svg('path', { d: `M${cx},${cy} Q${mx},${my} ${x},${y}`, class: `model-link${used ? ' is-used' : ''}`, 'stroke-width': used ? 1.5 + 3 * Math.sqrt(used / max) : 1.25 });
    links.append(link);
    const label = model.label || model.id;
    const shown = label.length > 26 ? `${label.slice(0, 25)}…` : label, usageText = used ? compact(used) : '';
    const w = Math.max(84, shown.length * 7.4 + 38 + (used ? usageText.length * 6.8 + 10 : 0)), h = 32;
    const node = svg('g', { class: `model-node${used ? ' is-used' : ''}${['agent', 'saved'].includes(model.source) ? '' : ' is-custom'}`, transform: `translate(${x - w / 2} ${y - h / 2})` });
    node.append(svg('title', {}, `${label} (${model.id})${used ? ` · ${compact(used)} tokens in 30 days` : ''}`));
    node.append(svg('rect', { width: w, height: h, rx: h / 2, class: 'model-node-bg' }));
    node.append(svg('circle', { cx: 15, cy: h / 2, r: 4.5, class: 'model-node-dot' }));
    node.append(svg('text', { x: 26, y: h / 2, class: 'model-node-label' }, shown));
    if (used) node.append(svg('text', { x: w - 13, y: h / 2, class: 'model-node-usage', 'text-anchor': 'end' }, usageText));
    selectable(node, model.id, `${label}${used ? `, ${compact(used)} tokens in 30 days` : ', not used lately'}`, link);
    nodes.append(node);
  });
  const centre = svg('g', { class: 'model-centre' });
  centre.append(svg('circle', { cx, cy, r: 58, class: 'model-centre-halo' }), svg('circle', { cx, cy, r: 44, class: 'model-centre-disc' }));
  centre.append(svg('text', { x: cx, y: cy - 3, class: 'model-centre-letter' }, agent.label.slice(0, 1).toUpperCase()));
  centre.append(svg('text', { x: cx, y: cy + 19, class: 'model-centre-label' }, agent.label));
  selectable(centre, AGENT, `${agent.label}, ${models.length} model${models.length === 1 ? '' : 's'}`);
  root.append(links, nodes, centre);
  // With a logo file, the centre shows the logo on a white disc instead of the letter.
  void agentLogo(agent.id).then(logo => {
    if (!logo) return;
    centre.classList.add('has-logo');
    centre.querySelector('.model-centre-letter')?.remove();
    centre.append(svg('image', { href: logo.url, x: cx - 20, y: cy - 30, width: 40, height: 40, class: `model-centre-logo${logo.mono ? ' is-mono' : ''}` }));
  });
  stage.append(root, details);
  root.addEventListener('click', () => clear());
  stage.addEventListener('keydown', event => { if (event.key === 'Escape' && selected !== null) { event.stopPropagation(); close(); } });
  return { stage, select, restore: () => { if (selection !== null) select(selection); } };
}

export function initModels({ getRuntime, getModels, getCustomModels, fetchMetrics, native, onChat = null }) {
  const view = $('#models-content');
  const cache = new Map();
  let usage = new Map(), seen = new Map(), selected = '', loading = null;
  let picked = null; // the graph's open card, kept across refreshes
  let mode = 'flocks';
  try { const saved = localStorage.getItem('noai.modelsView'); if (['graph', 'solar'].includes(saved)) mode = saved; } catch { /* storage unavailable */ }

  // Flocks or Solar systems (every agent at once) or Graph (one agent at a time), remembered per computer.
  function viewSwitch() {
    const box = element('div', 'segmented-options models-view-switch');
    box.setAttribute('role', 'radiogroup');
    box.setAttribute('aria-label', 'Models view');
    for (const [id, text] of [['flocks', 'Flocks'], ['solar', 'Solar systems'], ['graph', 'Graph']]) {
      const label = element('label');
      const input = element('input');
      input.type = 'radio'; input.name = 'models-view'; input.value = id; input.checked = mode === id;
      input.addEventListener('change', () => {
        mode = id;
        try { localStorage.setItem('noai.modelsView', id); } catch { /* storage unavailable */ }
        render();
      });
      label.append(input, element('span', '', text));
      box.append(label);
    }
    return box;
  }

  function renderSky(agents) {
    // Only agents with models get a flock or a solar system; the rest are named below.
    const withModels = agents.filter(agent => modelsFor(agent.id).length);
    const flocks = withModels.map(agent => {
      const label = getHarness(agent.id)?.label || agent.label || agent.id;
      const models = modelsFor(agent.id).map(model => ({ ...model, used: usage.get(`${agent.id}:${model.id}`) || 0 }));
      return { agent: { id: agent.id, label, version: agent.version || '', path: agent.path || '' }, models };
    });
    const reducedMotion = document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sky = mode === 'solar' ? renderSolar(flocks, { reducedMotion, onChat }) : renderFlocks(flocks, { reducedMotion, onChat });
    const without = agents.filter(agent => !withModels.includes(agent));
    if (!without.length) return sky;
    const fragment = document.createDocumentFragment();
    fragment.append(sky, element('p', 'ui-footnote', noModelsNote(without)));
    return fragment;
  }

  const agentLabel = agent => getHarness(agent.id)?.label || agent.label || agent.id;
  function noModelsNote(agents) {
    const names = agents.map(agentLabel);
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    return loading ? `Still looking for models for ${list}…` : `No models found for ${list}: ${names.length > 1 ? 'they' : 'it'} didn’t list any, none are in ${names.length > 1 ? 'their' : 'its'} settings, and none appear in your history. You can still type a model ID when starting a chat or job.`;
  }

  const installed = () => (getRuntime()?.harnesses || []).filter(item => item.installed);

  // Some agents list models from their service (none while offline), others
  // from the installed CLI. Keep each agent's last list so going offline
  // doesn't empty its column; those show as "last listed".
  function withLastListed(agentId, models) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(LAST_LISTED) || '{}') || {}; } catch { /* start over */ }
    const listed = models.filter(model => model.source === 'agent');
    if (listed.length) {
      saved[agentId] = { at: Math.floor(Date.now() / 1000), models: listed.map(({ id, label }) => ({ id, label })) };
      try { localStorage.setItem(LAST_LISTED, JSON.stringify(saved)); } catch { /* not kept */ }
      return models;
    }
    const last = saved[agentId];
    if (!last?.models?.length) return models;
    return [...last.models.filter(model => !models.some(item => item.id === model.id)).map(model => ({ ...model, source: 'saved', savedAt: last.at })), ...models];
  }

  async function refresh(force = false) {
    if (!native) { render(); return; }
    if (loading) return loading;
    $('#models-refresh').disabled = true;
    $('#models-status').textContent = 'Looking for models…';
    loading = (async () => {
      if (force) cache.clear();
      await Promise.all(installed().map(async agent => {
        if (cache.has(agent.id)) return;
        try {
          const found = await getModels(agent.id);
          cache.set(agent.id, withLastListed(agent.id, (Array.isArray(found) ? found : []).map(item => typeof item === 'string' ? { id: item, label: item, source: 'agent' } : { id: item.id, label: item.label || item.id, source: item.source || 'agent' })));
        } catch { cache.set(agent.id, withLastListed(agent.id, [])); }
      }));
      try {
        const since = Date.now() / 1000 - MONTH;
        const rows = normalizeMetrics((await fetchMetrics())?.records || []);
        usage = new Map(); seen = new Map();
        for (const item of rows) {
          // Every model that ever answered counts as available, custom ones included.
          if (item.model && !item.model.startsWith('<') && item.harness !== 'unknown') {
            if (!seen.has(item.harness)) seen.set(item.harness, new Set());
            seen.get(item.harness).add(item.model);
          }
          if (!item.reported || item.at < since) continue;
          const key = `${item.harness}:${item.model}`;
          usage.set(key, (usage.get(key) || 0) + item.inputTokens + item.outputTokens);
        }
      } catch { usage = new Map(); }
      $('#models-status').textContent = '';
    })().finally(() => { loading = null; $('#models-refresh').disabled = false; render(); });
    return loading;
  }

  // The agent's own list and its settings (from the backend), then models
  // seen in local history, then IDs typed into Noai. No presets anywhere.
  function modelsFor(agentId) {
    const models = [...(cache.get(agentId) || [])];
    const add = (id, source) => { if (id && !models.some(model => model.id === id)) models.push({ id, label: id, source, custom: source === 'noai' }); };
    for (const id of seen.get(agentId) || []) add(id, 'history');
    for (const id of getCustomModels()?.[agentId] || []) add(id, 'noai');
    return models;
  }

  function render() {
    const agents = installed();
    if (!native || !agents.length) {
      const empty = element('div', 'scheduled-empty-state');
      empty.append(element('h3', '', native ? 'No agents found' : 'Open the desktop app'), element('p', '', native ? 'Install Claude Code, Codex or another supported agent CLI and sign in, then refresh.' : 'Models are read from the agents installed on this computer.'));
      view.replaceChildren(empty);
      return;
    }
    if (!agents.some(agent => agent.id === selected)) selected = agents[0].id;
    // Nothing to draw yet: no flocks, solar systems or graph, just say so.
    if (!agents.some(agent => modelsFor(agent.id).length)) {
      const empty = element('div', 'scheduled-empty-state');
      empty.append(element('h3', '', loading ? 'Looking for models…' : 'No models found'), element('p', '', loading ? 'Asking each agent which models it can use.' : noModelsNote(agents)));
      view.replaceChildren(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    fragment.append(viewSwitch());
    if (mode === 'flocks' || mode === 'solar') {
      fragment.append(renderSky(agents));
      view.replaceChildren(fragment);
      return;
    }
    fragment.append(filterTiles(agents.map(agent => ({ id: agent.id, label: getHarness(agent.id)?.label || agent.label || agent.id, count: modelsFor(agent.id).length, icon: (agent.label || agent.id).slice(0, 1).toUpperCase(), color: agentColor(agent.id), agent: agent.id })), selected, id => { selected = id; picked = null; render(); }, 'models-agents'));

    const agent = agents.find(item => item.id === selected);
    const label = getHarness(agent.id)?.label || agent.label || agent.id;
    const models = modelsFor(agent.id);
    const usageFor = new Map(models.map(model => [model.id, usage.get(`${agent.id}:${model.id}`) || 0]));
    const card = element('figure', 'model-graph-card');
    card.style.setProperty('--agent', agentColor(agent.id));
    const graph = models.length ? renderGraph({ id: agent.id, label, version: agent.version || '', path: agent.path || '' }, models, usageFor, { selection: picked, onSelect: id => { picked = id; }, onChat }) : null;
    if (graph) card.append(graph.stage);
    else card.append(element('p', 'ui-list-empty', loading ? 'Looking for models…' : `${label} didn’t list any models, none are set in its settings, and none appear in your history yet. You can still type a model ID when starting a chat or job.`));
    const caption = element('figcaption', 'model-graph-caption');
    caption.append(element('span', 'model-key is-used', 'Used in the last 30 days'), element('span', 'model-key', 'Available'), element('span', 'model-key is-custom', 'From your settings or history'));
    if (models.length) card.append(caption);
    fragment.append(card);

    const toRow = model => {
      const used = usageFor.get(model.id) || 0;
      const from = { agent: `Listed by ${label}`, saved: `Last listed by ${label}${model.savedAt ? ` on ${new Date(model.savedAt * 1000).toLocaleDateString()}` : ''} (it couldn’t list models just now)`, settings: `From your ${label} settings`, history: 'Seen in your history', noai: 'Added by you in Noai' }[model.source] || '';
      return row({
        title: model.label || model.id,
        subtitle: [model.label && model.label !== model.id ? model.id : '', from].filter(Boolean).join(' · '),
        trailing: [used ? `${compact(used)} tokens · 30 days` : pill('Not used lately')],
        onClick: () => {
          card.scrollIntoView({ block: 'nearest' });
          graph.select(model.id, { focus: true });
        },
      });
    };
    // A host serving several makers' models shows them nested: "Antigravity › Anthropic".
    const sorted = [...models].sort((a, b) => (usageFor.get(b.id) || 0) - (usageFor.get(a.id) || 0));
    const makers = byVendor(sorted);
    if (makers.length > 1 || (makers[0] && makers[0].vendor.id && makers[0].vendor.id !== hostVendor(agent.id))) {
      for (const { vendor, models: own } of makers) fragment.append(group(`${label} › ${vendor.label}`, own.map(toRow)));
    } else if (sorted.length) fragment.append(group(`${label} models`, sorted.map(toRow)));
    const details = [agent.version ? `Version ${agent.version}` : '', agent.path || ''].filter(Boolean).join(' · ');
    if (details) fragment.append(element('p', 'ui-footnote', details));
    view.replaceChildren(fragment);
    graph?.restore();
  }

  $('#models-refresh').addEventListener('click', () => void refresh(true));
  return { refresh, render };
}
