import test from 'node:test';
import assert from 'node:assert/strict';
import { groupChats, placeChat, liveSubagents, chatDigest, handoffPrompt, addLink, projectName } from '../src/js/core/chat-tree.js';

const chat = (id, projectPath, updatedAt, extra = {}) => ({ id, title: `Chat ${id}`, harness: 'claude', projectPath, updatedAt, messages: [{ role: 'user', content: 'hi' }], ...extra });

test('chats group by project, newest first, and search narrows them', () => {
  const groups = groupChats([chat('a', '/x/atlas', '2026-12-01'), chat('b', '/x/notes', '2026-12-03'), chat('c', '/x/atlas', '2026-12-04'), chat('d', null, '2026-12-02'), { id: 'empty', messages: [] }]);
  assert.deepEqual(groups.map(group => [group.name, group.chats.map(item => item.id)]), [['atlas', ['c', 'a']], ['notes', ['b']], ['No project', ['d']]]);
  assert.deepEqual(groupChats([chat('a', '/x/atlas', '1'), chat('b', '/x/notes', '2')], { query: 'notes' }).map(group => group.name), ['notes']);
  assert.equal(projectName('/Users/me/code/atlas-api/'), 'atlas-api');
  // Folders Noai made for chats without a project are one group.
  const automatic = groupChats([chat('x', '/Users/me/.noai/6de6ccc4-f503-412e-9b42-b8842720ab95', '1'), chat('y', '/Users/me/.noai/ee767224-fafe-4e5b-884f-a544adeb88ed', '2'), chat('z', '/Users/me/code/atlas', '3')]);
  assert.deepEqual(automatic.map(group => [group.name, group.chats.length]), [['atlas', 1], ['Automatic workspaces', 2]]);
});

test('a running reply lists the sub-agents it started', () => {
  const reply = { status: 'streaming', parts: [
    { kind: 'tool', text: 'Task\n{"description":"Find upload routes","prompt":"…"}' },
    { kind: 'output', text: 'found' },
    { kind: 'tool', text: 'Bash\nnpm test' },
    { kind: 'tool', text: 'Agent\n{"description":"Write the limiter"}' },
  ] };
  assert.deepEqual(liveSubagents(reply).map(sub => [sub.description, sub.done]), [['Find upload routes', true], ['Write the limiter', false]]);
  assert.deepEqual(liveSubagents({ ...reply, status: 'complete' }), []);
});

test('a hand-off carries the request and the conversation as background', () => {
  const from = { title: 'Fix tests', projectPath: '/x/atlas', messages: [{ role: 'user', content: 'Fix the flaky test' }, { role: 'system', content: 'note' }, { role: 'assistant', content: 'Fixed: timezone.' }] };
  assert.equal(chatDigest(from), 'User: Fix the flaky test\n\nAgent: Fixed: timezone.');
  const prompt = handoffPrompt(from, 'Write release notes', { fromAgent: 'Codex' });
  assert.match(prompt, /^Hand-off from the chat "Fix tests" \(worked on by Codex\) in \/x\/atlas\./);
  assert.match(prompt, /What to do: Write release notes/);
  assert.match(prompt, /<previous-chat>\nUser: Fix the flaky test/);
  assert.match(handoffPrompt(from), /What to do: Continue this work\./);
  const long = { messages: Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: `message ${i} ${'x'.repeat(400)}` })) };
  const digest = chatDigest(long, 2000);
  assert.ok(digest.startsWith('(Earlier messages left out.)') && digest.includes('message 39'));
});

test('links are kept once per chat, kind and direction', () => {
  let item = { links: [] };
  item = addLink(item, { kind: 'handoff', direction: 'to', chatId: 'b', title: 'B', at: '1' });
  item = addLink(item, { kind: 'handoff', direction: 'to', chatId: 'b', title: 'B again', at: '2' });
  item = addLink(item, { kind: 'handoff', direction: 'from', chatId: 'b', title: 'B', at: '3' });
  assert.equal(item.links.length, 2);
  assert.equal(item.links[0].direction, 'to');
  assert.equal(item.links[0].title, 'B again');
});

