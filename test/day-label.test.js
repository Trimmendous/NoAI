import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, dayLabel } from '../src/js/core/day-label.js';

test('days read naturally, from today back to other years', () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  assert.equal(dayLabel(new Date(2026, 11, 12, 1, 0), now), 'Today');
  assert.equal(dayLabel(new Date(2026, 11, 11, 23, 59), now), 'Yesterday');
  assert.equal(dayLabel(new Date(2026, 11, 8, 10, 0), now), new Date(2026, 11, 8).toLocaleDateString([], { weekday: 'long' }));
  assert.match(dayLabel(new Date(2026, 10, 2, 10, 0), now), /Nov/);
  assert.match(dayLabel(new Date(2025, 10, 22, 10, 0), now), /2025/);
  assert.equal(dayLabel('not a date', now), '');
  assert.notEqual(dayKey(new Date(2026, 11, 12, 23, 59)), dayKey(new Date(2026, 11, 13, 0, 1)));
});
