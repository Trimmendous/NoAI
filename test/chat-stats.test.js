import test from 'node:test';
import assert from 'node:assert/strict';
import { chatStats, chatStatsLabel } from '../src/js/core/chat-stats.js';

test('a chat sums its finished replies', () => {
  const conversation = { messages: [
    { role: 'user', content: 'hi' },
    { role: 'assistant', status: 'complete', tokens: { input: 30000, output: 1200 }, createdAt: '2026-12-05T10:00:00Z', finishedAt: '2026-12-05T10:04:00Z' },
    { role: 'assistant', status: 'complete', tokens: { input: 10000, output: 0 }, createdAt: '2026-12-05T10:10:00Z', finishedAt: '2026-12-05T10:18:00Z' },
    { role: 'assistant', status: 'streaming', tokens: { input: 999999, output: 0 } },
  ] };
  const stats = chatStats(conversation);
  assert.equal(stats.replies, 2);
  assert.equal(stats.tokens, 41200);
  assert.equal(stats.worked, 720);
  assert.equal(chatStatsLabel(stats), '2 replies · 41.2K tokens · 12 min');
  assert.equal(chatStatsLabel(chatStats({ messages: [] })), '');
});
