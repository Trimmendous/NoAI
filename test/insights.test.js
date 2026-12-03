import test from 'node:test';
import assert from 'node:assert/strict';
import { timeFrame, dropPlaceholderLinks } from '../src/js/components/insights.js';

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

test('placeholder links in a report become plain text; real links stay', () => {
  assert.equal(dropPlaceholderLinks('See [Fix bug](https://example.invalid) now'), 'See Fix bug now');
  assert.equal(dropPlaceholderLinks('[A](https://www.example.com/x)'), 'A');
  assert.equal(dropPlaceholderLinks('[Session](#session=%2Fa.jsonl)'), '[Session](#session=%2Fa.jsonl)');
  assert.equal(dropPlaceholderLinks('[PR](https://github.com/o/r/pull/1)'), '[PR](https://github.com/o/r/pull/1)');
});
