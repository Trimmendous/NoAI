// Chat → Hand-offs panel: this chat's links to other chats, and three ways to
// pass the work on: to a new chat with any agent, to an existing chat, or to
// another agent in this same chat (take over). Each hand-off carries a digest
// of the conversation built from the chat itself.
import { element } from './dom.js';
import { agentTile, relativeTime } from './ui.js';

export function initHandoffs(container, { active, conversations, agents, agentLabel, open, sendToNew, sendToChat, takeOver, isRunning, onClose }) {
  let mode = 'new';
  let note = '';

  function draw() {
    const chat = active();
    const head = element('div', 'handoffs-head');
    const close = element('button', 'icon-button', '×');
    close.type = 'button'; close.title = 'Close'; close.setAttribute('aria-label', 'Close hand-offs');
    close.addEventListener('click', onClose);
    head.append(element('h3', '', 'Hand-offs'), close);
    if (!chat) {
      container.replaceChildren(head, element('p', 'handoffs-empty', 'Open a chat to hand its work to another chat or agent.'));
      return;
    }
    const parts = [head];

    // Links: where this chat's work came from and went.
    const links = [...(chat.links || [])].reverse();
    if (links.length) {
      const list = element('div', 'handoffs-links');
      for (const link of links) {
        const other = conversations().find(item => item.id === link.chatId);
        const card = element('button', 'handoffs-link');
        card.type = 'button';
        card.disabled = !other;
        const arrow = link.direction === 'to' ? '→' : '⇠';
        const verb = link.kind === 'takeover'
          ? (link.direction === 'to' ? `Handed to ${link.agent || 'another agent'}` : `Taken over from ${link.agent || 'another agent'}`)
          : (link.direction === 'to' ? 'Sent to' : 'Came from');
        card.append(element('span', 'handoffs-link-verb', `${arrow} ${verb}`), element('strong', '', other?.title || link.title || 'A removed chat'), element('span', 'handoffs-link-when', link.at ? relativeTime(Date.parse(link.at) / 1000) : ''));
        if (other) card.addEventListener('click', () => open(other.id));
        list.append(card);
      }
      parts.push(list);
    } else {
      parts.push(element('p', 'handoffs-empty', 'No hand-offs yet. Pass this chat’s work on below: the other agent gets a digest of the conversation and your note.'));
    }

    // Pass the work on.
    const form = element('div', 'handoffs-form');
    const tabs = element('div', 'handoffs-modes');
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of [['new', 'New chat'], ['chat', 'Existing chat'], ['takeover', 'Take over']]) {
      const tab = element('button', `handoffs-mode${mode === id ? ' is-active' : ''}`, label);
      tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(mode === id));
      tab.addEventListener('click', () => { mode = id; draw(); });
      tabs.append(tab);
    }
    form.append(tabs);
    const explain = {
      new: 'Start a new chat in the same project with the agent you pick. It begins with your note and a digest of this chat.',
      chat: 'Send your note and a digest of this chat to another chat. If it’s busy, the message waits its turn.',
      takeover: 'Switch this chat to another agent. The new agent starts a fresh session with a digest of the conversation; the messages stay here.',
    }[mode];
    form.append(element('p', 'handoffs-explain', explain));
    if (mode !== 'takeover') {
      const field = element('textarea', 'text-field handoffs-note');
      field.rows = 3; field.placeholder = 'What should it do? (optional)'; field.value = note;
      field.setAttribute('aria-label', 'Note for the hand-off');
      field.addEventListener('input', () => { note = field.value; });
      form.append(field);
    }
    const busy = isRunning(chat.id);
    if (mode === 'chat') {
      const others = conversations().filter(item => item.id !== chat.id && item.messages?.length).slice(0, 40);
      if (!others.length) form.append(element('p', 'handoffs-empty', 'No other chats yet.'));
      for (const other of others) {
        const row = element('button', 'handoffs-target');
        row.type = 'button';
        row.append(agentTile(other.harness, agentLabel(other.harness), 'is-small'), element('span', '', other.title || 'Untitled chat'));
        row.addEventListener('click', async () => { row.disabled = true; await sendToChat(chat, other, note); note = ''; draw(); });
        form.append(row);
      }
    } else {
      for (const agent of agents()) {
        if (mode === 'takeover' && agent.id === chat.harness) continue;
        const row = element('button', 'handoffs-target');
        row.type = 'button';
        row.disabled = mode === 'takeover' && busy;
        row.title = row.disabled ? 'Wait for this chat to finish (or stop it) first' : '';
        row.append(agentTile(agent.id, agent.label, 'is-small'), element('span', '', mode === 'takeover' ? `Hand to ${agent.label}` : `${agent.label} · new chat`));
        row.addEventListener('click', async () => {
          row.disabled = true;
          if (mode === 'takeover') await takeOver(chat, agent.id);
          else await sendToNew(chat, agent.id, note);
          note = ''; draw();
        });
        form.append(row);
      }
    }
    parts.push(form);
    container.replaceChildren(...parts);
  }

  return { render: draw };
}
