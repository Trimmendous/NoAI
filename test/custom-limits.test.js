import test from 'node:test';
import assert from 'node:assert/strict';
import { periodEnd, periodName, limitSummary, readLimit } from '../src/js/components/custom-limits.js';

test('windows end where the daemon says, before and after the anchor', () => {
  const limit = { everySeconds: 18000, anchor: 1_000_000 };
  assert.equal(periodEnd(limit, 1_000_000), 1_018_000);
  assert.equal(periodEnd(limit, 1_020_000.7), 1_036_000);
  // A next reset in the future: the running window ends at it.
  assert.equal(periodEnd(limit, 999_000), 1_000_000);
  assert.equal(periodEnd(limit, 1_000_000 - 18001), 1_000_000 - 18000);
});

test('limits read in plain words', () => {
  assert.equal(periodName(604800), 'weekly');
  assert.equal(periodName(43200), '12-hour');
  assert.equal(limitSummary({ tokens: 200000, everySeconds: 18000, weights: { input: 1, cached: 0.1, output: 4 } }), '200K tokens per 5-hour window · all models · cached input ×0.1 · output ×4');
  assert.equal(limitSummary({ requests: 1, model: 'llama3', everySeconds: 604800 }), '1 request per week window · llama3 only');
});

test('the form needs a cap, whole numbers, a sane window and weights', () => {
  const base = { tokens: '', requests: '', every: '18000', hours: '12', next: '2026-12-21T15:00', weights: {} };
  assert.match(readLimit(base, 'a').error, /token limit, a request limit or both/);
  assert.match(readLimit({ ...base, tokens: '1.5' }, 'a').error, /whole number/);
  assert.match(readLimit({ ...base, tokens: '10', every: 'custom', hours: '0' }, 'a').error, /custom window/);
  assert.match(readLimit({ ...base, tokens: '10', weights: { output: '-2' } }, 'a').error, /weights/);
  assert.match(readLimit({ ...base, tokens: '10', next: '' }, 'a').error, /next resets/);
  const { limit } = readLimit({ ...base, model: ' llama ', tokens: '5000', requests: '20', every: 'custom', hours: '36', weights: { cached: '0.25' } }, 'a');
  assert.deepEqual({ ...limit, anchor: undefined }, { id: 'a', model: 'llama', tokens: 5000, requests: 20, everySeconds: 129600, anchor: undefined, weights: { input: 1, cached: 0.25, output: 1 } });
  assert.equal(limit.anchor, Math.floor(new Date('2026-12-21T15:00').getTime() / 1000));
});
