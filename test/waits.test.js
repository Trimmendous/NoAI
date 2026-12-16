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

test('a reserve hold shows the next usage check', () => {
  const kind = waitKind('Held by your usage budget: daily usage is 85% used. Reset time unknown.');
  assert.equal(kind, 'reserve');
  assert.equal(WAIT_TEXT[kind].retry, 'Checking again');
});

test('retry times show the date only when it is not today', () => {
  const now = new Date(2026, 11, 5, 10, 0).getTime();
  assert.doesNotMatch(clockTime(new Date(2026, 11, 5, 15, 42).getTime() / 1000, now), /Dec/);
  assert.match(clockTime(new Date(2026, 11, 6, 9, 5).getTime() / 1000, now), /Dec/);
});

test('a resolved wait says how long it lasted', async () => {
  const { waitedText } = await import('../src/js/core/waits.js');
  assert.equal(waitedText(40), '40 sec');
  assert.equal(waitedText(26 * 60 + 10), '26 min');
  assert.equal(waitedText(65 * 60), '1 hr 5 min');
  assert.equal(waitedText(-5), '0 sec');
});

test('a wait seen only in the journal still gets a connection notice', async () => {
  const { recoverJobMessage } = await import('../src/js/core/recovery.js');
  const message = { id: 'm', role: 'assistant', content: '', status: 'streaming', parts: [] };
  const job = { runId: 'r', status: 'waiting', reason: 'Connection problem: offline (ENOTFOUND)', retryAt: 2000, updatedAt: 1000, events: [] };
  const recovered = recoverJobMessage(message, job);
  assert.equal(recovered.status, 'waiting');
  assert.deepEqual(recovered.parts.at(-1), { kind: 'notice', tone: 'connection', text: job.reason, retryAt: 2000, at: 1000 });
  // Not added twice.
  assert.equal(recoverJobMessage(recovered, job).parts.length, 1);
});
