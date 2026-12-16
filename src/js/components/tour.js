// The first-run tour (styles/tour.css): a page at a time through the real app,
// filled with sample data, with a big arrow at what to look at and the guide
// text in the middle. Skip ends it at any step, the dots jump between steps,
// and Settings › Appearance › Replay tour starts it again.
import { element } from './dom.js';

export const TOUR_STEPS = [
  { id: 'welcome', title: 'Welcome to Noai', body: 'A one-minute tour of every page. It uses sample data, so nothing of yours is shown or changed. Use Next (or →), jump with the dots, or skip whenever you like.' },
  { id: 'sidebar', view: 'home', target: '.primary-nav', fallback: '.mobile-menu', title: 'Everything is in the sidebar', body: 'Overview, Work and Setup. Click a page to open it; ⌘\\ hides the sidebar, and on a small window ☰ opens it.' },
  { id: 'dashboard', view: 'home', target: '#metrics-totals', title: 'Your Dashboard', body: 'Tokens, cost, sessions and jobs across every agent, at a glance. Pick the time frame and agent at the top.' },
  { id: 'dashboard-scroll', view: 'home', target: '.metrics-figure', scroll: true, title: 'Scroll for more', body: 'Below are the usage charts, calls and errors, tool activity and daily totals.' },
  { id: 'chat', view: 'chat', target: '#composer-form', title: 'Chat with any agent', body: 'Type what you want done and press Enter. The agent works in your project and you see every step.' },
  { id: 'chat-pickers', view: 'chat', target: '.composer-selects', title: 'Choose where and who', body: 'Pick the project folder, the agent and its model here. Without a folder, Noai makes a fresh one.' },
  { id: 'jobs', view: 'jobs', target: '#scheduled-new-job', title: 'Jobs run on a schedule', body: 'New job sets up work that runs later or every day, even while Noai is closed.' },
  { id: 'jobs-list', view: 'jobs', target: '#scheduled-list', scroll: true, title: 'Every job and its result', body: 'Filter by status, search, and open a job to read each run. Scroll down for the rest.' },
  { id: 'sessions', view: 'sessions', target: '#sessions-body', scroll: true, title: 'Sessions', body: 'Every conversation with your agents, in Noai or in their own apps. Search, filter and scroll through them.' },
  { id: 'digest', view: 'digest', target: '#view-digest .page-heading', title: 'A daily digest', body: 'Each morning an agent can sum up what happened yesterday: what changed, what ran and what needs you.' },
  { id: 'accounts', view: 'accounts', target: '#account-list .account-panel', fallback: '#account-list', title: 'Accounts and limits', body: 'Each agent gets a card like this one: your plan, how much of each limit is left and when it resets. Every agent you install shows up here.' },
  { id: 'replay', view: 'settings', section: 'appearance', target: '#tour-replay', title: 'Replay any time', body: 'This tour won’t open by itself again. Find it here in Settings › Appearance whenever you want a refresher.' },
  { id: 'done', title: 'You’re all set', body: 'Your own data is back. Start with a chat, or set up your first job.' },
];

const SVG = 'http://www.w3.org/2000/svg';
function icon(viewBox, paths, className = '') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) { const path = document.createElementNS(SVG, 'path'); path.setAttribute('d', d); if (className) path.setAttribute('class', className); svg.append(path); }
  return svg;
}
// A fat arrow pointing up; CSS turns it toward the target.
const arrowIcon = () => icon('0 0 120 120', ['M60 6 L112 58 H80 V114 H40 V58 H8 Z'], 'tour-arrow-shape');
const chevrons = () => icon('0 0 48 48', ['M10 12l14 12 14-12', 'M10 26l14 12 14-12']);
// On screen, not just laid out: the sidebar slides off to the left on small windows.
const visible = node => {
  if (!node) return false;
  const r = node.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && getComputedStyle(node).visibility !== 'hidden';
};
const reducedMotion = () => document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * `go(step)` shows the step's page; `onStart`/`onEnd` swap the sample data in and out;
 * `save(outcome, step)` records "finished" or "skipped" so it doesn't open again.
 */
