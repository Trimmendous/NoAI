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
const TRACK_KEY = 'noai.limitHistory.track';
const HIDE_KEY = 'noai.limitHistory.hidden';

/** Recording is on unless turned off in Settings › Automation. */
export function limitTracking(storage = globalThis.localStorage) {
  try { return storage?.getItem(TRACK_KEY) !== '0'; } catch { return true; }
}
export function setLimitTracking(on, storage = globalThis.localStorage) {
  try { storage?.setItem(TRACK_KEY, on ? '1' : '0'); } catch { /* not kept */ }
}
/** Agents switched off in the Dashboard's Usage history (provider ids). Hiding doesn't stop recording. */
export function hiddenUsageHistory(storage = globalThis.localStorage) {
  try { const list = JSON.parse(storage?.getItem(HIDE_KEY) || '[]'); return Array.isArray(list) ? list.filter(id => typeof id === 'string') : []; } catch { return []; }
}
export function setUsageHistoryShown(id, shown, storage = globalThis.localStorage) {
  const rest = hiddenUsageHistory(storage).filter(item => item !== id);
  try { storage?.setItem(HIDE_KEY, JSON.stringify(shown ? rest : [...rest, id])); } catch { /* not kept */ }
}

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

function close(entry, current, end = current.resetsAt) {
  entry.cycles.push({ start: current.start, end, peak: current.peak, limit: current.limit ?? entry.limit ?? null });
  entry.cycles = entry.cycles.slice(-MAX_CYCLES);
}

/**
 * Older versions missed early resets and carried the old window's peak into the
 * new one. When the pace readings show such a reset inside the open window, split it there.
 */
function splitMissedReset(entry, samples) {
  const current = entry.current;
  if (!current || samples.at(-1)?.resetsAt !== current.resetsAt) return;
  for (let i = samples.length - 1; i > 0; i -= 1) {
    const before = samples[i - 1], after = samples[i];
    if (!(after.resetsAt > before.resetsAt + 60 && after.used < before.used && after.at < before.resetsAt)) continue;
    const peak = Math.max(...samples.slice(i).map(sample => sample.used));
    // A reset noticed at the time already left a lower peak behind.
    if (current.peak <= peak || current.peak < before.used) return;
    close(entry, { ...current, start: before.resetsAt - entry.windowSeconds }, after.at);
    current.peak = peak;
    return;
  }
}

