import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateCost, rowCost, formatCost, priceKey } from '../src/js/core/pricing.js';
import { normalizeMetrics, summarizeMetrics } from '../src/js/core/metrics.js';

const sonnet = { i: 3, o: 15, cr: 0.3, cw: 3.75, t: { above: 200000, i: 6, o: 22.5, cr: 0.6, cw: 7.5 } };

test('cost splits cached and written input and uses long-context rates for big requests', () => {
  const small = estimateCost({ inputTokens: 100000, cacheReadTokens: 60000, cacheWriteTokens: 20000, outputTokens: 10000 }, sonnet);
  assert.ok(Math.abs(small - (20000 * 3 + 60000 * 0.3 + 20000 * 3.75 + 10000 * 15) / 1e6) < 1e-12);
  assert.ok(Math.abs(estimateCost({ inputTokens: 300000, outputTokens: 0 }, sonnet) - 1.8) < 1e-12, 'the whole request at the long-context rate');
  assert.equal(estimateCost({ inputTokens: 1e6, cacheReadTokens: 5e5 }, { i: 1, o: 2 }), 1, 'missing cache prices cost the same as input');
  assert.equal(estimateCost({ inputTokens: 10 }, null), null);
});

test('recorded costs win; local models are free; unknown models are unpriced', () => {
  const prices = { 'claude/claude-sonnet-4-5': { kind: 'priced', price: sonnet }, 'ollama/qwen3': { kind: 'free' }, 'codex/mystery': { kind: 'unknown' } };
  assert.deepEqual(rowCost({ harness: 'claude', model: 'claude-sonnet-4-5', inputTokens: 1e6 }, prices, 0.5), { kind: 'recorded', amount: 0.5 });
  assert.equal(rowCost({ harness: 'claude', model: 'claude-sonnet-4-5', inputTokens: 1e6 }, prices, null).kind, 'estimated');
  assert.deepEqual(rowCost({ harness: 'ollama', model: 'qwen3', inputTokens: 5 }, prices, null), { kind: 'free', amount: 0 });
  assert.deepEqual(rowCost({ harness: 'codex', model: 'mystery', inputTokens: 5 }, prices, null), { kind: 'unpriced', amount: 0 });
  assert.equal(priceKey('codex', ''), 'codex/');
  assert.equal(formatCost(0.004), '<$0.01');
  assert.equal(formatCost(0), '$0.00');
});

test('the Dashboard adds estimates to recorded costs and keeps cache writes apart', () => {
  const usage = (id, at, model, extra = {}) => ({ id, at, runId: `r${id}`, harness: 'claude', model, type: 'usage', usage: { kind: 'tokens', scope: 'turn', inputTokens: 100000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 100000, ...extra } });
  const rows = normalizeMetrics([usage(1, 100, 'claude-sonnet-4-5'), usage(2, 101, 'claude-sonnet-4-5'), usage(3, 102, 'unknown-model')]);
  rows[1].cost = { kind: 'recorded', scope: 'turn', currency: 'USD', amount: 1 };
  assert.equal(rows[0].cacheWriteTokens, 100000);
  const prices = { 'claude/claude-sonnet-4-5': { kind: 'priced', price: sonnet }, 'claude/unknown-model': { kind: 'unknown' } };
  const report = summarizeMetrics(rows, { range: 'all' }, 103, prices);
  assert.ok(Math.abs(report.cost - (0.375 + 1)) < 1e-9);
  assert.ok(Math.abs(report.estimated - 0.375) < 1e-9);
  assert.deepEqual(report.costKinds, { recorded: 1, estimated: 1, free: 0, unpriced: 1 });
  assert.equal(report.groups.find(group => group.model === 'unknown-model').costKinds.unpriced, 1);
  assert.equal(summarizeMetrics(rows.slice(2), { range: 'all' }, 103, prices).cost, null, 'nothing priced means no cost');
});
