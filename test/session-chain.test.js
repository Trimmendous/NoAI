import test from 'node:test';
import assert from 'node:assert/strict';
import { compactionIssue, SUMMARY_LIMIT, chainOf, extendChain, foldRecords, mergeChains } from '../src/js/core/session-chain.js';
import { normalizeConversation } from '../src/js/core/state.js';

const chat = { harness: 'claude', resumeId: 'c3', sessionChain: [{ harness: 'claude', id: 'c1' }, { harness: 'claude', id: 'c2' }] };

test('clearing keeps the old session in the chat’s chain', () => {
  assert.deepEqual(extendChain({ harness: 'claude', resumeId: 'c1', sessionChain: [] }), [{ harness: 'claude', id: 'c1' }]);
  assert.deepEqual(chainOf(chat).map(part => part.id), ['c1', 'c2', 'c3']);
  assert.deepEqual(chainOf({ ...chat, resumeId: 'c2' }).map(part => part.id), ['c1', 'c2']);
});

test('metrics count every part under the chat’s first session ID', () => {
  const records = [{ harness: 'claude', sessionId: 'c2', type: 'usage' }, { harness: 'claude', sessionId: 'other' }, { harness: 'codex', sessionId: 'c2' }];
  const folded = foldRecords(records, [chat]);
  assert.equal(folded[0].sessionId, 'c1');
  assert.equal(folded[0].partSessionId, 'c2');
  assert.equal(folded[1].sessionId, 'other');
  assert.equal(folded[2].sessionId, 'c2', 'another agent’s session with the same ID is untouched');
  assert.equal(foldRecords(records, [{ harness: 'claude', resumeId: 'x', sessionChain: [] }]), records);
});

test('the Sessions list shows a chat’s parts as one row', () => {
  const local = [
    { id: '/p/c1', harness: 'claude', sessionId: 'c1', title: 'Fix the tests', startedAt: 100, updatedAt: 200, messageCount: 10 },
    { id: '/p/c3', harness: 'claude', sessionId: 'c3', title: 'Untitled session', startedAt: 500, updatedAt: 600, messageCount: 4 },
    { id: '/p/x', harness: 'claude', sessionId: 'x', title: 'Other', startedAt: 50, updatedAt: 60, messageCount: 1 },
  ];
  const rows = mergeChains(local, [chat]);
  assert.equal(rows.length, 2);
  const merged = rows.find(row => row.sessionId === 'c1');
  assert.equal(merged.id, '/p/c3', 'opens at the latest part');
  assert.equal(merged.title, 'Fix the tests');
  assert.equal(merged.startedAt, 100);
  assert.equal(merged.messageCount, 14);
  assert.deepEqual(merged.parts.map(part => part.id), ['/p/c1']);
});

test('saved chats keep their chain', () => {
  const saved = normalizeConversation({ id: 'a', title: 't', harness: 'claude', messages: [], sessionChain: [{ harness: 'claude', id: 'c1' }, { bad: true }] });
  assert.deepEqual(saved.sessionChain, [{ harness: 'claude', id: 'c1' }]);
});

test('compaction requires a complete summary that fits the handoff', () => {
  assert.match(compactionIssue('partial', true), /cut its summary short/);
  assert.match(compactionIssue('', false), /didn’t produce/);
  const largest = 'a'.repeat(SUMMARY_LIMIT);
  assert.equal(compactionIssue(largest, false), null);
  assert.equal(normalizeConversation({ pendingSummary: largest }).pendingSummary, largest);
  assert.match(compactionIssue(largest + 'b', false), /too long/);
});
