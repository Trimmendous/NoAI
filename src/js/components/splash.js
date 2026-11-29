// The startup screen (styles/splash.css): it covers the window and keeps the
// app inert until main.js calls done(), or the person presses Skip.

const SKIP_AFTER_MS = 1500;
const MIN_SHOWN_MS = 900;

const reducedMotion = () => document.documentElement.dataset.motion === 'reduce'
  || matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createSplash(root = document.getElementById('app-splash'), app = document.getElementById('app')) {
  const bar = root?.querySelector('.splash-progress');
  const status = root?.querySelector('.splash-status');
  const skip = root?.querySelector('.splash-skip');
  const shownAt = performance.now();
  let finished = !root;
  let phase = 0;
  let pressSkip = () => {};
  const skipped = new Promise(resolve => { pressSkip = resolve; });

  const fill = (fraction, ms) => {
    if (!bar) return;
    bar.style.transitionDuration = `${ms}ms`;
    bar.style.width = `${Math.round(fraction * 1000) / 10}%`;
  };
  const offerSkip = setTimeout(() => {
    if (finished || !skip) return;
    skip.hidden = false;
    requestAnimationFrame(() => skip.classList.add('is-visible'));
  }, SKIP_AFTER_MS);

  /** Moves the bar to `fraction`, then (with `until`) keeps creeping toward it while that step runs. */
  function step(fraction, text, { until } = {}) {
    if (finished) return;
    const current = ++phase;
    if (status) status.textContent = text;
    fill(fraction, 400);
    if (until) setTimeout(() => { if (!finished && phase === current) fill(until, 9000); }, 420);
  }

  async function done({ now = false } = {}) {
    if (finished) return;
    finished = true;
    clearTimeout(offerSkip);
    const calm = reducedMotion();
    fill(1, calm ? 0 : 220);
    if (status) status.textContent = 'Ready';
    if (!now && !calm) await new Promise(resolve => setTimeout(resolve, Math.max(240, MIN_SHOWN_MS - (performance.now() - shownAt))));
    app?.removeAttribute('inert');
    root.classList.add('is-leaving');
    await new Promise(resolve => setTimeout(resolve, calm ? 0 : 400));
    root.hidden = true;
  }

  skip?.addEventListener('click', () => { pressSkip(); void done({ now: true }); });
  return { step, done, skipped };
}