/** Folds the latest readings into the history. Returns the whole history. */
export function recordCycles(snapshots, now = Date.now() / 1000, storage = globalThis.localStorage) {
  if (!limitTracking(storage)) return load(storage);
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
      if (window.unit) entry.unit = window.unit;
      if (window.windowSeconds) entry.windowSeconds = window.windowSeconds;
      // A token bucket has no windows: keep its level over time instead.
      if (!entry.windowSeconds) {
        if (entry.unit !== 'tokens' || !/bucket/i.test(entry.label)) continue;
        entry.bucket = true;
        if (Number.isFinite(window.limit)) entry.limit = window.limit;
        entry.levels = [...(entry.levels || []), { at: Math.floor(now), remaining: window.remaining ?? null, used: window.usedPercent, limit: window.limit ?? null }].filter(level => level.at >= now - KEEP).slice(-MAX_LEVELS);
        continue;
      }
      if (window.expired || !window.resetsAt) continue;
      splitMissedReset(entry, samplesFor(snapshot.id, window, storage));
      let current = entry.current;
      // The window it was in has ended: close it.
      if (current && current.resetsAt !== window.resetsAt && current.resetsAt <= now + 60) { close(entry, current); current = null; }
      // The provider reset it early: usage fell and the reset moved on. Close it as of now.
      else if (current && window.resetsAt > current.resetsAt + 60 && window.usedPercent < current.peak) { close(entry, current, Math.floor(now)); current = null; }
      if (Number.isFinite(window.limit)) entry.limit = window.limit;
      if (!current) current = { resetsAt: window.resetsAt, start: window.resetsAt - entry.windowSeconds, peak: 0 };
      current.resetsAt = window.resetsAt;
      current.start = window.resetsAt - entry.windowSeconds;
      if (Number.isFinite(window.limit)) current.limit = window.limit;
      current.peak = Math.max(current.peak, window.usedPercent);
      current.used = window.usedPercent;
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
  if (entry.current) cycles.push({ start: entry.windowSeconds ? entry.current.resetsAt - entry.windowSeconds : entry.current.start, end: entry.current.resetsAt, peak: entry.current.used ?? entry.current.peak, limit: entry.current.limit ?? entry.limit ?? null, current: true });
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

/** A limit's short name: "5-hour", or its full label when two of the agent's limits would read the same. */
export function limitName(entry, siblings = []) {
  const short = item => item.label.split(' · ').at(-1).replace(/ limit$/i, '');
  const name = short(entry);
  return siblings.filter(item => short(item) === name).length > 1 ? entry.label.replace(/ limit$/i, '') : name;
}

/**
 * How much of a limit was used out of what was available between `from` (null =
 * everything) and `now`, or null when nothing was recorded then.
 *
 * `share` (0–1) comes from what the provider reported: the average over finished
 * windows, or the open window when none has finished (`current: true`). A window
 * Noai never saw is not counted. `now` is the open window's latest reading, the
 * same number Accounts shows, or null.
 *
 * `used` and `available` are tokens. They are exact when the limit is counted in
 * tokens. Otherwise (`estimated`) the size is worked out from the tokens recorded
 * on this computer in the `covered` windows, and null when too little was used to tell.
 */
export function planUsage(entry, rows, from, now) {
  const all = entry.bucket
    ? (entry.levels || []).map(item => ({ start: item.at, end: item.at, peak: item.used, limit: item.limit ?? null, used: 0 }))
    : cyclesWithTokens(entry, rows, now);
  const windows = all.filter(item => (from == null || item.end >= from) && item.start <= now)
    .map(item => ({ start: item.start, end: item.end, share: Math.min(100, Math.max(0, item.peak)) / 100, tokens: item.used, limit: item.limit, current: !!item.current }))
    .sort((a, b) => a.start - b.start);
  if (!windows.length) return null;
  const finished = windows.filter(item => !item.current);
  const basis = finished.length ? finished : windows;
  const sum = (list, value) => list.reduce((total, item) => total + value(item), 0);
  const result = {
    windows, count: basis.length, current: !finished.length,
    share: sum(basis, item => item.share) / basis.length,
    now: windows.find(item => item.current)?.share ?? null,
    full: basis.filter(item => item.share >= .95).length,
    used: null, available: null, estimated: false, covered: 0,
  };
  // A bucket refills all the time, so its readings don't add up to a total.
  if (entry.bucket) return result;
  if (entry.unit === 'tokens' && basis.every(item => Number.isFinite(item.limit) && item.limit > 0)) {
    result.available = sum(basis, item => item.limit);
    result.used = sum(basis, item => item.limit * item.share);
    result.share = result.used / result.available;
    result.covered = basis.length;
    return result;
  }
  // Windows used from another computer have a share but no tokens here: leave them out.
  const covered = basis.filter(item => item.tokens > 0 || item.share === 0);
  const shares = sum(covered, item => item.share), tokens = sum(covered, item => item.tokens);
  if (shares >= .05 && tokens > 0) {
    result.used = tokens;
    result.available = tokens / (shares / covered.length);
    result.estimated = true;
    result.covered = covered.length;
  }
  return result;
}

/**
 * The chart's columns, oldest first: one per window while they fit, else
 * averaged by day (`by: 'day'`), then by seven days (`by: 'week'`).
 */
export function usageColumns(windows, max = 45) {
  if (windows.length <= max) return windows.map(item => ({ ...item, peak: item.share, count: 1, by: '' }));
  const dayOf = at => { const date = new Date(at * 1000); return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000); };
  const first = dayOf(windows[0].start);
  const grouped = days => {
    const groups = new Map();
    for (const item of windows) {
      const key = Math.floor((dayOf(item.start) - first) / days);
      groups.set(key, [...(groups.get(key) || []), item]);
    }
    return [...groups.values()];
  };
  let by = 'day', groups = grouped(1);
  if (groups.length > max) { by = 'week'; groups = grouped(7); }
  return groups.map(list => ({
    start: list[0].start, end: list.at(-1).start, by, count: list.length,
    share: list.reduce((sum, item) => sum + item.share, 0) / list.length,
    peak: Math.max(...list.map(item => item.share)),
    tokens: list.reduce((sum, item) => sum + item.tokens, 0),
    current: list.some(item => item.current),
  }));
}
