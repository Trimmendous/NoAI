import test from 'node:test';
import assert from 'node:assert/strict';
import { workingLabel, elapsed } from '../src/js/components/messages.js';

test('a running reply says what the agent is doing now', () => {
  assert.equal(workingLabel({ status: 'streaming', parts: [] }), 'Starting…');
  assert.equal(workingLabel({ status: 'streaming', parts: [{ kind: 'tool', text: 'Bash\nnpm test --silent' }] }), 'Running Bash · npm test --silent');
  assert.equal(workingLabel({ status: 'streaming', parts: [{ kind: 'thinking', text: 'hm' }] }), 'Thinking…');
  assert.equal(workingLabel({ status: 'streaming', parts: [{ kind: 'tool', text: 'Read' }, { kind: 'output', text: 'x' }] }), 'Reading the result…');
  assert.equal(workingLabel({ status: 'streaming', parts: [{ kind: 'text', text: 'Hi' }] }), 'Writing…');
  assert.equal(workingLabel({ status: 'streaming', parts: [{ kind: 'approval', text: 'rm', answer: null }] }), 'Waiting for your approval');
  assert.match(workingLabel({ status: 'waiting', parts: [] }), /usage limit/);
  const long = workingLabel({ status: 'streaming', parts: [{ kind: 'tool', text: `Bash\n${'x'.repeat(200)}` }] });
  assert.ok(long.length < 90 && long.endsWith('…'));
});

test('elapsed time reads like a clock', () => {
  assert.equal(elapsed(0), '0:00');
  assert.equal(elapsed(42.9), '0:42');
  assert.equal(elapsed(725), '12:05');
  assert.equal(elapsed(3729), '1:02:09');
});

test('a reply retrying its connection says so, briefly', async () => {
  const { workingLabel, reconnectLabel } = await import('../src/js/components/messages.js');
  assert.equal(reconnectLabel('Reconnecting... 2/5 (workspace routing discovery failed)'), 'Reconnecting · 2/5 · workspace routing discovery failed');
  assert.equal(reconnectLabel('Reconnecting... 5/5 (stream disconnected before completion: Connection refused (os error 61))'), 'Reconnecting · 5/5 · Connection refused');
  assert.equal(workingLabel({ status: 'streaming', reconnecting: 'Reconnecting... 3/5 (dns error)', parts: [] }), 'Reconnecting · 3/5 · dns error');
  assert.equal(workingLabel({ status: 'streaming', reconnecting: '', parts: [] }), 'Starting…');
});
