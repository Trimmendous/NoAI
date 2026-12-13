// "↑ Top" and "↓ Bottom" for a scrolling chat: a small labelled pill at the
// right edge of the messages, shown only when there's somewhere to go.
// Far jumps are instant (a smooth scroll through a long chat crawls); near
// ones are smooth. Going to the bottom keeps following the end until a reply
// that is still streaming stops growing, so it never stops short. When new
// text arrives below while you're reading further up, Bottom says "New".
import { element } from './dom.js';

const EDGE = 80;          // px from an end that counts as "there"
const FAR = 3;            // screens: further than this jumps instantly
const FOLLOW_MS = 1500;   // how long Bottom keeps up with a growing reply

/** Where to land and how to get there: instant when far, smooth when near. */
export function jumpPlan(scrollTop, scrollHeight, clientHeight, to) {
  const target = to === 'top' ? 0 : Math.max(0, scrollHeight - clientHeight);
  const distance = Math.abs(target - scrollTop);
  return { top: target, behavior: distance > clientHeight * FAR ? 'auto' : 'smooth' };
}

/** Which buttons to show: none when the chat fits, else whichever end is away. */
export function jumpState(scrollTop, scrollHeight, clientHeight) {
  const room = scrollHeight - clientHeight;
  return { top: room >= EDGE && scrollTop >= EDGE, bottom: room >= EDGE && room - scrollTop >= EDGE };
}

export function attachScrollJump(scroller, { host = scroller.parentElement, keys = false } = {}) {
  host.classList.add('has-scroll-jump');
  const bar = element('div', 'scroll-jump');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Scroll the chat');
  const button = (label, title) => {
    const node = element('button', 'scroll-jump-button');
    node.type = 'button';
    node.title = title;
    node.append(element('span', 'scroll-jump-arrow', label === 'top' ? '↑' : '↓'), element('span', 'scroll-jump-label', label === 'top' ? 'Top' : 'Bottom'));
    node.hidden = true;
    return node;
  };
  const top = button('top', 'Scroll to the first message (⌘↑)');
  const bottom = button('bottom', 'Scroll to the newest message (⌘↓)');
  bar.append(top, bottom);
  host.append(bar);

  let lastHeight = scroller.scrollHeight;
  let following = 0;

  function update() {
    const state = jumpState(scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight);
    top.hidden = !state.top;
    bottom.hidden = !state.bottom;
    // New text below while reading further up.
    if (scroller.scrollHeight > lastHeight + 4 && state.bottom) bottom.classList.add('has-new');
    if (!state.bottom) bottom.classList.remove('has-new');
    bottom.querySelector('.scroll-jump-label').textContent = bottom.classList.contains('has-new') ? 'New' : 'Bottom';
    lastHeight = scroller.scrollHeight;
    bar.hidden = top.hidden && bottom.hidden;
  }

  function go(to) {
    following++;
    const plan = jumpPlan(scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight, to);
    scroller.scrollTo(plan);
    if (to !== 'bottom') return;
    bottom.classList.remove('has-new');
    // Keep up with a reply that is still growing, then stop.
    const started = Date.now(), until = started + FOLLOW_MS;
    const run = ++following;
    const step = () => {
      if (run !== following) return;
      const end = scroller.scrollHeight - scroller.clientHeight;
      // A smooth scroll gets time to arrive; after that, pin to the end.
      const settled = plan.behavior === 'auto' || Date.now() - started > 450;
      if (settled && Math.abs(end - scroller.scrollTop) > 2) scroller.scrollTop = end;
      if (Date.now() < until) requestAnimationFrame(step);
      else if (Math.abs(end - scroller.scrollTop) > 2) scroller.scrollTop = end;
    };
    requestAnimationFrame(step);
  }
  // Scrolling up in any way (wheel, scrollbar, keys) stops following, so you
  // can scroll away mid-reply. Following itself only ever moves down.
  let lastTop = scroller.scrollTop;
  scroller.addEventListener('scroll', () => {
    if (scroller.scrollTop < lastTop - 4) following++;
    lastTop = scroller.scrollTop;
  }, { passive: true });
  for (const type of ['wheel', 'touchstart', 'pointerdown']) scroller.addEventListener(type, () => { following++; }, { passive: true });
  top.addEventListener('click', () => go('top'));
  bottom.addEventListener('click', () => go('bottom'));
  scroller.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(scroller);
  new MutationObserver(mutations => {
    // Another chat swapped in (the log was emptied): not "new" text.
    if (mutations.some(mutation => mutation.target === scroller && [...mutation.removedNodes].some(node => node.classList?.contains('message')))) {
      bottom.classList.remove('has-new');
      requestAnimationFrame(() => { lastHeight = scroller.scrollHeight; update(); });
      return;
    }
    requestAnimationFrame(update);
  }).observe(scroller, { childList: true, subtree: true, characterData: true });
  if (keys) {
    document.addEventListener('keydown', event => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      // In a text field, ⌘↑/⌘↓ move the caret; leave that alone when it has text.
      const field = event.target.closest?.('textarea, input');
      if (field && field.value) return;
      if (!scroller.isConnected || !scroller.offsetParent) return;
      event.preventDefault();
      go(event.key === 'ArrowUp' ? 'top' : 'bottom');
    });
  }
  update();
  return { update, go };
}
