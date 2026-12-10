// Chat → the project tree beside the conversation: projects, their chats
// (state, agent, what it's doing now), live sub-agents under a running chat,
// and "⇠ from …" for chats that began as a hand-off. Folds to a slim rail.
import { element } from './dom.js';
import { agentTile, relativeTime } from './ui.js';
import { workingLabel } from './messages.js';
import { groupChats, liveSubagents } from '../core/chat-tree.js';

const FOLD_KEY = 'noai.chatTree';

export function initChatTree(container, { conversations, activeId, stateOf, runningMessage, agentLabel, open, newChat, onToggle = () => {} }) {
  let prefs = { hidden: false, folded: [] };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') }; } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem(FOLD_KEY, JSON.stringify(prefs)); } catch { /* not kept */ } };
  let query = '';

  // Built once so typing in the search box never loses focus.
  const head = element('div', 'chat-tree-head');
  const title = element('strong', '', 'Chats');
  const add = element('button', 'icon-button chat-tree-new', '+');
  add.type = 'button'; add.title = 'New chat'; add.setAttribute('aria-label', 'New chat');
  add.addEventListener('click', () => newChat());
  const fold = element('button', 'icon-button chat-tree-fold');
  fold.type = 'button';
  fold.addEventListener('click', () => setHidden(!prefs.hidden));
  head.append(title, add, fold);
  const search = element('input', 'chat-tree-search');
  search.type = 'search'; search.placeholder = 'Search chats'; search.setAttribute('aria-label', 'Search chats');
  search.addEventListener('input', () => { query = search.value; draw(); });
  const list = element('nav', 'chat-tree-list');
  list.setAttribute('aria-label', 'Chats by project');
  container.replaceChildren(head, search, list);

  function setHidden(hidden) {
    prefs.hidden = hidden; save();
    draw(); onToggle(hidden);
  }

  function chatRow(chat, current) {
    const state = stateOf(chat.id);
    const row = element('button', `chat-tree-row${chat.id === current ? ' is-active' : ''}`);
    row.type = 'button';
    if (chat.id === current) row.setAttribute('aria-current', 'page');
    const dot = element('span', `chat-tree-dot${state === 'working' ? ' is-working' : state === 'needs-you' ? ' is-waiting' : ''}`);
    dot.title = state === 'working' ? 'Working' : state === 'needs-you' ? 'Needs you' : 'Idle';
    const copy = element('span', 'chat-tree-copy');
    copy.append(element('span', 'chat-tree-title', chat.title || 'Untitled chat'));
    const reply = state ? runningMessage(chat.id) : null;
    const from = [...(chat.links || [])].reverse().find(link => link.direction === 'from');
    const detail = reply ? workingLabel(reply) : `${agentLabel(chat.harness)} · ${relativeTime(Date.parse(chat.updatedAt || chat.createdAt) / 1000)}`;
    copy.append(element('span', 'chat-tree-detail', detail));
    if (from) copy.append(element('span', 'chat-tree-link', from.kind === 'takeover' ? `⇠ taken over from ${from.agent || 'another agent'}` : `⇠ from “${from.title}”`));
    row.title = `${chat.title || 'Untitled chat'}\n${agentLabel(chat.harness)}${chat.projectPath ? ` · ${chat.projectPath}` : ''}`;
    row.append(dot, agentTile(chat.harness, agentLabel(chat.harness), 'is-small'), copy);
    row.addEventListener('click', () => open(chat.id));
    const node = element('div', 'chat-tree-chat');
    node.append(row);
    const subagents = liveSubagents(reply);
    if (subagents.length) {
      const kids = element('div', 'chat-tree-kids');
      for (const sub of subagents.slice(-6)) {
        const item = element('div', 'chat-tree-sub');
        item.append(element('span', `chat-tree-dot${sub.done ? '' : ' is-working'}`), element('span', 'chat-tree-sub-text', sub.description));
        item.title = `${sub.name}: ${sub.description}${sub.done ? ' (finished)' : ''}`;
        kids.append(item);
      }
      node.append(kids);
    }
    return node;
  }

  function draw() {
    container.classList.toggle('is-hidden', prefs.hidden);
    fold.textContent = prefs.hidden ? '›' : '‹';
    fold.title = prefs.hidden ? 'Show the chat tree' : 'Hide the chat tree';
    fold.setAttribute('aria-label', fold.title);
    fold.setAttribute('aria-expanded', String(!prefs.hidden));
    if (prefs.hidden) { list.replaceChildren(); return; }
    const current = activeId();
    const groups = groupChats(conversations(), { query, agentLabel });
    const nodes = groups.map(group => {
      const folded = prefs.folded.includes(group.key) && !query;
      const section = element('section', `chat-tree-project${folded ? ' is-folded' : ''}`);
      const toggle = element('button', 'chat-tree-project-head');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(!folded));
      const busy = group.chats.filter(chat => stateOf(chat.id)).length;
      toggle.append(element('span', 'chat-tree-caret', folded ? '▸' : '▾'), element('span', 'chat-tree-project-name', group.name), element('span', 'chat-tree-count', busy ? `${busy} working · ${group.chats.length}` : String(group.chats.length)));
      toggle.title = group.key || 'Chats without a project folder';
      toggle.addEventListener('click', () => {
        prefs.folded = folded ? prefs.folded.filter(key => key !== group.key) : [...prefs.folded, group.key];
        save(); draw();
      });
      section.append(toggle);
      if (!folded) {
        const kids = element('div', 'chat-tree-chats');
        kids.append(...group.chats.map(chat => chatRow(chat, current)));
        section.append(kids);
      }
      return section;
    });
    list.replaceChildren(...(nodes.length ? nodes : [element('p', 'chat-tree-empty', query ? 'No chats match.' : 'Your chats appear here, grouped by project.')]));
  }

  draw();
  return { render: draw, isHidden: () => prefs.hidden, setHidden };
}
