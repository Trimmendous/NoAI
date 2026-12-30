import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMetrics } from '../src/js/core/metrics.js';
import { indexMetrics, jobRows, sumUsage } from '../src/js/core/job-usage.js';

const task = { id: 'j', harness: 'codex', model: 'm' };
const prices = { 'codex/m': { kind: 'priced', price: { i: 1, o: 10 } } };
const usage = (inputTokens, outputTokens = 0, scope = 'turn') => ({ kind: 'tokens', scope, inputTokens, outputTokens });
const metric = (id, runId, sessionId, tokens) => ({ id, runId, sessionId, harness: 'codex', model: 'm', type: 'usage', at: 10 + id, usage: usage(tokens) });
const run = (runId, sessionId, ...used) => ({ runId, startedAt: 5, events: [{ type: 'session', resumeId: sessionId }, ...used.map(item => ({ type: 'usage', resumeId: sessionId, usage: item }))] });
const total = (runs, metrics) => sumUsage(jobRows(task, runs, indexMetrics(normalizeMetrics(metrics))), prices);

test('a repeating job adds up all its runs and nothing else', () => {
  const sum = total([run('a', 's1'), run('b', 's2')], [metric(1, 'a', 's1', 100), metric(2, 'local:codex:s2', 's2', 50), metric(3, 'other', 's9', 999)]);
  assert.deepEqual([sum.tokens, Number(sum.cost.toFixed(9))], [150, 0.00015]);
});

test('runs that share a session, and runs with saved events too, are counted once', () => {
  const sum = total([run('a', 's1', usage(100)), run('b', 's1', usage(100))], [metric(1, 'local:codex:s1', 's1', 100)]);
  assert.equal(sum.tokens, 100);
});

test('a run whose history is gone counts from its own saved events', () => {
  assert.equal(total([run('a', 's1'), run('b', 's2', usage(70))], [metric(1, 'a', 's1', 100)]).tokens, 170);
  // Session totals grow: only the last one counts.
  assert.equal(total([run('a', 's1', usage(40, 0, 'session'), usage(90, 0, 'session'))], []).tokens, 90);
});

test('nothing reported and nothing priced are told apart', () => {
  assert.equal(total([run('a', 's1')], []).reported, false);
  const unpriced = sumUsage(normalizeMetrics([metric(1, 'a', 's1', 100)]), {});
  assert.deepEqual([unpriced.reported, unpriced.tokens, unpriced.cost], [true, 100, null]);
});
