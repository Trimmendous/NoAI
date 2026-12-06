// When a usage limit runs out at your pace, and which limit you'll hit first.
//
// - Pace: your rate over the last few hours of this window (from readings
//   kept on this computer), falling back to the window's average so far.
// - Caps: a longer limit (weekly) can't be used up faster than its shorter
//   limits (5-hour) let through. From paired readings we learn how many
//   points of the long limit one point of the short one costs, then simulate
//   forward: usage stops while a short limit is full and resumes at its reset.
// - First limit: the soonest of a provider's limits to run out before its
//   own reset.
// Nothing is guessed: without a window length, a reset time or enough use,
// there's no projection.

const KEY = 'noai.paceSamples';
const KEEP = 4 * 86400;        // readings kept per limit
const RECENT = 3 * 3600;       // "recent" pace looks back this far
const MIN_SPAN = 15 * 60;      // ... over at least this long
const MAX_SAMPLES = 400;

const windowKey = (providerId, window) => `${providerId}|${window.label}`;

// Parsed readings, per storage, until they change (the pace is drawn every second).
const cache = new WeakMap();
function load(storage) {
  if (storage && cache.has(storage)) return cache.get(storage);
  let all = {};
  try { all = JSON.parse(storage?.getItem(KEY) || '{}') || {}; } catch { /* start over */ }
  if (storage) cache.set(storage, all);
  return all;
}

/** Keeps a short history of each limit's reading (on change, or every 10 minutes). */
export function recordSamples(snapshots, now = Date.now() / 1000, storage = globalThis.localStorage) {
  const all = { ...load(storage) };
  for (const snapshot of snapshots || []) {
    for (const window of snapshot.windows || []) {
      if (!Number.isFinite(window.usedPercent) || !window.resetsAt || window.expired) continue;
      const key = windowKey(snapshot.id, window);
      const list = (all[key] || []).filter(sample => sample.at >= now - KEEP);
      const last = list.at(-1);
      if (!last || last.used !== window.usedPercent || last.resetsAt !== window.resetsAt || now - last.at >= 600) {
        list.push({ at: Math.floor(now), used: window.usedPercent, resetsAt: window.resetsAt });
      }
      all[key] = list.slice(-MAX_SAMPLES);
    }
  }
  for (const key of Object.keys(all)) if (!all[key].length || all[key].at(-1).at < now - KEEP) delete all[key];
  try { storage?.setItem(KEY, JSON.stringify(all)); } catch { /* not kept */ }
  if (storage) cache.set(storage, all);
  return all;
}

export function samplesFor(providerId, window, storage = globalThis.localStorage) {
  return load(storage)[windowKey(providerId, window)] || [];
}

/** Percent per second over the last few hours of this window's cycle; null without enough readings. */
export function recentRate(samples, window, now) {
  const cycle = samples.filter(sample => sample.resetsAt === window.resetsAt);
  const latest = { at: now, used: window.usedPercent };
  const earlier = cycle.filter(sample => sample.at >= now - RECENT && now - sample.at >= MIN_SPAN);
  if (!earlier.length) return null;
  const from = earlier[0];
  return Math.max(0, (latest.used - from.used) / (latest.at - from.at));
}

/**
 * Points of the long limit used per point of the short one, from readings of
 * both taken at about the same time within one cycle of each. Null until at
 * least 5 points of the short limit have been seen move.
 */
export function costRatio(longSamples, shortSamples) {
  let long = 0, short = 0;
  const near = (list, at) => list.reduce((best, sample) => Math.abs(sample.at - at) < Math.abs((best?.at ?? Infinity) - at) ? sample : best, null);
  for (let i = 1; i < longSamples.length; i++) {
    const a = longSamples[i - 1], b = longSamples[i];
    if (a.resetsAt !== b.resetsAt) continue;
    const sa = near(shortSamples, a.at), sb = near(shortSamples, b.at);
    if (!sa || !sb || Math.abs(sa.at - a.at) > 180 || Math.abs(sb.at - b.at) > 180 || sa.resetsAt !== sb.resetsAt) continue;
    const dl = b.used - a.used, ds = sb.used - sa.used;
    if (dl < 0 || ds <= 0) continue;
    long += dl; short += ds;
  }
  return short >= 5 ? long / short : null;
}

