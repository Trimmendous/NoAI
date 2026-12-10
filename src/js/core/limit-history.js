// How much of each usage limit you used, window after window: are you getting
// everything out of your plan?
//
// Every reading of a limit (from the Accounts check) updates the current
// window's peak. When a window's reset time passes, it is closed as a cycle:
// when it ran, the share used and the limit's size if known. Tokens used in it
// come from your local history at render time; tokens left are worked out from
// the limit (when it's counted in tokens) or estimated from the share used.
// Kept on this computer for 90 days.

import { samplesFor } from './pace.js';

const KEY = 'noai.limitHistory';
const KEEP = 90 * 86400;
const MAX_CYCLES = 400;
const MAX_LEVELS = 300;

const keyOf = (providerId, window) => `${providerId}|${window.label}`;

function load(storage) {
  try { return JSON.parse(storage?.getItem(KEY) || '{}') || {}; } catch { return {}; }
}
function save(all, storage) {
  try { storage?.setItem(KEY, JSON.stringify(all)); } catch { /* not kept */ }
}

/** Cycles already seen in this window's pace readings (the last few days), oldest first. */
function seedCycles(samples, windowSeconds, now) {
  const byReset = new Map();
  for (const sample of samples) {
    if (!sample.resetsAt || sample.resetsAt > now) continue;
    byReset.set(sample.resetsAt, Math.max(byReset.get(sample.resetsAt) || 0, sample.used));
  }
  return [...byReset.entries()].sort((a, b) => a[0] - b[0]).map(([end, peak]) => ({ start: windowSeconds ? end - windowSeconds : null, end, peak }));
}

function close(entry, current) {
  entry.cycles.push({ start: current.start, end: current.resetsAt, peak: current.peak, limit: entry.limit ?? null });
  entry.cycles = entry.cycles.slice(-MAX_CYCLES);
}

/** Folds the latest readings into the history. Returns the whole history. */
export function recordCycles(snapshots, now = Date.now() / 1000, storage = globalThis.localStorage) {
  const all = load(storage);
  for (const snapshot of snapshots || []) {
    for (const window of snapshot.windows || []) {
      if (!Number.isFinite(window.usedPercent)) continue;
      const key = keyOf(snapshot.id, window);
      let entry = all[key];
      if (!entry) {
        entry = all[key] = { provider: snapshot.id, providerLabel: snapshot.label, label: window.label, windowSeconds: window.windowSeconds || null, unit: window.unit || '', cycles: [] };
        if (window.windowSeconds) entry.cycles = seedCycles(samplesFor(snapshot.id, window, storage), window.windowSeconds, now);
      }
      entry.providerLabel = snapshot.label;
      if (window.windowSeconds) entry.windowSeconds = window.windowSeconds;
      if (Number.isFinite(window.limit)) entry.limit = window.limit;
      // A token bucket has no windows: keep its level over time instead.
      if (!window.windowSeconds) {
        entry.bucket = true;
        entry.levels = [...(entry.levels || []), { at: Math.floor(now), remaining: window.remaining ?? null, used: window.usedPercent }].filter(level => level.at >= now - KEEP).slice(-MAX_LEVELS);
        continue;
      }
      if (window.expired || !window.resetsAt) continue;
      let current = entry.current;
      // The window it was in has ended: close it.
      if (current && current.resetsAt !== window.resetsAt && current.resetsAt <= now + 60) { close(entry, current); current = null; }
      if (!current) current = { resetsAt: window.resetsAt, start: window.resetsAt - entry.windowSeconds, peak: 0 };
      current.resetsAt = window.resetsAt;
      current.peak = Math.max(current.peak, window.usedPercent);
      current.at = Math.floor(now);
      entry.current = current;
    }
  }
  // Windows that ended with no new reading since are closed too.
  for (const key of Object.keys(all)) {
    const entry = all[key];
    if (entry.current && entry.current.resetsAt <= now) { close(entry, entry.current); entry.current = null; }
    entry.cycles = (entry.cycles || []).filter(cycle => cycle.end >= now - KEEP);
    if (!entry.cycles.length && !entry.current && !entry.levels?.length) delete all[key];
  }
  save(all, storage);
  return all;
}

export function limitHistory(storage = globalThis.localStorage) { return load(storage); }

/** Tokens an agent used between two times, from normalized metric rows. */
export function tokensBetween(rows, provider, start, end) {
  let total = 0;
  for (const row of rows) {
    if (row.harness !== provider || !row.reported || row.at < start || row.at >= end) continue;
    total += (row.inputTokens || 0) + (row.outputTokens || 0);
  }
  return total;
}

/**
 * One limit's windows, oldest first, with tokens used and left:
 * `left` is exact when the limit is counted in tokens, else estimated from the
 * share used (`estimated: true`), and null when too little was used to tell.
 */
export function cyclesWithTokens(entry, rows, now = Date.now() / 1000) {
  const cycles = [...(entry.cycles || [])];
  if (entry.current) cycles.push({ start: entry.current.start, end: entry.current.resetsAt, peak: entry.current.peak, limit: entry.limit ?? null, current: true });
  return cycles.map(cycle => {
    const start = cycle.start ?? (entry.windowSeconds ? cycle.end - entry.windowSeconds : cycle.end);
    const used = tokensBetween(rows, entry.provider, start, Math.min(cycle.end, now));
    const share = Math.min(100, Math.max(0, cycle.peak)) / 100;
    let left = null, estimated = false;
    if (entry.unit === 'tokens' && Number.isFinite(cycle.limit)) left = Math.max(0, cycle.limit * (1 - share));
    else if (share >= 0.05 && used > 0) { left = used / share * (1 - share); estimated = true; }
    return { ...cycle, start, used, left, estimated };
  });
}

/** Average share used over finished windows, and tokens left unused in them. */
export function utilization(cycles) {
  const done = cycles.filter(cycle => !cycle.current);
  if (!done.length) return null;
  const average = done.reduce((sum, cycle) => sum + Math.min(100, cycle.peak), 0) / done.length;
  const known = done.filter(cycle => cycle.left != null);
  return {
    windows: done.length,
    average,
    full: done.filter(cycle => cycle.peak >= 95).length,
    left: known.length ? known.reduce((sum, cycle) => sum + cycle.left, 0) : null,
    estimated: known.some(cycle => cycle.estimated),
  };
}
