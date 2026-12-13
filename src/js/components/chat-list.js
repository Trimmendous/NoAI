import { element, basename } from './dom.js';
import { getHarness } from '../core/catalog.js';
import { agentTile, group, relativeTime, row } from './ui.js';

// Chat history: a short Recents list under Chat in the sidebar (pinned chats
// first) that folds away, and an All chats page with search, like Claude's.

const RECENT_LIMIT = 6;
const $ = selector => document.querySelector(selector);
const updated = chat => Date.parse(chat.updatedAt) || 0;
/** Pinned chats first, then the most recently updated. */
export const chatOrder = (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || updated(b) - updated(a);
const folder = path => !path || /[\\/]\.noai[\\/]/.test(path) ? 'Automatic workspace' : basename(path);

export function initChatList({ conversations, activeId, isChatView, isChatsView, open, newChat, viewAll, stateOf = () => null, rename = () => {} }) {
  const list = $('#sidebar-chats-list'), toggle = $('#sidebar-chats-toggle'), search = $('#chats-search');
  // Folded by default; opening it is remembered.
  let expanded = false;
  try { expanded = localStorage.getItem('noai.sidebarRecents') === '1'; } catch { /* default folded */ }

  function setExpanded(next) {
    expanded = next;
    toggle.setAttribute('aria-expanded', String(expanded));
    list.hidden = !expanded;
    try { localStorage.setItem('noai.sidebarRecents', expanded ? '1' : '0'); } catch { /* not kept */ }
  }
  toggle.addEventListener('click', () => setExpanded(!expanded));
  setExpanded(expanded);

  // Renaming a chat in Recents (double-click or right-click): the list waits
  // while you type, so a redraw can't throw the text field away.
  let renaming = null;
  function renameInList(button, chat) {
    if (renaming) return;
    renaming = chat.id;
    const field = element('input', 'sidebar-chat-rename');
    field.type = 'text'; field.maxLength = 120; field.value = chat.title || '';
    field.setAttribute('aria-label', 'Chat name');
    let done = false;
    const finish = keep => {
      if (done) return; done = true;
      renaming = null;
      const title = field.value.replace(/\s+/g, ' ').trim();
      if (keep && title && title !== chat.title) rename(chat.id, title);
      renderSidebar();
    };
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      event.stopPropagation();
    });
    field.addEventListener('blur', () => finish(true));
    button.replaceWith(field);
    field.focus(); field.select();
  }

  function renderSidebar() {
    if (renaming) return;
    const chats = conversations().filter(chat => chat.messages?.length || chat.pinned).sort(chatOrder);
    $('#sidebar-chats').hidden = !chats.length;
    const current = isChatView() ? activeId() : null;
    const items = chats.slice(0, RECENT_LIMIT).map(chat => {
      const button = element('button', `sidebar-chat${chat.id === current ? ' is-active' : ''}${chat.pinned ? ' is-pinned' : ''}`);
      button.type = 'button';
      button.title = `${chat.title || 'Untitled chat'}\n${getHarness(chat.harness)?.label || chat.harness} · ${folder(chat.projectPath)} · ${relativeTime(updated(chat) / 1000)}`;
      if (chat.id === current) button.setAttribute('aria-current', 'page');
      button.append(element('span', 'sidebar-chat-title', chat.title || 'Untitled chat'));
      // A running chat shows a dot: accent while working, amber when it needs you.
      const state = stateOf(chat.id);
      if (state) {
        const dot = element('span', `sidebar-chat-dot${state === 'needs-you' ? ' is-waiting' : ''}`);
        dot.title = state === 'needs-you' ? 'Waiting for you' : 'Working';
        button.append(dot);
      }
      button.addEventListener('click', () => open(chat.id));
      button.addEventListener('dblclick', event => { event.preventDefault(); renameInList(button, chat); });
      button.addEventListener('contextmenu', event => { event.preventDefault(); renameInList(button, chat); });
      button.title += '\nDouble-click to rename';
      return button;
    });
    const all = element('button', `sidebar-chat sidebar-chats-all${isChatsView() ? ' is-active' : ''}`, chats.length > RECENT_LIMIT ? `View all ${chats.length} chats` : 'View all chats');
    all.type = 'button';
    all.addEventListener('click', viewAll);
    list.replaceChildren(...items, all);
  }

  function renderPage() {
    const query = search.value.trim().toLowerCase();
    const chats = conversations().filter(chat => chat.messages?.length || chat.pinned).sort(chatOrder)
      .filter(chat => !query || [chat.title, chat.projectPath, getHarness(chat.harness)?.label, chat.model].some(value => value?.toLowerCase().includes(query)));
    const toRow = chat => {
      const label = getHarness(chat.harness)?.label || chat.harness || 'Agent';
      const count = chat.messages?.length || 0;
      return row({
        leading: agentTile(chat.harness, label),
        title: chat.title || 'Untitled chat',
        subtitle: [folder(chat.projectPath), chat.model || 'Default model', `${count} message${count === 1 ? '' : 's'}`].join(' · '),
        trailing: [stateOf(chat.id) === 'needs-you' ? 'Needs you' : stateOf(chat.id) ? 'Working…' : relativeTime(updated(chat) / 1000)],
        onClick: () => open(chat.id),
        className: 'chat-list-row',
      });
    };
    const pinned = chats.filter(chat => chat.pinned), rest = chats.filter(chat => !chat.pinned);
    const groups = [];
    if (pinned.length) groups.push(group('Pinned', pinned.map(toRow)));
    if (rest.length) groups.push(group(pinned.length ? 'Recent' : '', rest.map(toRow), 'Recent chats'));
    $('#chats-body').replaceChildren(...groups);
    $('#chats-empty').hidden = chats.length > 0;
    $('#chats-empty').textContent = query ? 'No chats match.' : 'No chats yet. Start one with New chat.';
  }

  search.addEventListener('input', renderPage);
  $('#chats-new').addEventListener('click', newChat);
  return {
    render() { renderSidebar(); if (isChatsView()) renderPage(); },
    focusSearch() { search.focus(); },
  };
}
