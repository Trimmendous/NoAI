import test from 'node:test';
import assert from 'node:assert/strict';
import { project, recentRate, costRatio, planPaces, firstLimit, recordSamples } from '../src/js/core/pace.js';

const HOUR = 3600, DAY = 86400;
const memory = () => { const data = {}; return { getItem: key => data[key] ?? null, setItem: (key, value) => { data[key] = value; } }; };

test('without caps a limit runs out at remaining ÷ rate, if before its reset', () => {
  assert.equal(project({ used: 40, left: 10 * HOUR }, 10 / HOUR), 6 * HOUR);
  assert.equal(project({ used: 40, left: 5 * HOUR }, 10 / HOUR), null);
  assert.equal(project({ used: 40, left: 5 * HOUR }, 0), null);
});

test('a full short limit pauses usage until it resets', () => {
  // Weekly: 50% used, 3 days left, 2%/h. 5-hour: 1 weekly point costs 5 points of it,
  // so 2%/h weekly is 10%/h of the 5-hour limit: it fills in 10h > 5h, never binding here.
  const weekly = { used: 50, left: 3 * DAY };
  assert.equal(project(weekly, 2 / HOUR, [{ used: 0, left: 5 * HOUR, windowSeconds: 5 * HOUR, ratio: 0.2 }]), 25 * HOUR);
  // Now 1 weekly point costs 20 points of the 5-hour limit: it fills in 2.5h, so each
  // 5h cycle lets 2.5h (5 weekly points) through. 50 points: 9 cycles + 2.5h = 47.5h.
  const capped = project(weekly, 2 / HOUR, [{ used: 0, left: 5 * HOUR, windowSeconds: 5 * HOUR, ratio: 0.05 }]);
  assert.ok(Math.abs(capped - 47.5 * HOUR) < 1, `got ${capped / HOUR}h`);
  // Capped that tightly, it can't run out before a nearer weekly reset.
  assert.equal(project({ used: 50, left: 20 * HOUR }, 2 / HOUR, [{ used: 0, left: 5 * HOUR, windowSeconds: 5 * HOUR, ratio: 0.05 }]), null);
});

test('recent pace uses readings from the last hours of this cycle', () => {
  const now = 1_800_000_000, window = { usedPercent: 30, resetsAt: now + DAY };
  assert.equal(recentRate([{ at: now - 2 * HOUR, used: 20, resetsAt: now + DAY }], window, now), 10 / (2 * HOUR));
  assert.equal(recentRate([{ at: now - 2 * HOUR, used: 20, resetsAt: now - 60 }], window, now), null, 'another cycle');
  assert.equal(recentRate([{ at: now - 5 * 60, used: 29, resetsAt: now + DAY }], window, now), null, 'too short a span');
});

test('the cost ratio pairs readings taken together', () => {
  const t = 1_800_000_000;
  const weekly = [{ at: t, used: 10, resetsAt: 1 }, { at: t + HOUR, used: 12, resetsAt: 1 }, { at: t + 2 * HOUR, used: 14, resetsAt: 1 }];
  const short = [{ at: t + 30, used: 0, resetsAt: 2 }, { at: t + HOUR + 30, used: 20, resetsAt: 2 }, { at: t + 2 * HOUR, used: 40, resetsAt: 2 }];
  assert.equal(costRatio(weekly, short), 0.1);
  assert.equal(costRatio(weekly, short.slice(0, 1)), null);
});

test('plan paces fall back to the average and name the first limit', () => {
  const now = 1_800_000_000, storage = memory();
  const snapshot = { id: 'claude', windows: [
    { label: '5-hour limit', usedPercent: 70, resetsAt: now + 2 * HOUR, windowSeconds: 5 * HOUR },
    { label: 'Weekly limit', usedPercent: 50, resetsAt: now + 4 * DAY, windowSeconds: 7 * DAY },
  ] };
  recordSamples([snapshot], now, storage);
  const paces = planPaces(snapshot, now, storage);
  assert.equal(paces[0].basis, 'average');
  // 70% in 3h is 23.3%/h: the last 30% goes in about 1.3h, before the reset in 2h.
  assert.ok(Math.abs(paces[0].runsOutIn - 30 / (70 / (3 * HOUR))) < 1);
  assert.ok(paces[1].runsOutIn > paces[0].runsOutIn);
  const first = firstLimit(snapshot, paces);
  assert.equal(first?.label, '5-hour limit');
});
