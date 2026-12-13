// Chat → the chat tree beside the conversation: Pinned chats, your own groups,
// then the rest by project. Each chat shows its state, agent, what it's doing
// now and live sub-agents; "⇠ from …" marks hand-offs. Pin a chat or file it
// in a group from its 📌 / ⋯ buttons or by dragging it onto a group. Folds to
// a slim rail.
import { element } from './dom.js';
import { agentTile, relativeTime } from './ui.js';
import { workingLabel } from './messages.js';
import { groupChats, liveSubagents } from '../core/chat-tree.js';

const FOLD_KEY = 'noai.chatTree';
const DRAG_TYPE = 'application/x-noai-chat';

export function initChatTree(container, {
  conversations, activeId, stateOf, runningMessage, agentLabel, open, newChat, onToggle = () => {},
  groups = () => [], onPin = () => {}, onMove = () => {}, onCreateGroup = () => null, onRenameGroup = () => {}, onDeleteGroup = () => {}, onRenameChat = () => {},
}) {
  let prefs = { hidden: false, folded: [] };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') }; } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem(FOLD_KEY, JSON.stringify(prefs)); } catch { /* not kept */ } };
  let query = '';
  // Naming a group in place: the tree doesn't redraw underneath the text field.
  let naming = null; // { groupId | null (new), chatId? } or { renameChat: chatId }
  let lastSignature = '';

  // Built once so typing in the search box never loses focus.
  const head = element('div', 'chat-tree-head');
  const title = element('strong', '', 'Chats');
  const addGroup = element('button', 'icon-button chat-tree-new-group');
  addGroup.type = 'button'; addGroup.title = 'New group'; addGroup.setAttribute('aria-label', 'New group');
  addGroup.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M12 11v5M9.5 13.5h5" /></svg>';
  addGroup.addEventListener('click', () => startNaming(null));
  const add = element('button', 'icon-button chat-tree-new', '+');
  add.type = 'button'; add.title = 'New chat'; add.setAttribute('aria-label', 'New chat');
  add.addEventListener('click', () => newChat());
  const fold = element('button', 'icon-button chat-tree-fold');
  fold.type = 'button';
  fold.addEventListener('click', () => setHidden(!prefs.hidden));
  head.append(title, addGroup, add, fold);
  const search = element('input', 'chat-tree-search');
  search.type = 'search'; search.placeholder = 'Search chats'; search.setAttribute('aria-label', 'Search chats');
  search.addEventListener('input', () => { query = search.value; draw(); });
  const list = element('nav', 'chat-tree-list');
  list.setAttribute('aria-label', 'Chats');
  container.replaceChildren(head, search, list);

  function setHidden(hidden) {
    prefs.hidden = hidden; save();
    draw(); onToggle(hidden);
  }

  // Whether a mouse button is down, so a redraw can wait for the click to finish.
  let pointerDown = false;
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  document.addEventListener('pointerup', () => { pointerDown = false; }, true);
  const afterPointer = run => {
    if (!pointerDown) { run(); return; }
    document.addEventListener('click', () => setTimeout(run), { once: true, capture: false });
    // No click follows (dragged away): run on the next pointer up.
    document.addEventListener('pointerup', () => setTimeout(run, 50), { once: true });
  };

  // ---- A small menu (⋯ on a chat or a group) ----
  let menu = null;
  function closeMenu() { menu?.remove(); menu = null; }
  document.addEventListener('pointerdown', event => { if (menu && !menu.contains(event.target)) closeMenu(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  function openMenu(anchor, items) {
    closeMenu();
    menu = element('div', 'chat-tree-menu');
    menu.setAttribute('role', 'menu');
    for (const item of items) {
      if (item === '-') { menu.append(element('div', 'chat-tree-menu-sep')); continue; }
      if (item.heading) { menu.append(element('div', 'chat-tree-menu-heading', item.heading)); continue; }
      const button = element('button', `chat-tree-menu-item${item.danger ? ' is-danger' : ''}${item.checked ? ' is-checked' : ''}`, item.label);
      button.type = 'button'; button.setAttribute('role', 'menuitem');
      button.addEventListener('click', () => { closeMenu(); item.run(); });
      menu.append(button);
    }
    document.body.append(menu);
    const box = anchor.getBoundingClientRect();
    const top = Math.min(box.bottom + 4, window.innerHeight - menu.offsetHeight - 8);
    menu.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    menu.querySelector('button')?.focus();
  }
  function chatMenu(anchor, chat) {
    const own = groups();
    openMenu(anchor, [
      { label: 'Rename…', run: () => startRenameChat(chat.id) },
      { label: chat.pinned ? 'Unpin' : 'Pin to the top', run: () => onPin(chat.id, !chat.pinned) },
      '-',
      { heading: 'Move to group' },
      ...own.map(group => ({ label: group.name, checked: chat.groupId === group.id, run: () => onMove(chat.id, group.id) })),
      { label: 'New group…', run: () => startNaming(null, chat.id) },
      ...(chat.groupId && own.some(group => group.id === chat.groupId) ? [{ label: 'Remove from group', run: () => onMove(chat.id, null) }] : []),
    ]);
  }
  function groupMenu(anchor, section) {
    openMenu(anchor, [
      { label: 'Rename group', run: () => startNaming(section.id) },
      { label: 'Delete group (keeps its chats)', danger: true, run: () => onDeleteGroup(section.id) },
    ]);
  }

  // ---- Naming a group (or renaming a chat) in place ----
  function startRenameChat(chatId) {
    naming = { renameChat: chatId };
    if (prefs.hidden) setHidden(false);
    draw(true);
  }
  function startNaming(groupId, chatId = null) {
    naming = { groupId, chatId };
    if (prefs.hidden) setHidden(false);
    draw(true);
  }
  function nameField(current = '') {
    const chat = !!naming?.renameChat;
    const field = element('input', 'chat-tree-name');
    field.type = 'text'; field.maxLength = chat ? 120 : 60; field.value = current;
    field.placeholder = chat ? 'Chat name' : 'Group name';
    field.setAttribute('aria-label', field.placeholder);
    let done = false;
    const finish = keep => {
      if (done) return; done = true;
      const name = field.value.replace(/\s+/g, ' ').trim();
      const { groupId, chatId, renameChat } = naming || {};
      naming = null;
      if (keep && name) {
        if (renameChat) { if (name !== current) onRenameChat(renameChat, name); }
        else if (groupId) onRenameGroup(groupId, name);
        else {
          const id = onCreateGroup(name);
          if (id && chatId) onMove(chatId, id);
        }
      }
      draw(true);
    };
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      event.stopPropagation();
    });
    // Clicking elsewhere saves the name, after that click has landed: redrawing
    // the tree under a pressed mouse button would swallow the click.
    field.addEventListener('blur', () => afterPointer(() => finish(true)));
    return field;
  }

  // ---- Rows ----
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
    row.addEventListener('dblclick', event => { event.preventDefault(); startRenameChat(chat.id); });
    row.addEventListener('contextmenu', event => { event.preventDefault(); chatMenu(row, chat); });
    // Drag onto a group (or Pinned) to file it there.
    row.draggable = true;
    row.addEventListener('dragstart', event => {
      event.dataTransfer.setData(DRAG_TYPE, chat.id);
      event.dataTransfer.effectAllowed = 'move';
      row.classList.add('is-dragging');
    });
    row.addEventListener('dragend', () => row.classList.remove('is-dragging'));

    const actions = element('span', 'chat-tree-actions');
    const pin = element('button', `chat-tree-action chat-tree-pin${chat.pinned ? ' is-on' : ''}`);
    pin.type = 'button';
    pin.title = chat.pinned ? 'Unpin' : 'Pin to the top';
    pin.setAttribute('aria-label', `${pin.title}: ${chat.title || 'Untitled chat'}`);
    pin.setAttribute('aria-pressed', String(!!chat.pinned));
    pin.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 6 3 3v1H7v-1l3-3zM12 14v6" /></svg>';
    pin.addEventListener('click', event => { event.stopPropagation(); onPin(chat.id, !chat.pinned); });
    const more = element('button', 'chat-tree-action chat-tree-more', '⋯');
    more.type = 'button';
    more.title = 'Pin or move to a group';
    more.setAttribute('aria-label', `More for ${chat.title || 'Untitled chat'}`);
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', event => { event.stopPropagation(); chatMenu(more, chat); });
    actions.append(pin, more);

    const node = element('div', 'chat-tree-chat');
    const line = element('div', 'chat-tree-line');
    if (naming?.renameChat === chat.id) {
      line.classList.add('is-renaming');
      line.append(element('span', `chat-tree-dot${state === 'working' ? ' is-working' : ''}`), nameField(chat.title || ''));
    } else line.append(row, actions);
    node.append(line);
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

  function acceptDrops(target, section) {
    if (section.kind === 'project') return;
    target.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      target.classList.add('is-drop-target');
    });
    target.addEventListener('dragleave', event => { if (!target.contains(event.relatedTarget)) target.classList.remove('is-drop-target'); });
    target.addEventListener('drop', event => {
      const chatId = event.dataTransfer.getData(DRAG_TYPE);
      target.classList.remove('is-drop-target');
      if (!chatId) return;
      event.preventDefault();
      if (section.kind === 'pinned') onPin(chatId, true);
      else { onPin(chatId, false); onMove(chatId, section.id); }
    });
  }

  function draw(force = false) {
    if (naming && !force) return;
    container.classList.toggle('is-hidden', prefs.hidden);
    fold.textContent = prefs.hidden ? '›' : '‹';
    fold.title = prefs.hidden ? 'Show the chat tree' : 'Hide the chat tree';
    fold.setAttribute('aria-label', fold.title);
    fold.setAttribute('aria-expanded', String(!prefs.hidden));
    if (prefs.hidden) { list.replaceChildren(); return; }
    const current = activeId();
    const sections = groupChats(conversations(), { query, agentLabel, groups: groups() });
    // Rebuild only when something shown changed: a rebuild under the pointer
    // swallows the click in progress (and the tree is drawn on every app update).
    const signature = JSON.stringify([current, query, prefs.folded, naming, sections.map(section => [section.key, section.name, section.chats.map(chat => {
      const state = stateOf(chat.id);
      const reply = state ? runningMessage(chat.id) : null;
      return [chat.id, chat.title, chat.harness, chat.pinned, chat.groupId, chat.updatedAt, state, reply ? workingLabel(reply) : '', liveSubagents(reply).map(sub => [sub.description, sub.done]), (chat.links || []).length];
    })])]);
    if (!force && signature === lastSignature && list.childElementCount) return;
    lastSignature = signature;
    const nodes = [];
    if (naming && !naming.groupId) {
      const row = element('div', 'chat-tree-project chat-tree-naming');
      row.append(element('span', 'chat-tree-caret', '▾'), nameField(''));
      nodes.push(row);
    }
    for (const section of sections) {
      const folded = prefs.folded.includes(section.key) && !query;
      const node = element('section', `chat-tree-project is-${section.kind}${folded ? ' is-folded' : ''}`);
      const header = element('div', 'chat-tree-project-line');
      if (naming?.groupId && naming.groupId === section.id) {
        header.append(element('span', 'chat-tree-caret', '▾'), nameField(section.name));
      } else {
        const toggle = element('button', 'chat-tree-project-head');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', String(!folded));
        const busy = section.chats.filter(chat => stateOf(chat.id)).length;
        const icon = section.kind === 'pinned' ? '📌' : section.kind === 'group' ? '▣' : '';
        toggle.append(element('span', 'chat-tree-caret', folded ? '▸' : '▾'), ...(icon ? [element('span', 'chat-tree-kind', icon)] : []), element('span', 'chat-tree-project-name', section.name), element('span', 'chat-tree-count', busy ? `${busy} working · ${section.chats.length}` : String(section.chats.length)));
        toggle.title = section.kind === 'pinned' ? 'Pinned chats' : section.kind === 'group' ? `Your group “${section.name}”` : section.key === 'automatic' ? 'Chats without a chosen project: each has its own folder in ~/.noai' : section.key || 'Chats without a project folder';
        toggle.addEventListener('click', () => {
          prefs.folded = folded ? prefs.folded.filter(key => key !== section.key) : [...prefs.folded, section.key];
          save(); draw();
        });
        header.append(toggle);
        if (section.kind === 'group') {
          const more = element('button', 'chat-tree-action chat-tree-group-more', '⋯');
          more.type = 'button'; more.title = 'Rename or delete this group';
          more.setAttribute('aria-label', `More for group ${section.name}`);
          more.setAttribute('aria-haspopup', 'menu');
          more.addEventListener('click', event => { event.stopPropagation(); groupMenu(more, section); });
          toggle.addEventListener('contextmenu', event => { event.preventDefault(); groupMenu(more, section); });
          header.append(more);
        }
      }
      node.append(header);
      acceptDrops(node, section);
      if (!folded) {
        const kids = element('div', 'chat-tree-chats');
        if (section.chats.length) kids.append(...section.chats.map(chat => chatRow(chat, current)));
        else if (section.kind === 'group') kids.append(element('p', 'chat-tree-drop-hint', 'Drag chats here, or use ⋯ on a chat.'));
        node.append(kids);
      }
      nodes.push(node);
    }
    list.replaceChildren(...(nodes.length ? nodes : [element('p', 'chat-tree-empty', query ? 'No chats match.' : 'Your chats appear here, grouped by project.')]));
    // A group being named takes the keyboard straight away.
    const field = list.querySelector('.chat-tree-name');
    if (field && document.activeElement !== field) { field.focus(); field.select(); }
  }

  draw();
  return { render: () => draw(), isHidden: () => prefs.hidden, setHidden };
}