test('pinned chats come first, then your groups, then projects; each chat once', () => {
  const groups = [{ id: 'g1', name: 'Release' }, { id: 'g2', name: 'Empty' }];
  const chats = [
    chat('a', '/x/atlas', '2026-12-01', { pinned: true, groupId: 'g1' }),
    chat('b', '/x/atlas', '2026-12-05', { groupId: 'g1' }),
    chat('c', '/x/atlas', '2026-12-04'),
    chat('d', '/x/notes', '2026-12-03', { groupId: 'gone' }),
  ];
  const sections = groupChats(chats, { groups });
  assert.deepEqual(sections.map(section => [section.kind, section.name, section.chats.map(item => item.id)]), [
    ['pinned', 'Pinned', ['a']],
    ['group', 'Release', ['b']],
    ['group', 'Empty', []],
    ['project', 'atlas', ['c']],
    ['project', 'notes', ['d']],
  ]);
  // A search finds chats by group name (a pinned one stays under Pinned) and drops empty groups.
  assert.deepEqual(groupChats(chats, { groups, query: 'release' }).map(section => [section.name, section.chats.map(item => item.id)]), [['Pinned', ['a']], ['Release', ['b']]]);
});

test('saved chats and preferences keep pins and groups', async () => {
  const { normalizeConversation, normalizeWorkspace } = await import('../src/js/core/state.js');
  assert.equal(normalizeConversation({ id: 'a', title: 't', harness: 'claude', messages: [], groupId: 'g-1' }).groupId, 'g-1');
  assert.equal(normalizeConversation({ id: 'a', title: 't', harness: 'claude', messages: [], groupId: '../bad' }).groupId, null);
  if (normalizeWorkspace) {
    const workspace = normalizeWorkspace({ version: 1, conversations: [], preferences: { chatGroups: [{ id: 'g-1', name: ' Release ' }, { id: 'x', name: '' }] } });
    assert.deepEqual(workspace.preferences.chatGroups, [{ id: 'g-1', name: 'Release' }]);
  }
});

test('older replies recover their agent from each handoff without guessing a model', async () => {
  const { normalizeConversation } = await import('../src/js/core/state.js');
  const takeover = (from, to) => ({ role: 'system', content: `${to} took over from ${from}. It gets a digest of the conversation with your next message.` });
  const { messages } = normalizeConversation({ harness: 'codex', model: 'current', messages: [
    { role: 'assistant' }, takeover('Codex', 'Claude Code'),
    { role: 'assistant' }, takeover('Claude Code', 'Codex'),
    { role: 'assistant', harness: 'codex', model: 'saved' },
  ] });
  assert.equal(messages[0].agentLabel, 'Codex');
  assert.equal(messages[2].agentLabel, 'Claude Code');
  assert.equal(messages[2].model, undefined);
  assert.equal(messages[4].model, 'saved');
});

test('manual slots survive activity and search while new chats stay visible', () => {
  const ids = ['a','b','c'];
  const order = placeChat(ids,'a','b',true);
  assert.deepEqual(order,['b','a','c']);
  assert.deepEqual(placeChat(order,'c','b',false),['c','b','a']);
  assert.deepEqual(placeChat(order,'a','a',true),order);
  const rows = [...ids,'d'].map(id => chat(id,'/x',id === 'a' ? '2026-12-21' : '2026-12-01'));
  const orders = { '/x':order };
  assert.deepEqual(groupChats(rows,{orders})[0].chats.map(c=>c.id),['d','b','a','c']);
  assert.deepEqual(groupChats(rows,{orders,query:'chat b'})[0].chats.map(c=>c.id),['b']);
});

test('several chats land together where they are dropped', async () => {
  const { placeChats } = await import('../src/js/core/chat-tree.js');
  assert.deepEqual(placeChats(['a', 'b', 'c', 'd'], ['d', 'a'], 'b', true), ['b', 'd', 'a', 'c']);
  // From another section: inserted before the target.
  assert.deepEqual(placeChats(['a', 'b'], ['x', 'y'], 'b', false), ['a', 'x', 'y', 'b']);
  // Dropped on one of themselves: they gather where it was.
  assert.deepEqual(placeChats(['a', 'b', 'c', 'd'], ['a', 'c'], 'c', false), ['b', 'a', 'c', 'd']);
  // On an empty group.
  assert.deepEqual(placeChats([], ['x'], undefined, false), ['x']);
});
