import test from 'node:test';
import assert from 'node:assert/strict';
import { changeDay, weekFrom, clock, minutesOf, WEEK } from '../src/js/components/off-hours.js';

test('days start like the everyday window and change one at a time', () => {
  const days = weekFrom({ startMinute: 1320, endMinute: 420 });
  assert.equal(days.length, 7);
  const weekend = changeDay(changeDay(days, 6, { allDay: true }), 0, { on: false });
  assert.deepEqual(weekend[6], { on: true, startMinute: 0, endMinute: 0 });
  assert.equal(weekend[0].on, false);
  assert.deepEqual(weekend[3], days[3]);
  assert.deepEqual(changeDay(weekend, 6, { allDay: false })[6], { on: true, startMinute: 1320, endMinute: 420 }, 'leaving all day brings back a night window');
  assert.equal(days[6].startMinute, 1320, 'the original is untouched');
});

test('times read and print as HH:MM, and the week starts on Monday', () => {
  assert.equal(clock(1230), '20:30');
  assert.equal(minutesOf('07:05'), 425);
  assert.equal(minutesOf(''), null);
  assert.deepEqual(WEEK.map(day => day.index), [1, 2, 3, 4, 5, 6, 0]);
});