/**
 * Seconds until a limit runs out at `rate` (%/s), or null if not before
 * `left` (its reset). `shorter` are [{ used, left, windowSeconds, ratio }]:
 * while one is full, nothing is used until it resets.
 */
export function project({ used, left }, rate, shorter = []) {
  if (!(rate > 0) || !(left > 0)) return null;
  const caps = shorter.filter(item => item.ratio > 0 && item.windowSeconds > 0 && item.left > 0)
    .map(item => ({ used: Math.min(100, item.used), left: item.left, length: item.windowSeconds, ratio: item.ratio }));
  let t = 0, w = used;
  for (let step = 0; step < 5000; step++) {
    const blocked = caps.filter(cap => cap.used >= 100 - 1e-9);
    if (blocked.length) {
      // Wait for the blocking limits to reset.
      const wait = Math.max(...blocked.map(cap => cap.left));
      t += wait;
      // Nothing is used while waiting; each limit that resets starts empty.
      for (const cap of caps) {
        cap.left -= wait;
        while (cap.left <= 1e-6) { cap.used = 0; cap.left += cap.length; }
      }
      if (t >= left) return null;
      continue;
    }
    const toLong = (100 - w) / rate;
    const toCap = Math.min(Infinity, ...caps.map(cap => (100 - cap.used) / (rate / cap.ratio)));
    const toReset = Math.min(Infinity, ...caps.map(cap => cap.left));
    const dt = Math.min(toLong, toCap, toReset);
    t += dt; w += rate * dt;
    if (t >= left) return null;
    if (w >= 100 - 1e-9) return t;
    for (const cap of caps) {
      cap.used += (rate / cap.ratio) * dt;
      cap.left -= dt;
      if (cap.left <= 1e-6) { cap.used = 0; cap.left = cap.length; }
    }
  }
  return null;
}

/**
 * The pace of each of a provider's limits: { used, left, elapsed, runsOutIn,
 * basis: 'recent'|'average'|null, cappedBy: label|null }, in window order.
 */
export function planPaces(snapshot, now = Date.now() / 1000, storage = globalThis.localStorage) {
  const windows = snapshot.windows || [];
  const live = window => Number.isFinite(window.usedPercent) && window.resetsAt && window.resetsAt > now && !window.expired;
  return windows.map(window => {
    const used = Math.max(0, Math.min(100, window.usedPercent ?? 0));
    const left = window.resetsAt ? Math.max(0, window.resetsAt - now) : null;
    if (!live(window) || !window.windowSeconds) return { used, left, elapsed: null, runsOutIn: null, basis: null, cappedBy: null };
    const elapsed = Math.min(1, Math.max(0, 1 - left / window.windowSeconds));
    const spent = elapsed * window.windowSeconds;
    const samples = samplesFor(snapshot.id, window, storage);
    let rate = recentRate(samples, window, now), basis = 'recent';
    if (rate === null) {
      if (used <= 0 || spent < 300) return { used, left, elapsed, runsOutIn: null, basis: null, cappedBy: null };
      rate = used / spent; basis = 'average';
    }
    const shorter = windows.filter(other => other !== window && live(other) && other.windowSeconds && other.windowSeconds < window.windowSeconds)
      .map(other => ({ label: other.label, used: other.usedPercent, left: other.resetsAt - now, windowSeconds: other.windowSeconds, ratio: costRatio(samples, samplesFor(snapshot.id, other, storage)) }));
    const free = project({ used, left }, rate);
    const capped = project({ used, left }, rate, shorter);
    // A shorter limit "caps" this one when it delays running out (or prevents it before the reset).
    const known = shorter.filter(item => item.ratio).sort((a, b) => a.windowSeconds - b.windowSeconds);
    const cappedBy = known.length && free !== null && (capped === null || capped > free + 60) ? known[0].label : null;
    return { used, left, elapsed, runsOutIn: shorter.some(item => item.ratio) ? capped : free, basis, cappedBy };
  });
}

/** The limit you'll hit first at this pace: { label, runsOutIn, resetsAt } or null. */
export function firstLimit(snapshot, paces) {
  let best = null;
  (snapshot.windows || []).forEach((window, index) => {
    const pace = paces[index];
    if (pace?.runsOutIn == null) return;
    if (!best || pace.runsOutIn < best.runsOutIn) best = { label: window.label, runsOutIn: pace.runsOutIn, resetsAt: window.resetsAt };
  });
  return best;
}
