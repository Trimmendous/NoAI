import test from 'node:test';
import assert from 'node:assert/strict';
import { windowStart, digestWindows, liveWindow, digestFacts } from '../src/js/core/digest-stats.js';
import { DAY_PRESETS, presetOf, toAnchorDays, fromAnchorDays, nextDigestTime } from '../src/js/components/digest.js';

const DAY = 86400;

test('a digest covers since the previous one, between one and eight days', () => {
  const now = 100 * DAY;
  assert.equal(windowStart(now), now - DAY);
  assert.equal(windowStart(now, now - 3600), now - DAY);
  assert.equal(windowStart(now, now - 3 * DAY), now - 3 * DAY);
  assert.equal(windowStart(now, now - 40 * DAY), now - 8 * DAY);
});

test('each run gets its window from the previous finished run', () => {
  const runs = [{ runId: 'mon', startedAt: 10 * DAY, status: 'completed' }, { runId: 'fri', startedAt: 7 * DAY, status: 'completed' }, { runId: 'sat', startedAt: 8 * DAY, status: 'failed' }];
  const windows = digestWindows(runs);
  assert.deepEqual(windows.map(item => item.run.runId), ['mon', 'sat', 'fri']);
  assert.equal(windows[0].since, 7 * DAY, 'a failed digest does not shorten the next one');
  assert.equal(liveWindow(runs, 10.5 * DAY).since, 10 * DAY, 'Now starts at the last digest');
});

test('facts are counted from history and job runs only', () => {
  const at = 50 * DAY;
  const rows = [
    { at: at - 100, harness: 'claude', model: 'opus', sessionId: 's1', runId: 'r1', reported: true, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0 },
    { at: at - 50, harness: 'claude', model: 'opus', sessionId: 's2', runId: 'r2', reported: true, inputTokens: 500, outputTokens: 100, cacheReadTokens: 0 },
    { at: at - 3 * DAY, harness: 'claude', model: 'opus', sessionId: 's0', runId: 'r0', reported: true, inputTokens: 9, outputTokens: 1, cacheReadTokens: 0 },
  ];
  const jobs = [{ title: 'Deps', status: 'failed', startedAt: at - 10 }, { title: 'Docs', status: 'completed', startedAt: at - 20 }, { title: 'Old', status: 'failed', startedAt: at - 5 * DAY }];
  const facts = digestFacts(rows, jobs, at - DAY, at);
  assert.equal(facts.sessions, 2);
  assert.equal(facts.tokens, 1800);
  assert.equal(facts.jobRuns, 2);
  assert.equal(facts.jobFailed, 1);
  assert.deepEqual(facts.failedTitles, ['Deps']);
  assert.equal(facts.topModel, 'opus');
});

test('weekday choices survive the trip through the scheduler’s day bits', () => {
  assert.equal(presetOf(DAY_PRESETS.weekdays), 'weekdays');
  assert.equal(presetOf(0b0000110), 'custom');
  const monday8 = new Date(2026, 11, 14, 8, 0).getTime() / 1000; // a Monday
  const relative = toAnchorDays(DAY_PRESETS.weekdays, monday8);
  assert.equal(relative, 0b0011111, 'Monday to Friday, counted from Monday');
  assert.equal(fromAnchorDays(relative, monday8), DAY_PRESETS.weekdays);
  assert.equal(fromAnchorDays(null, monday8), 0x7f);
  const friday9 = new Date(2026, 11, 18, 9, 0);
  const next = new Date(nextDigestTime('08:00', DAY_PRESETS.weekdays, friday9) * 1000);
  assert.equal(next.getDay(), 1, 'Friday after 8:00 goes to Monday');
  assert.equal(next.getHours(), 8);
});
