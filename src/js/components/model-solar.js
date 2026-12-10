import { hostedLine, makersLine } from '../core/model-vendor.js';
import { element } from './dom.js';
import { agentColor, agentLogo, agentTile } from './ui.js';

// Models tab, solar view: every installed agent is a sun in its own little
// solar system, and its models are planets orbiting it. Planets are sized by
// tokens used in the last 30 days; the busiest orbit closest and fastest,
// unused ones are dim, and models from your settings or history ride dashed
// orbits. Each system has its own star field and nebula, seeded by the
// agent's ID and tinted with its colour, so no two skies match. Select a
// planet to pause and see its model.

const NS = 'http://www.w3.org/2000/svg';
const W = 420, H = 300, CX = W / 2, CY = H / 2 + 6;
const MAX_ORBITS = 7;
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A small seeded random generator (mulberry32), so a sky is the same each time. */
export function seeded(text) {
  let seed = 2166136261;
  for (const char of String(text)) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Where each model orbits: the busiest closest. Up to `MAX_ORBITS` rings;
 * past that, planets share rings, spread evenly around them.
 */
export function layoutOrbits(models) {
  const ordered = [...models].sort((a, b) => (b.used || 0) - (a.used || 0) || String(a.label || a.id).localeCompare(String(b.label || b.id)));
  const rings = Math.min(MAX_ORBITS, ordered.length);
  const max = Math.max(0, ...ordered.map(model => model.used || 0));
  // Spread planets evenly over the rings (the busiest on the inner ones).
  const ringOf = index => Math.floor(index * rings / Math.max(1, ordered.length));
  const counts = new Map();
  for (let index = 0; index < ordered.length; index++) counts.set(ringOf(index), (counts.get(ringOf(index)) || 0) + 1);
  const seen = new Map();
  return ordered.map((model, index) => {
    const ring = ringOf(index);
    const slot = seen.get(ring) || 0;
    seen.set(ring, slot + 1);
    const inRing = counts.get(ring);
    return {
      model, ring,
      // Orbits widen outwards and flatten into ellipses, as if seen at a tilt.
      // The first orbit clears the sun's corona.
      rx: 80 + ring * (rings > 1 ? (CX - 96) / (rings - 1) : 0),
      start: (slot / Math.max(1, inRing)) * Math.PI * 2 + ring * 0.9,
      // Inner planets move faster (roughly like Kepler's third law).
      speed: 0.42 / Math.pow(1 + ring * 0.55, 1.5),
      size: model.used > 0 && max > 0 ? 4.5 + 5.5 * Math.sqrt(model.used / max) : 3.2,
      used: model.used > 0,
    };
  });
}

// Planet colours are decoration, not data: one of eight token colours per
// planet. Used or not is shown by brightness, and the key below says so.
const PLANETS = 8;

/** A gradient stop whose colour is a CSS custom property (tokens.css). */
function stop(offset, token, opacity = 1) {
  const node = svg('stop', { offset });
  node.style.stopColor = `var(${token})`;
  node.style.stopOpacity = String(opacity);
  return node;
}

/** Shared light and shadow for every planet in a system: lit from the sun's side. */
function shading(defs, key) {
  const light = svg('radialGradient', { id: `${key}-light`, cx: '32%', cy: '30%', r: '70%' });
  light.append(stop('0%', '--solar-highlight', 0.75), stop('60%', '--solar-highlight', 0));
  const shade = svg('radialGradient', { id: `${key}-shade`, cx: '35%', cy: '32%', r: '80%' });
  shade.append(stop('55%', '--solar-shade', 0), stop('100%', '--solar-shade', 0.65));
  defs.append(light, shade);
}

/** The system's own sky: a nebula in the agent's colour, a second haze, and a seeded star field. */
function sky(defs, root, key, rand, motion) {
  const nebula = svg('radialGradient', { id: `${key}-nebula`, cx: `${25 + rand() * 50}%`, cy: `${25 + rand() * 50}%`, r: '70%' });
  nebula.append(stop('0%', '--agent', 0.34), stop('45%', '--agent', 0.1), stop('100%', '--agent', 0));
  const haze = svg('radialGradient', { id: `${key}-haze`, cx: `${rand() * 100}%`, cy: `${rand() * 100}%`, r: '55%' });
  const tint = `--solar-planet-${1 + Math.floor(rand() * PLANETS)}`;
  haze.append(stop('0%', tint, 0.18), stop('100%', tint, 0));
  defs.append(nebula, haze);
  root.append(
    svg('rect', { width: W, height: H, class: 'solar-space' }),
    svg('rect', { width: W, height: H, fill: `url(#${key}-haze)` }),
    svg('rect', { width: W, height: H, fill: `url(#${key}-nebula)` }),
  );
  const stars = svg('g', { class: 'solar-stars', 'aria-hidden': 'true' });
  const count = 70 + Math.floor(rand() * 60);
  for (let i = 0; i < count; i++) {
    const big = rand() < 0.08;
    const star = svg('circle', { cx: (rand() * W).toFixed(1), cy: (rand() * H).toFixed(1), r: (big ? 0.9 + rand() * 0.8 : 0.25 + rand() * 0.6).toFixed(2), class: `solar-star${rand() < 0.12 ? ' is-warm' : rand() < 0.1 ? ' is-cool' : ''}` });
    star.style.opacity = (0.35 + rand() * 0.65).toFixed(2);
    if (motion && rand() < 0.18) {
      star.classList.add('is-twinkling');
      star.style.animationDelay = `-${(rand() * 5).toFixed(2)}s`;
      star.style.animationDuration = `${(2.5 + rand() * 4).toFixed(2)}s`;
    }
    stars.append(star);
  }
  root.append(stars);
}

/**
 * Renders every system. `systems` is [{ agent: {id, label}, models: [{id,
 * label, source, used}] }]. Returns the card; its animation stops on its own
 * once the card leaves the document.
 */
export function renderSolar(systems, { reducedMotion = false, onChat = null } = {}) {
  const card = element('figure', 'solar-card');
  const grid = element('div', 'solar-grid');
  const toolbar = element('div', 'solar-toolbar');
  const hint = element('span', 'flock-hint', 'Select a planet to pause and see its model.');
  const pause = element('button', 'secondary-button');
  pause.type = 'button';
  toolbar.append(hint, pause);
  let paused = reducedMotion, selected = null, t = 0, last = performance.now();
  const orbiting = [];

  function setPaused() {
    pause.textContent = paused ? 'Play' : 'Pause';
    pause.setAttribute('aria-pressed', String(paused));
    card.classList.toggle('is-paused', paused || !!selected);
  }

  systems.forEach(({ agent, models }, index) => {
    const key = `solar-${index}`;
    const rand = seeded(agent.id);
    const panel = element('section', 'solar-system');
    panel.style.setProperty('--agent', agentColor(agent.id));
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'solar-sky', role: 'group', 'aria-label': `${agent.label}: ${models.length} model${models.length === 1 ? '' : 's'}` });
    const defs = svg('defs');
    root.append(defs);
    sky(defs, root, key, rand, !reducedMotion);
    shading(defs, key);

    const layout = layoutOrbits(models);
    const rings = [...new Set(layout.map(item => item.ring))];
    const orbits = svg('g', { class: 'solar-orbits', 'aria-hidden': 'true' });
    const ringNodes = new Map();
    for (const ring of rings) {
      const sample = layout.find(item => item.ring === ring);
      const custom = layout.filter(item => item.ring === ring).every(item => item.model.source === 'history' || item.model.source === 'noai');
      const ellipse = svg('ellipse', { cx: CX, cy: CY, rx: sample.rx, ry: sample.rx * 0.42, class: `solar-orbit${custom ? ' is-custom' : ''}` });
      ringNodes.set(ring, ellipse);
      orbits.append(ellipse);
    }
    root.append(orbits);

    // The sun: a corona in the agent's colour, a bright core, and its logo.
    const sunGlow = svg('radialGradient', { id: `${key}-sun` });
    sunGlow.append(stop('0%', '--solar-sun-core'), stop('38%', '--solar-sun-glow'), stop('62%', '--agent', 0.85), stop('100%', '--agent', 0));
    defs.append(sunGlow);
    const sun = svg('g', { class: 'solar-sun' });
    sun.append(svg('circle', { cx: CX, cy: CY, r: 46, fill: `url(#${key}-sun)`, class: 'solar-corona' }), svg('circle', { cx: CX, cy: CY, r: 19, class: 'solar-core' }));
    root.append(sun);

    // Planets in front of the sun pass over it; those behind pass under it.
    const back = svg('g'), front = svg('g');
    root.insertBefore(back, sun);
    root.append(front);
    const planets = layout.map((item, n) => {
      const { model } = item;
      const name = model.label || model.id;
      const node = svg('g', { class: `solar-planet${item.used ? '' : ' is-idle'}`, tabindex: 0, role: 'button', 'aria-label': `${name}${item.used ? `, ${compact(model.used)} tokens in 30 days` : ', not used lately'}` });
      node.append(svg('title', {}, `${name}${item.used ? ` · ${compact(model.used)} tokens in 30 days` : ' · not used lately'}`));
      // A bigger, invisible target so small planets are easy to hit.
      node.append(svg('circle', { r: Math.max(12, item.size + 6), class: 'solar-hit' }));
      if (n === 0 && item.used) node.append(svg('ellipse', { rx: item.size * 2, ry: item.size * 0.62, class: 'solar-ring' }));
      const body = svg('circle', { r: item.size, class: 'solar-body' });
      body.style.fill = `var(--solar-planet-${1 + Math.floor(rand() * PLANETS)})`;
      node.append(body, svg('circle', { r: item.size, fill: `url(#${key}-light)`, class: 'solar-shine' }), svg('circle', { r: item.size, fill: `url(#${key}-shade)`, class: 'solar-shine' }));
      if (n === 0 && item.used) node.append(svg('path', { d: `M${-item.size * 2} 0A${item.size * 2} ${item.size * 0.62} 0 0 0 ${item.size * 2} 0`, class: 'solar-ring is-front' }));
      // The name rides with its planet, centred just below it, so it never jumps.
      // Busy systems name the used models; the rest show on hover or focus.
      const always = layout.length <= 8 || item.used;
      node.append(svg('text', { y: (item.size + 11).toFixed(1), 'text-anchor': 'middle', class: `solar-label${always ? '' : ' is-on-demand'}` }, name.length > 24 ? `${name.slice(0, 23)}…` : name));
      const choose = event => { event.stopPropagation(); select({ panel, agent, model, models, item, orbit: ringNodes.get(item.ring) }); };
      node.addEventListener('click', choose);
      node.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(event); } });
      back.append(node);
      return { node, item };
    });

    const head = element('header', 'solar-head');
    head.append(agentTile(agent.id, agent.label, 'solar-tile'));
    const copy = element('div', 'solar-title');
    const usedCount = layout.filter(item => item.used).length;
    const makers = makersLine(agent, models);
    copy.append(element('strong', '', agent.label), element('span', '', `${models.length} model${models.length === 1 ? '' : 's'} · ${usedCount} used lately${makers ? ` · ${makers}` : ''}`));
    head.append(copy);
    const details = element('div', 'solar-details');
    details.hidden = true;
    if (!models.length) root.append(svg('text', { x: CX, y: H - 26, 'text-anchor': 'middle', class: 'solar-empty' }, 'No models listed yet'));
    panel.append(head, root, details);
    grid.append(panel);
    const system = { panel, root, planets, back, front, hover: false, phase: rand() * 10, details, visible: true };
    panel.addEventListener('pointerenter', () => { system.hover = true; });
    panel.addEventListener('pointerleave', () => { system.hover = false; });
    orbiting.push(system);

    void agentLogo(agent.id).then(logo => {
      if (!logo) { sun.append(svg('text', { x: CX, y: CY + 6, 'text-anchor': 'middle', class: 'solar-initial' }, agent.label.slice(0, 1).toUpperCase())); return; }
      sun.append(svg('image', { href: logo.url, x: CX - 11, y: CY - 11, width: 22, height: 22, class: 'solar-logo' }));
    });
  });

  function select(pick) {
    if (selected?.model === pick.model) { clear(); return; }
    clear(false);
    selected = pick;
    pick.panel.classList.add('has-selection');
    const planet = orbiting.flatMap(system => system.planets).find(entry => entry.item.model === pick.model);
    planet?.node.classList.add('is-selected');
    pick.orbit?.classList.add('is-selected');
    const { agent, model, models, item } = pick;
    const total = models.reduce((sum, entry) => sum + (entry.used || 0), 0);
    const from = { agent: `Listed by ${agent.label}`, saved: `Last listed by ${agent.label} (it couldn’t list models just now)`, settings: `From your ${agent.label} settings`, history: 'Seen in your history', noai: 'Added by you in Noai' }[model.source] || '';
    const close = element('button', 'flock-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close and let the planets move on');
    close.addEventListener('click', event => { event.stopPropagation(); clear(); });
    // A strip under the sky (it never covers the planets): name and usage,
    // the model ID to copy, Chat, and close.
    const title = element('div', 'solar-details-title');
    title.append(element('strong', '', model.label || model.id), element('span', '', [item.used ? `${compact(model.used)} tokens in 30 days · ${Math.round(total ? model.used / total * 100 : 0)}% of ${agent.label}` : 'Not used lately', from, hostedLine(agent, model)].filter(Boolean).join(' · ')));
    const id = element('div', 'solar-details-id');
    const code = element('code', '', model.id);
    const copy = element('button', 'text-button', 'Copy');
    copy.type = 'button';
    copy.addEventListener('click', async event => {
      event.stopPropagation();
      try { await navigator.clipboard.writeText(model.id); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); }
      catch { copy.textContent = 'Select to copy'; }
    });
    id.append(code, copy);
    const actions = element('div', 'solar-details-actions');
    if (onChat) {
      const chat = element('button', 'primary-button is-compact', 'Chat');
      chat.type = 'button';
      chat.title = `Start a chat with ${model.label || model.id}`;
      chat.addEventListener('click', event => { event.stopPropagation(); onChat(agent.id, model.id); });
      actions.append(chat);
    }
    actions.append(close);
    pick.panel.querySelector('.solar-details').replaceChildren(title, id, actions);
    pick.panel.querySelector('.solar-details').hidden = false;
    hint.textContent = 'Paused. Select the planet again or press Escape to carry on.';
    setPaused();
  }

  function clear(update = true) {
    if (!selected) return;
    selected.panel.classList.remove('has-selection');
    selected.panel.querySelector('.solar-details').hidden = true;
    for (const node of card.querySelectorAll('.solar-planet.is-selected, .solar-orbit.is-selected')) node.classList.remove('is-selected');
    selected = null;
    hint.textContent = 'Select a planet to pause and see its model.';
    if (update) setPaused();
  }

  function draw() {
    for (const system of orbiting) {
      for (const { node, item } of system.planets) {
        const angle = item.start + t * item.speed;
        const x = CX + Math.cos(angle) * item.rx, y = CY + Math.sin(angle) * item.rx * 0.42;
        node.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
        // Below the sun's line it's in front; above, behind.
        const parent = Math.sin(angle) >= 0 ? system.front : system.back;
        if (node.parentNode !== parent) parent.append(node);
      }
    }
  }

  // Off-screen systems don't need drawing.
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) { const system = orbiting.find(item => item.panel === entry.target); if (system) system.visible = entry.isIntersecting; }
  }) : null;
  for (const system of orbiting) observer?.observe(system.panel);

  let attached = false;
  function frame(now) {
    if (card.isConnected) attached = true;
    else if (attached) { observer?.disconnect(); return; }
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!paused && !selected && card.offsetParent !== null) {
      const slow = orbiting.some(system => system.hover) ? 0.25 : 1;
      t += dt * slow;
      draw();
    }
    requestAnimationFrame(frame);
  }
  draw();
  requestAnimationFrame(now => { last = now; frame(now); });

  pause.addEventListener('click', () => { paused = !paused; setPaused(); });
  card.addEventListener('keydown', event => { if (event.key === 'Escape' && selected) { event.stopPropagation(); clear(); } });
  card.addEventListener('click', event => { if (selected && !event.target.closest('.solar-details')) clear(); });
  setPaused();

  const key = element('figcaption', 'solar-key');
  key.append(element('span', 'solar-key-item is-used', 'Used in the last 30 days (bigger = more tokens)'), element('span', 'solar-key-item', 'Not used lately'), element('span', 'solar-key-item is-custom', 'Dashed orbit: from your settings or history'));
  card.append(grid, key, toolbar);
  return card;
}
