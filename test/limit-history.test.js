import test from 'node:test';
import assert from 'node:assert/strict';
import { recordCycles, cyclesWithTokens, utilization, limitTimeline } from '../src/js/core/limit-history.js';

const memory = () => { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }; };
const H = 3600;
const snapshot = (used, resetsAt, extra = {}) => [{ id: 'claude', label: 'Claude Code', windows: [{ label: '5-hour', usedPercent: used, resetsAt, windowSeconds: 5 * H, ...extra }] }];

test('each window is closed as a cycle with its peak when it resets', () => {
  const storage = memory();
  recordCycles(snapshot(20, 5 * H), 1 * H, storage);
  recordCycles(snapshot(70, 5 * H), 4 * H, storage);
  // The next window has begun: the last one closes at 70%.
  const all = recordCycles(snapshot(5, 11 * H), 6 * H, storage);
  const entry = all['claude|5-hour'];
  assert.deepEqual(entry.cycles, [{ start: 0, end: 5 * H, peak: 70, limit: null }]);
  assert.equal(entry.current.peak, 5);
  // A window that ended with no reading since is closed too.
  const later = recordCycles([], 12 * H, storage);
  assert.equal(later['claude|5-hour'].cycles.length, 2);
  assert.equal(later['claude|5-hour'].current, null);
});

test('tokens used come from history; tokens left are exact for token limits, else estimated', () => {
  const rows = [
    { harness: 'claude', reported: true, at: 100, inputTokens: 30000, outputTokens: 10000 },
    { harness: 'claude', reported: true, at: 6 * H, inputTokens: 999, outputTokens: 0 },
    { harness: 'codex', reported: true, at: 100, inputTokens: 5000, outputTokens: 0 },
  ];
  const estimated = cyclesWithTokens({ provider: 'claude', windowSeconds: 5 * H, unit: '', cycles: [{ start: 0, end: 5 * H, peak: 40 }] }, rows, 10 * H);
  assert.equal(estimated[0].used, 40000);
  assert.equal(estimated[0].left, 60000);
  assert.equal(estimated[0].estimated, true);
  const exact = cyclesWithTokens({ provider: 'claude', windowSeconds: 5 * H, unit: 'tokens', cycles: [{ start: 0, end: 5 * H, peak: 25, limit: 200000 }] }, rows, 10 * H);
  assert.equal(exact[0].left, 150000);
  assert.equal(exact[0].estimated, false);
  const stats = utilization([...estimated, { peak: 100, left: 0, estimated: false }, { peak: 10, current: true, left: 5 }]);
  assert.equal(stats.windows, 2);
  assert.equal(stats.average, 70);
  assert.equal(stats.full, 1);
  assert.equal(stats.left, 60000);
});

test('a token bucket keeps its level over time instead of windows', () => {
  const storage = memory();
  const bucket = at => [{ id: 'ollama', label: 'Ollama', windows: [{ label: 'Token bucket', usedPercent: 40, remaining: 60000, limit: 100000, unit: 'tokens', resetsAt: at + 600 }] }];
  recordCycles(bucket(0), 0, storage);
  const all = recordCycles(bucket(60), 60, storage);
  assert.equal(all['ollama|Token bucket'].bucket, true);
  assert.equal(all['ollama|Token bucket'].levels.length, 2);
  assert.equal(all['ollama|Token bucket'].cycles.length, 0);
});

test('capacity and cumulative usage use the original window even when the view starts mid-window', () => {
  const storage = memory();
  recordCycles(snapshot(20, 5 * H, {unit:'tokens', limit:100}), H, storage);
  const entry = recordCycles(snapshot(25, 10 * H, {unit:'tokens', limit:200}), 6 * H, storage)['claude|5-hour'];
  const rows = [
    {harness:'claude', reported:true, at:H, inputTokens:15, outputTokens:5},
    {harness:'claude', reported:true, at:4 * H, inputTokens:30},
    {harness:'claude', reported:true, at:5 * H, inputTokens:40},
    {harness:'codex', reported:true, at:6 * H, inputTokens:800},
  ];
  const [finished, current] = limitTimeline(entry, rows, 3 * H, 6 * H);
  assert.deepEqual(finished.points[0], {at:3 * H, capacity:100, used:20});
  assert.deepEqual(finished.points.at(-1), {at:5 * H, capacity:100, used:50});
  assert.deepEqual(current.points[0], {at:5 * H, capacity:200, used:40});
  assert.equal(current.points.at(-1).at, 6 * H);
});

test('percentage-only capacity is estimated and missing token history stays unavailable', () => {
  const entry = {provider:'claude', windowSeconds:5 * H, cycles:[{start:0,end:5 * H,peak:40}]};
  const rows = [{harness:'claude',reported:true,at:H,inputTokens:35,outputTokens:5}];
  const [estimated] = limitTimeline(entry, rows, 0, 6 * H);
  assert.equal(estimated.capacityEstimated, true);
  assert.equal(estimated.points.at(-1).capacity, 100);
  const [missing] = limitTimeline(entry, [], 0, 6 * H);
  assert.equal(missing.points.at(-1).capacity, null);
  assert.equal(missing.points.at(-1).used, null);
});
