import test from 'node:test';
import assert from 'node:assert/strict';
import { timeFrame, activityGrid, tokensBy } from '../src/js/components/insights.js';

test('insight time frames end now and reach back the chosen span', () => {
  const now = 1_800_000_000;
  assert.deepEqual(timeFrame('24h', now), [now - 86400, now]);
  assert.deepEqual(timeFrame('30d', now), [now - 30 * 86400, now]);
  assert.equal(timeFrame('forever', now), null);
});

test('custom dates cover whole days and never run past now', () => {
  const now = Date.parse('2026-12-03T12:00:00') / 1000;
  const [from, to] = timeFrame('custom', now, { from: '2026-12-01', to: '2026-12-05' });
  assert.equal(from, Date.parse('2026-12-01T00:00:00') / 1000);
  assert.equal(to, now);
  assert.equal(timeFrame('custom', now, { from: '2026-12-05', to: '2026-12-01' }), null);
  assert.equal(timeFrame('custom', now, { from: '', to: '' }), null);
});

test('All time has no start; presets reach back their span', () => {
  const now = 1_800_000_000;
  assert.deepEqual(timeFrame('all', now), [null, now]);
  assert.deepEqual(timeFrame('90d', now), [now - 90 * 86400, now]);
});

test('the activity grid counts tool calls and replies by local weekday and hour', () => {
  const monday9 = new Date(2026, 10, 30, 9, 15).getTime() / 1000; // a Monday
  const grid = activityGrid([
    { at: monday9, type: 'activity' }, { at: monday9 + 60, reported: true }, { at: monday9, type: 'outcome' },
  ]);
  assert.equal(grid[0][9], 2);
  assert.equal(grid.flat().reduce((a, b) => a + b, 0), 2);
});

test('tokens group by any key, largest first, counting only reported usage', () => {
  const rows = [
    { reported: true, inputTokens: 10, outputTokens: 5, harness: 'a' },
    { reported: true, inputTokens: 100, outputTokens: 0, harness: 'b' },
    { reported: false, inputTokens: 999, outputTokens: 0, harness: 'a' },
  ];
  assert.deepEqual(tokensBy(rows, row => row.harness), [{ name: 'b', tokens: 100 }, { name: 'a', tokens: 15 }]);
});
