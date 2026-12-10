import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanVersion } from '../src/js/services/providers.js';

test('installed CLI versions read cleanly on Accounts', () => {
  assert.equal(cleanVersion('2.1.333 (Claude Code)'), 'v2.1.333');
  assert.equal(cleanVersion('codex-cli 0.98.0'), 'v0.98.0');
  assert.equal(cleanVersion('ollama version is 0.13.1'), 'v0.13.1');
  assert.equal(cleanVersion('gemini 0.21.0-nightly.20261201'), 'v0.21.0-nightly.20261201');
  assert.equal(cleanVersion(''), '');
  assert.equal(cleanVersion('unknown'), '');
});
