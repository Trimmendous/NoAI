import test from 'node:test';
import assert from 'node:assert/strict';
import { vendorOf, isHosted, byVendor, hostedLine } from '../src/js/core/model-vendor.js';

const v = (id, label = '') => vendorOf({ id, label })?.id ?? null;

test('makers come from the model ID or name', () => {
  assert.equal(v('claude-sonnet-4.5'), 'anthropic');
  assert.equal(v('gemini-3-pro-high', 'Gemini 3 Pro (High)'), 'google');
  assert.equal(v('gpt-oss-120b'), 'openai');
  assert.equal(v('qwen3:latest'), 'alibaba');
  assert.equal(v('llama3.2'), 'meta');
  assert.equal(v('anthropic/claude-opus-4'), 'anthropic');
  assert.equal(v('openrouter/google/gemini-2.5-flash'), 'google');
  assert.equal(v('deepseek-r1:14b'), 'deepseek');
  assert.equal(v('MODEL_PLACEHOLDER_M7', 'Claude Sonnet 4.5 (Thinking)'), 'anthropic');
  assert.equal(v('my-fine-tune'), null);
});

test('another maker’s model is shown as served by its host', () => {
  assert.equal(isHosted('antigravity', { id: 'claude-sonnet-4.5' }), true);
  assert.equal(isHosted('claude', { id: 'claude-opus-5-5' }), false);
  assert.equal(isHosted('ollama', { id: 'qwen3' }), true);
  assert.equal(hostedLine({ id: 'antigravity', label: 'Antigravity' }, { id: 'claude-sonnet-4.5' }), 'Anthropic model, served by Antigravity');
  assert.equal(hostedLine({ id: 'gemini', label: 'Gemini CLI' }, { id: 'gemini-3-pro' }), '');
  const groups = byVendor([{ id: 'x-unknown' }, { id: 'gemini-3-pro' }, { id: 'claude-sonnet-4.5' }, { id: 'gemini-3-flash' }]);
  assert.deepEqual(groups.map(group => [group.vendor.label, group.models.length]), [['Google', 2], ['Anthropic', 1], ['Other', 1]]);
});
