import test from 'node:test';
import assert from 'node:assert/strict';
import { waitKind, WAIT_TEXT, clockTime } from '../src/js/core/waits.js';

test('a lost connection is never called a quota wait', () => {
  assert.equal(waitKind('Connection problem: the agent couldn’t reach its service (ENOTFOUND). Noai will try again automatically.'), 'connection');
  assert.equal(waitKind('Usage limit reached. Resets at 3:20 PM.'), 'limit');
  assert.equal(waitKind(''), 'limit');
  assert.equal(WAIT_TEXT.connection.title, 'Connection lost');
  assert.ok(!/quota/i.test(Object.values(WAIT_TEXT.connection).join(' ')));
});

test('retry times show the date only when it is not today', () => {
  const now = new Date(2026, 11, 5, 10, 0).getTime();
  assert.doesNotMatch(clockTime(new Date(2026, 11, 5, 15, 42).getTime() / 1000, now), /Dec/);
  assert.match(clockTime(new Date(2026, 11, 6, 9, 5).getTime() / 1000, now), /Dec/);
});
