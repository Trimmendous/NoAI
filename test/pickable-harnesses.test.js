import test from 'node:test';
import assert from 'node:assert/strict';
import { setHarnesses, pickableHarnesses } from '../src/js/core/catalog.js';

test('pickers offer installed agents, plus the one already chosen', () => {
  setHarnesses([{ id: 'claude', label: 'Claude Code' }, { id: 'bedrock', label: 'Amazon Bedrock' }, { id: 'codex', label: 'Codex' }, { id: 'ollama', label: 'Ollama' }]);
  const detected = [{ id: 'claude', installed: true }, { id: 'bedrock', installed: false }, { id: 'codex', installed: false }, { id: 'ollama', installed: true }];
  assert.deepEqual(pickableHarnesses(detected).map(item => item.id), ['claude', 'ollama']);
  // A chat or job that already uses Codex keeps it in its menu.
  assert.deepEqual(pickableHarnesses(detected, ['codex', null]).map(item => item.id), ['claude', 'codex', 'ollama']);
  // Before detection (or in the browser preview) nothing is hidden.
  assert.equal(pickableHarnesses([]).length, 4);
});
