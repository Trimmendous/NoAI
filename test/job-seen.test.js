import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobSeen, finishedRunId } from '../src/js/core/job-seen.js';
import { quotaSummary } from '../src/js/core/metrics.js';

const memory = () => { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) }; };

test('a running job or one that never ran has no finished run', () => {
  assert.equal(finishedRunId({ id: 'a', status: 'running', lastRunId: 'r1' }), null);
  assert.equal(finishedRunId({ id: 'a', status: 'scheduled' }), null);
  assert.equal(finishedRunId({ id: 'a', status: 'scheduled', lastRunId: 'r1', lastResult: 'ok' }), 'r1');
  assert.equal(finishedRunId({ id: 'd', kind: 'digest', status: 'completed', lastRunId: 'r1' }), null);
});

test('first sync takes a baseline; later results are new until the job is opened', () => {
  const storage = memory();
  const seen = createJobSeen(storage);
  const old = { id: 'a', status: 'completed', lastRunId: 'r1', lastResult: 'done' };
  seen.sync([old]);
  assert.equal(seen.unseen([old]).length, 0);
  const next = { ...old, status: 'scheduled', lastRunId: 'r2' };
  assert.deepEqual(seen.unseen([next]).map(task => task.id), ['a']);
  // Remembered across launches.
  const again = createJobSeen(storage);
  again.sync([next]);
  assert.equal(again.isUnseen(next), true);
  assert.equal(again.markSeen(next), true);
  assert.equal(again.isUnseen(next), false);
  assert.equal(createJobSeen(storage).isUnseen(next), false);
});

test('mark all and deleted jobs', () => {
  const seen = createJobSeen(memory());
  seen.sync([]);
  const tasks = [{ id: 'a', status: 'failed', lastRunId: 'r1' }, { id: 'b', status: 'completed', lastRunId: 'r9' }];
  assert.equal(seen.unseen(tasks).length, 2);
  assert.equal(seen.markAll(tasks), true);
  assert.equal(seen.unseen(tasks).length, 0);
  seen.sync([tasks[0]]);
  assert.equal(seen.isUnseen(tasks[1]), true);
});

test('a failure you saw is new again once that run succeeds, but not when you retry or cancel it', () => {
  const seen = createJobSeen(memory());
  seen.sync([]);
  const failed = { id: 'a', status: 'needs_attention', lastRunId: 'r1', lastResult: 'x' };
  seen.markSeen(failed);
  for (const status of ['needs_attention', 'failed', 'running', 'scheduled', 'cancelled']) assert.equal(seen.isUnseen({ ...failed, status }), false, status);
  const done = { ...failed, status: 'completed' };
  assert.equal(seen.isUnseen(done), true);
  assert.equal(seen.markSeen(done), true);
  assert.equal(seen.isUnseen(done), false);
});

test('mark all can be undone', () => {
  const seen = createJobSeen(memory());
  seen.sync([]);
  const tasks = [{ id: 'a', status: 'failed', lastRunId: 'r1' }, { id: 'b', status: 'completed', lastRunId: 'r9' }];
  seen.markAll(tasks);
  seen.markUnseen(['a', 'b']);
  seen.sync(tasks);
  assert.equal(seen.unseen(tasks).length, 2);
});

test('quota summary names each plan window, and resets passed windows to zero', () => {
  const now = 1000;
  assert.equal(quotaSummary([], now), 'Subscription quota not reported by your agents');
  assert.equal(quotaSummary([
    { label: 'Claude Code', windows: [{ label: '5-hour limit', usedPercent: 40.4, resetsAt: 2000 }, { label: 'Weekly limit', usedPercent: 20, resetsAt: 500 }] },
    { label: 'Gemini', windows: [{ label: 'Daily', usedPercent: null }] },
  ], now), 'Subscription quota used · Claude Code: 5-hour 40%, weekly 0%');
});
