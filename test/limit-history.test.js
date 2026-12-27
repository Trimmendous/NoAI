import test from 'node:test';
import assert from 'node:assert/strict';
import { recordSamples } from '../src/js/core/pace.js';
import { recordCycles, cyclesWithTokens, hiddenUsageHistory, limitName, planUsage, setUsageHistoryShown, usageColumns } from '../src/js/core/limit-history.js';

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

test('an early reset closes the window; a reset that only slides keeps it open', () => {
  const storage = memory();
  recordCycles(snapshot(40, 5 * H), 1 * H, storage);
  const slid = recordCycles(snapshot(45, 6 * H), 2 * H, storage)['claude|5-hour'];
  assert.equal(slid.cycles.length, 0);
  assert.deepEqual([slid.current.start, slid.current.peak], [1 * H, 45]);
  const reset = recordCycles(snapshot(3, 8 * H), 3 * H, storage)['claude|5-hour'];
  assert.deepEqual(reset.cycles, [{ start: 1 * H, end: 3 * H, peak: 45, limit: null }]);
  assert.equal(reset.current.peak, 3);
});

const claude = { provider: 'claude', windowSeconds: 5 * H, unit: '', label: '5-hour limit' };
const used = (at, inputTokens) => ({ harness: 'claude', reported: true, at, inputTokens, outputTokens: 0 });

test('plan usage averages finished windows and estimates what was available', () => {
  const entry = { ...claude, cycles: [{ start: 0, end: 5 * H, peak: 20 }, { start: 5 * H, end: 10 * H, peak: 60 }], current: { start: 10 * H, resetsAt: 15 * H, peak: 90 } };
  const usage = planUsage(entry, [used(H, 200), used(6 * H, 600), used(11 * H, 900)], null, 12 * H);
  assert.equal(usage.share, .4);
  assert.deepEqual([usage.count, usage.current, usage.windows.length], [2, false, 3]);
  assert.deepEqual([usage.used, Math.round(usage.available), usage.estimated], [800, 2000, true]);
  // The time frame keeps windows that were still open when it starts.
  assert.equal(planUsage(entry, [], 6 * H, 12 * H).count, 1);
  assert.equal(planUsage(entry, [], 20 * H, 30 * H), null);
});

test('plan usage never invents tokens: other computers and missing history are left out', () => {
  const entry = { ...claude, cycles: [{ start: 0, end: 5 * H, peak: 50 }, { start: 5 * H, end: 10 * H, peak: 100 }] };
  const partial = planUsage(entry, [used(H, 500)], null, 12 * H);
  assert.deepEqual([partial.share, partial.covered, partial.used, partial.available, partial.full], [.75, 1, 500, 1000, 1]);
  assert.equal(planUsage(entry, [], null, 12 * H).available, null);
  const open = planUsage({ ...claude, cycles: [], current: { start: 0, resetsAt: 5 * H, peak: 30 } }, [], null, H);
  assert.deepEqual([open.current, open.share], [true, .3]);
});

test('token limits are exact and buckets only report a share', () => {
  const exact = planUsage({ ...claude, unit: 'tokens', cycles: [{ start: 0, end: 5 * H, peak: 25, limit: 100 }, { start: 5 * H, end: 10 * H, peak: 50, limit: 300 }] }, [], null, 12 * H);
  assert.deepEqual([exact.used, exact.available, exact.share, exact.estimated], [175, 400, 175 / 400, false]);
  const bucket = planUsage({ provider: 'ollama', label: 'Token bucket', bucket: true, unit: 'tokens', levels: [{ at: 10, used: 40, limit: 100 }, { at: 20, used: 60, limit: 100 }] }, [], null, 30);
  assert.deepEqual([bucket.share, bucket.available, bucket.count], [.5, null, 2]);
});

test('columns are single windows, then days, then weeks as they stop fitting', () => {
  const noon = new Date(2026, 0, 5, 12).getTime() / 1000;
  const windows = count => Array.from({ length: count }, (_, i) => ({ start: noon + i * 12 * H, end: noon + i * 12 * H + 5 * H, share: i % 2 ? .5 : .1, tokens: 1, current: i === count - 1 }));
  assert.equal(usageColumns(windows(45))[0].by, '');
  const days = usageColumns(windows(60));
  assert.equal(days[0].by, 'day');
  assert.ok(days.length <= 45);
  assert.equal(days.reduce((sum, column) => sum + column.count, 0), 60);
  assert.equal(days.at(-1).current, true);
  const weeks = usageColumns(windows(170));
  assert.equal(weeks[0].by, 'week');
  assert.equal(weeks[0].peak, .5);
});

test('agents show unless switched off, and limit names stay short but distinct', () => {
  const storage = memory();
  assert.deepEqual(hiddenUsageHistory(storage), []);
  setUsageHistoryShown('codex', false, storage);
  assert.deepEqual(hiddenUsageHistory(storage), ['codex']);
  setUsageHistoryShown('codex', true, storage);
  assert.deepEqual(hiddenUsageHistory(storage), []);
  const a = { label: 'codex · 5-hour limit' }, b = { label: 'spark · 5-hour limit' };
  assert.equal(limitName(a, [a]), '5-hour');
  assert.equal(limitName(a, [a, b]), 'codex · 5-hour');
});

test('an early reset an older version merged is split at the next reading', () => {
  // A real Codex week: reset at 41%, two days early, and the peak carried over.
  const storage = memory(), W = 168 * H, end = 200 * H, next = 330 * H;
  const week = (used, resetsAt) => [{ id: 'codex', label: 'Codex', windows: [{ label: 'Weekly limit', usedPercent: used, resetsAt, windowSeconds: W }] }];
  for (const [used, resetsAt, at] of [[30, end, 100 * H], [41, end, 150 * H], [2, next, 162 * H], [3, next, 163 * H]]) recordSamples(week(used, resetsAt), at, storage);
  storage.setItem('noai.limitHistory', JSON.stringify({ 'codex|Weekly limit': { provider: 'codex', label: 'Weekly limit', windowSeconds: W, unit: '', cycles: [], current: { resetsAt: next, start: next - W, peak: 41 } } }));
  const read = (used, at) => recordCycles(week(used, next), at, storage)['codex|Weekly limit'];
  const entry = read(4, 164 * H);
  assert.deepEqual(entry.cycles, [{ start: end - W, end: 162 * H, peak: 41, limit: null }]);
  assert.equal(entry.current.peak, 4);
  const later = read(5, 165 * H);
  assert.equal(later.cycles.length, 1, 'only once');
  const usage = planUsage(later, [], null, 165 * H);
  assert.deepEqual([usage.now, usage.share, usage.count], [.05, .41, 1]);
});

test('the open window always shows the latest reading, like Accounts', () => {
  const storage = memory();
  recordCycles(snapshot(40, 5 * H), 1 * H, storage);
  const entry = recordCycles(snapshot(12, 5 * H), 2 * H, storage)['claude|5-hour'];
  assert.equal(planUsage(entry, [], null, 2 * H).now, .12);
});
