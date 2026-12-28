import test from 'node:test';
import assert from 'node:assert/strict';
import { jobWeek, nextRun, runsBetween, dayStart } from '../src/js/core/job-week.js';

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime() / 1000;
const now = at(26, 14, 20), HOUR = 3600, DAY = 86400;
const job = (nextRunAt, intervalSeconds = null, extra = {}) => ({ status: 'scheduled', nextRunAt, intervalSeconds, ...extra });
const spans = week => week.map(cell => [cell.span, cell.label]);

test('runs that are the same every day become one band', () => {
  const { today, week, later } = jobWeek(job(at(27, 7), DAY), null, now);
  assert.equal(today.count, 0);
  assert.equal(later, null);
  assert.equal(week.length, 1);
  assert.equal(week[0].span, 6);
  assert.match(week[0].label, /7.* each day/);
});

test('several runs a day are counted, and uneven days still read as one habit', () => {
  const six = jobWeek(job(at(26, 18), 6 * HOUR), null, now);
  assert.deepEqual(six.today, { count: 1, at: at(26, 18) });
  assert.deepEqual(spans(six.week), [[6, '4 runs a day']]);
  assert.deepEqual(spans(jobWeek(job(at(26, 18), 5 * HOUR), null, now).week), [[6, 'About 5 runs a day']]);
  // The first day only counts what's left of it.
  const late = jobWeek(job(at(27, 15), 6 * HOUR), null, now).week;
  assert.deepEqual(spans(late), [[1, '2 runs'], [5, '4 runs a day']]);
});

test('every other day and single jobs stay separate pads', () => {
  const other = jobWeek(job(at(28, 9), 2 * DAY), null, now).week;
  assert.deepEqual(other.map(cell => cell.count), [0, 1, 0, 1, 0, 1]);
  const once = jobWeek(job(at(28, 9)), null, now);
  assert.deepEqual(once.week.map(cell => cell.count), [0, 1, 0, 0, 0, 0]);
  assert.equal(once.later, null);
});

test('a run after the week is later, and an overdue one is still today', () => {
  const far = at(26, 9) + 40 * DAY;
  assert.equal(jobWeek(job(far), null, now).later, far);
  assert.equal(jobWeek(job(dayStart(now, 7)), null, now).later, dayStart(now, 7));
  assert.equal(jobWeek(job(dayStart(now, 7) - 60), null, now).later, null);
  assert.deepEqual(jobWeek(job(at(25, 9)), null, now).today, { count: 1, at: at(25, 9) });
});

test('while a repeating job runs, its next time comes from that run', () => {
  const task = { status: 'running', nextRunAt: null, intervalSeconds: 4 * HOUR };
  assert.equal(nextRun(task, { scheduledAt: at(26, 14, 12), startedAt: at(26, 14, 13) }, now), at(26, 18, 12));
  assert.equal(nextRun({ ...task, intervalSeconds: null }, { startedAt: now - 60 }, now), null);
  assert.equal(nextRun({ ...task, status: 'paused', nextRunAt: now + 60 }, null, now), null);
});

test('off-hours jobs promise no exact time', () => {
  assert.deepEqual(spans(jobWeek(job(at(27, 9), DAY, { offHoursOnly: true }), null, now).week), [[6, 'Off hours each day']]);
});

test('minute-by-minute jobs are counted without listing every run', () => {
  assert.deepEqual(runsBetween(0, 60, DAY, 2 * DAY), { count: 1440, at: DAY });
});