export function initTour({ go = () => {}, onStart = () => {}, onEnd = () => {}, save = async () => {}, steps = TOUR_STEPS } = {}) {
  let root = null, index = 0, active = false, frame = 0, lastFocus = null;
  let card, title, body, counter, dots, back, next, skip, arrow, spot, scrollHint;

  function build() {
    root = element('div', 'tour');
    root.id = 'tour';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'tour-title');
    root.setAttribute('aria-describedby', 'tour-body');
    spot = element('div', 'tour-spot');
    arrow = element('div', 'tour-arrow');
    arrow.append(arrowIcon());
    scrollHint = element('div', 'tour-scroll');
    scrollHint.append(chevrons(), element('span', '', 'Scroll'));
    card = element('section', 'tour-card');
    const top = element('div', 'tour-card-top');
    counter = element('span', 'tour-counter');
    skip = element('button', 'tour-skip', 'Skip tour');
    skip.type = 'button';
    top.append(counter, skip);
    title = element('h2', 'tour-title');
    title.id = 'tour-title';
    body = element('p', 'tour-body');
    body.id = 'tour-body';
    dots = element('nav', 'tour-dots');
    dots.setAttribute('aria-label', 'Tour steps');
    steps.forEach((step, i) => {
      const dot = element('button', 'tour-dot');
      dot.type = 'button';
      dot.dataset.step = String(i);
      dot.setAttribute('aria-label', `Step ${i + 1}: ${step.title}`);
      dot.addEventListener('click', () => show(i));
      dots.append(dot);
    });
    const actions = element('div', 'tour-actions');
    back = element('button', 'secondary-button tour-back', 'Back');
    back.type = 'button';
    next = element('button', 'primary-button tour-next', 'Next');
    next.type = 'button';
    actions.append(back, next);
    card.append(top, title, body, dots, actions);
    root.append(spot, arrow, scrollHint, card);
    skip.addEventListener('click', () => finish('skipped'));
    back.addEventListener('click', () => show(index - 1));
    next.addEventListener('click', () => index >= steps.length - 1 ? finish('finished') : show(index + 1));
    root.addEventListener('keydown', onKey);
    document.body.append(root);
  }

  function onKey(event) {
    if (event.key === 'Escape') { event.preventDefault(); finish('skipped'); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); next.click(); }
    else if (event.key === 'ArrowLeft' && index > 0) { event.preventDefault(); show(index - 1); }
    else if (event.key === 'Tab') {
      // Keep focus inside the tour while it covers the app.
      const items = [...root.querySelectorAll('button:not([disabled])')];
      const at = items.indexOf(document.activeElement);
      if (event.shiftKey && at <= 0) { event.preventDefault(); items.at(-1).focus(); }
      else if (!event.shiftKey && at === items.length - 1) { event.preventDefault(); items[0].focus(); }
    }
  }

  const target = () => {
    const step = steps[index];
    const node = step?.target ? document.querySelector(step.target) : null;
    if (visible(node) || !step?.fallback) return node;
    return document.querySelector(step.fallback);
  };

  /** Puts the spotlight on the target, the arrow beside it pointing at it, and the card where it doesn't cover it. */
  function place() {
    if (!active) return;
    const node = target();
    const step = steps[index];
    const width = innerWidth, height = innerHeight;
    const has = visible(node);
    root.classList.toggle('has-target', has);
    scrollHint.hidden = !step.scroll;
    card.classList.remove('is-top', 'is-bottom');
    if (!has) { arrow.hidden = true; spot.hidden = true; return; }
    const r = node.getBoundingClientRect();
    // Clip to the window so a tall list still gets a sensible spotlight.
    const box = { left: Math.max(4, r.left), top: Math.max(4, r.top), right: Math.min(width - 4, r.right), bottom: Math.min(height - 4, r.bottom) };
    // A long list gets the spotlight on its top part, leaving room for the card.
    box.bottom = Math.min(box.bottom, box.top + Math.max(140, height * 0.42));
    box.width = Math.max(0, box.right - box.left); box.height = Math.max(0, box.bottom - box.top);
    spot.hidden = false;
    Object.assign(spot.style, { left: `${box.left - 6}px`, top: `${box.top - 6}px`, width: `${box.width + 12}px`, height: `${box.height + 12}px` });
    // The card stays centred, moving to the top or bottom only when it would cover the target.
    const cardBox = card.getBoundingClientRect();
    const cardLeft = (width - cardBox.width) / 2, cardRight = cardLeft + cardBox.width;
    const overlap = (a, b) => {
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      return w > 0 && h > 0 ? w * h : 0;
    };
    const cardAt = top => ({ left: cardLeft, right: cardRight, top, bottom: top + cardBox.height });
    const places = [['', (height - cardBox.height) / 2], ['is-top', 24], ['is-bottom', height - 24 - cardBox.height]];
    const [cardClass, cardTop] = places.reduce((a, b) => (overlap(cardAt(b[1]), box) < overlap(cardAt(a[1]), box) ? b : a));
    if (cardClass) card.classList.add(cardClass);
    const cardRect = cardAt(cardTop);
    // The arrow points at the target from the side facing the middle of the window,
    // or the next side with room that the card doesn't cover.
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    const size = Math.round(Math.min(110, Math.max(64, Math.min(width, height) * 0.11)));
    const gap = 14;
    const at = side => {
      let x, y;
      if (side === 'right') { x = box.right + gap; y = cy - size / 2; }
      else if (side === 'left') { x = box.left - gap - size; y = cy - size / 2; }
      else if (side === 'above') { x = cx - size / 2; y = box.top - gap - size; }
      else { x = cx - size / 2; y = box.bottom + gap; }
      const fits = x >= 4 && y >= 4 && x + size <= width - 4 && y + size <= height - 4;
      x = Math.min(width - size - 4, Math.max(4, x)); y = Math.min(height - size - 4, Math.max(4, y));
      return { side, x, y, fits, covered: overlap(cardRect, { left: x, right: x + size, top: y, bottom: y + size }) };
    };
    const dx = width / 2 - cx, dy = height / 2 - cy;
    const horizontal = Math.abs(dx) / width > Math.abs(dy) / height;
    const facing = horizontal ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'below' : 'above');
    const order = [facing, ...['above', 'below', 'left', 'right'].filter(side => side !== facing)].map(at);
    const choice = order.find(o => o.fits && !o.covered) || order.find(o => o.fits) || order[0];
    const ROTATE = { below: 0, above: 180, right: -90, left: 90 };
    arrow.hidden = false;
    arrow.dataset.side = choice.side;
    Object.assign(arrow.style, { left: `${choice.x}px`, top: `${choice.y}px`, width: `${size}px`, height: `${size}px` });
    arrow.style.setProperty('--tour-rotate', `${ROTATE[choice.side]}deg`);
  }

  function loop() {
    cancelAnimationFrame(frame);
    // Pages draw their content a moment after they open; keep up with them while the tour is open.
    const tick = () => { place(); if (active) frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
  }

  async function show(i) {
    if (!active) return;
    index = Math.max(0, Math.min(steps.length - 1, i));
    const step = steps[index];
    counter.textContent = `${index + 1} of ${steps.length}`;
    title.textContent = step.title;
    body.textContent = step.body;
    back.disabled = index === 0;
    next.textContent = index === steps.length - 1 ? 'Finish' : index === 0 ? 'Start tour' : 'Next';
    skip.hidden = index === steps.length - 1;
    root.dataset.step = step.id;
    for (const dot of dots.children) {
      const on = Number(dot.dataset.step) === index;
      dot.classList.toggle('is-active', on);
      if (on) dot.setAttribute('aria-current', 'step'); else dot.removeAttribute('aria-current');
    }
    card.classList.remove('is-entering');
    void card.offsetWidth;
    card.classList.add('is-entering');
    if (step.view) await go(step);
    if (!active || steps[index] !== step) return;
    const node = target();
    if (node && visible(node)) node.scrollIntoView({ block: step.scroll ? 'start' : 'center', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    place();
  }

  async function finish(outcome) {
    if (!active) return;
    const at = index;
    active = false;
    cancelAnimationFrame(frame);
    removeEventListener('resize', place);
    root.classList.add('is-leaving');
    const node = root;
    setTimeout(() => node.remove(), reducedMotion() ? 0 : 180);
    root = null;
    try { await save(outcome, at); } catch { /* it opens again next time */ }
    await onEnd(outcome);
    lastFocus?.focus?.();
  }

  async function start() {
    if (active) return;
    active = true;
    lastFocus = document.activeElement;
    build();
    addEventListener('resize', place);
    await onStart();
    await show(0);
    next.focus();
    loop();
  }

  return { start, skip: () => finish('skipped'), isActive: () => active, step: () => (active ? steps[index].id : null), show: i => show(i) };
}
