// Chat → the chat tree beside the conversation: Pinned chats, your own groups,
// then the rest by project. Each chat shows its state, agent, what it's doing
// now and live sub-agents; "⇠ from …" marks hand-offs. Pin a chat or file it
// in a group from its 📌 / ⋯ buttons or by dragging it onto a group; ⋯ also
// renames or deletes it. ⌘/Ctrl-click and Shift-click select several chats:
// a bar then moves, pins or deletes them all, and dragging one drags them all.
// Folds to a slim rail.
import { element } from './dom.js';
import { agentTile, relativeTime } from './ui.js';
import { workingLabel } from './messages.js';
import { groupChats, liveSubagents, placeChats, isAutomaticWorkspace } from '../core/chat-tree.js';

const FOLD_KEY = 'noai.chatTree';
const DRAG_TYPE = 'application/x-noai-chat';

export function initChatTree(container, {
  conversations, activeId, stateOf, runningMessage, agentLabel, open, newChat, onToggle = () => {},
  groups = () => [], onPin = () => {}, onMove = () => {}, onCreateGroup = () => null, onRenameGroup = () => {}, onDeleteGroup = () => {}, onRenameChat = () => {}, onDeleteChat = null, onDeleteChats = null,
}) {
  let prefs = { hidden: false, folded: [] };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') }; } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem(FOLD_KEY, JSON.stringify(prefs)); } catch { /* not kept */ } };
  let dragging = null; // the chats being dragged (several when they're selected)
  // Chats picked with ⌘/Ctrl-click or Shift-click; `anchor` is where a Shift range starts.
  let selected = new Set(), anchor = null;
  let marker = null;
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
  // The bar for selected chats: count, Move, Pin, Delete, Clear.
  const bar = element('div', 'chat-tree-selection');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Selected chats');
  bar.hidden = true;
  container.replaceChildren(head, search, bar, list);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && selected.size && !document.querySelector('dialog[open]') && !menu) clearSelection();
  });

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
      if (item.disabled) { button.disabled = true; if (item.hint) button.title = item.hint; }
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
    if (selected.size > 1 && selected.has(chat.id)) { bulkMenu(anchor); return; }
    const own = groups();
    openMenu(anchor, [
      { label: 'Rename…', run: () => startRenameChat(chat.id) },
      { label: 'Select', run: () => toggleSelect(chat.id) },
      { label: chat.pinned ? 'Unpin' : 'Pin to the top', run: () => onPin(chat.id, !chat.pinned) },
      '-',
      { heading: 'Move to group' },
      ...own.map(group => ({ label: group.name, checked: chat.groupId === group.id, run: () => onMove(chat.id, group.id) })),
      { label: 'New group…', run: () => startNaming(null, [chat.id]) },
      ...(chat.groupId && own.some(group => group.id === chat.groupId) ? [{ label: 'Remove from group', run: () => onMove(chat.id, null) }] : []),
      ...(onDeleteChat ? ['-', { label: 'Delete chat…', danger: true, disabled: !!stateOf(chat.id), hint: 'Stop the chat before deleting it', run: () => onDeleteChat(chat.id) }] : []),
    ]);
  }
  // ---- Several chats at once ----
  const chosen = () => order().filter(id => selected.has(id)).map(id => conversations().find(chat => chat.id === id)).filter(Boolean);
  // Chats as they're shown, top to bottom (a Shift range follows this).
  const order = () => [...list.querySelectorAll('.chat-tree-chat')].map(node => node.dataset.chatId);
  function clearSelection() { selected = new Set(); anchor = null; draw(true); }
  function toggleSelect(id) {
    // The open chat counts as picked when you start, as in Finder.
    const current = activeId();
    if (!selected.size && current && current !== id && order().includes(current)) selected.add(current);
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    anchor = id;
    draw(true);
  }
  function selectRange(id) {
    const ids = order();
    const from = ids.indexOf(anchor || activeId()), to = ids.indexOf(id);
    if (from < 0 || to < 0) { toggleSelect(id); return; }
    selected = new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
    draw(true);
  }
  function bulkItems() {
    const chats = chosen(), own = groups();
    const ids = chats.map(chat => chat.id);
    const allPinned = chats.every(chat => chat.pinned);
    const idle = chats.filter(chat => !stateOf(chat.id));
    return [
      { label: allPinned ? 'Unpin' : 'Pin to the top', run: () => chats.forEach(chat => { if (!!chat.pinned === allPinned) onPin(chat.id, !allPinned); }) },
      '-',
      { heading: 'Move to group' },
      ...own.map(group => ({ label: group.name, checked: chats.every(chat => chat.groupId === group.id), run: () => ids.forEach(id => onMove(id, group.id)) })),
      { label: 'New group…', run: () => startNaming(null, ids) },
      ...(chats.some(chat => chat.groupId && own.some(group => group.id === chat.groupId)) ? [{ label: 'Remove from group', run: () => ids.forEach(id => onMove(id, null)) }] : []),
      ...(onDeleteChats ? ['-', { label: `Delete ${idle.length === 1 ? 'chat' : `${idle.length} chats`}…`, danger: true, disabled: !idle.length, hint: 'Stop the chats before deleting them', run: () => onDeleteChats(idle.map(chat => chat.id)) }] : []),
    ];
  }
  function bulkMenu(anchorNode) { openMenu(anchorNode, bulkItems()); }
  function drawBar() {
    const chats = chosen();
    bar.hidden = chats.length < 1;
    if (bar.hidden) { bar.replaceChildren(); return; }
    const make = (text, label, run, className = '') => {
      const button = element('button', `chat-tree-selection-button${className}`, text);
      button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
      button.addEventListener('click', event => { event.stopPropagation(); run(button); });
      return button;
    };
    const idle = chats.filter(chat => !stateOf(chat.id));
    const remove = make('Delete', `Delete ${idle.length} selected chat${idle.length === 1 ? '' : 's'}`, () => onDeleteChats?.(idle.map(chat => chat.id)), ' is-danger');
    remove.disabled = !idle.length || !onDeleteChats;
    bar.replaceChildren(
      element('span', 'chat-tree-selection-count', `${chats.length} selected`),
      make('Move ▾', 'Move or pin the selected chats', button => bulkMenu(button)),
      remove,
      make('✕', 'Clear the selection (Esc)', clearSelection, ' is-clear'),
    );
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
  function startNaming(groupId, chatIds = null) {
    naming = { groupId, chatIds };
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
      const { groupId, chatIds, renameChat } = naming || {};
      naming = null;
      if (keep && name) {
        if (renameChat) { if (name !== current) onRenameChat(renameChat, name); }
        else if (groupId) onRenameGroup(groupId, name);
        else {
          const id = onCreateGroup(name);
          if (id && chatIds) chatIds.forEach(chatId => onMove(chatId, id));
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
    const picked = selected.has(chat.id);
    const row = element('button', `chat-tree-row${chat.id === current ? ' is-active' : ''}${picked ? ' is-selected' : ''}`);
    row.type = 'button';
    if (selected.size) row.setAttribute('aria-pressed', String(picked));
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
    row.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey) { toggleSelect(chat.id); return; }
      if (event.shiftKey) { selectRange(chat.id); return; }
      const had = selected.size;
      selected = new Set();
      anchor = chat.id;
      open(chat.id);
      if (had) draw(true);
    });
    row.addEventListener('dblclick', event => { event.preventDefault(); startRenameChat(chat.id); });
    row.addEventListener('contextmenu', event => { event.preventDefault(); chatMenu(row, chat); });
    row.querySelectorAll('img').forEach(image => { image.draggable = false; });
    row.draggable = true;
    row.addEventListener('dragstart', event => {
      pointerDown = false;
      // Dragging a selected chat drags every selected one.
      dragging = selected.has(chat.id) && selected.size > 1 ? chosen() : [chat];
      event.dataTransfer.setData(DRAG_TYPE, dragging.map(item => item.id).join(','));
      event.dataTransfer.effectAllowed = 'move';
      for (const item of dragging) list.querySelector(`.chat-tree-chat[data-chat-id="${CSS.escape(item.id)}"] .chat-tree-row`)?.classList.add('is-dragging');
      if (dragging.length > 1) {
        const ghost = element('div', 'chat-tree-drag-count', `${dragging.length} chats`);
        document.body.append(ghost);
        event.dataTransfer.setDragImage(ghost, 12, 12);
        setTimeout(() => ghost.remove());
      }
    });
    row.addEventListener('dragend', () => {
      list.querySelectorAll('.chat-tree-row.is-dragging').forEach(node => node.classList.remove('is-dragging'));
      dragging = null;
      clearMarker();
      draw();
    });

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
    node.dataset.chatId = chat.id;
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

  function clearMarker() {
    marker?.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-target');
    marker = null;
  }

  function acceptDrops(target, section) {
    function placement(event) {
      if (!dragging) return null;
      // Project sections reflect working directories, never change one on drop.
      const project = chat => (isAutomaticWorkspace(chat.projectPath) ? 'automatic' : chat.projectPath || '');
      if (section.kind === 'project' && dragging.some(chat => project(chat) !== section.key)) return null;
      const item = event.target.closest('.chat-tree-chat');
      const rect = item?.getBoundingClientRect();
      return { item, after: !!rect && event.clientY >= rect.top + rect.height / 2 };
    }
    target.addEventListener('dragover', event => {
      const slot = placement(event);
      if (!slot) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      clearMarker();
      marker = slot.item || target;
      marker.classList.add(!slot.item ? 'is-drop-target' : slot.after ? 'is-drop-after' : 'is-drop-before');
    });
    target.addEventListener('dragleave', event => {
      if (!target.contains(event.relatedTarget) && target.contains(marker)) clearMarker();
    });
    target.addEventListener('drop', event => {
      const slot = placement(event);
      if (!slot) return;
      event.preventDefault();
      clearMarker();
      const chats = dragging;
      const target = slot.item?.dataset.chatId;
      if (chats.length === 1 && target === chats[0].id) return;
      // Use the full section so a filtered drag preserves hidden chats.
      const full = groupChats(conversations(), { groups: groups(), orders: prefs.orders })
        .find(item => item.key === section.key);
      if (!full) return;
      const ids = full.chats.map(item => item.id);
      prefs.orders = { ...prefs.orders, [section.key]: placeChats(ids, chats.map(chat => chat.id), target, slot.after) };
      save();
      for (const chat of chats) {
        if (section.kind === 'pinned') {
          if (!chat.pinned) onPin(chat.id, true);
        } else {
          if (chat.pinned) onPin(chat.id, false);
          if ((chat.groupId || null) !== (section.id || null)) onMove(chat.id, section.id || null);
        }
      }
    });
  }

  function draw(force = false) {
    if (dragging || (naming && !force)) return;
    container.classList.toggle('is-hidden', prefs.hidden);
    fold.textContent = prefs.hidden ? '›' : '‹';
    fold.title = prefs.hidden ? 'Show the chat tree' : 'Hide the chat tree';
    fold.setAttribute('aria-label', fold.title);
    fold.setAttribute('aria-expanded', String(!prefs.hidden));
    if (prefs.hidden) { list.replaceChildren(); bar.hidden = true; return; }
    const current = activeId();
    // Deleted chats drop out of the selection.
    const existing = new Set(conversations().map(chat => chat.id));
    for (const id of selected) if (!existing.has(id)) selected.delete(id);
    const sections = groupChats(conversations(), { query, agentLabel, groups: groups(), orders: prefs.orders });
    // Rebuild only when something shown changed: a rebuild under the pointer
    // swallows the click in progress (and the tree is drawn on every app update).
    const signature = JSON.stringify([current, query, prefs.folded, naming, [...selected], sections.map(section => [section.key, section.name, section.chats.map(chat => {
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
    drawBar();
  }

  draw();
  return { render: () => draw(), isHidden: () => prefs.hidden, setHidden, selected: () => [...selected], clearSelection };
}
