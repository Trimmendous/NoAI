// Chat composer › typing "/" offers the agent's own slash commands, as its CLI
// does. Nothing is hard-coded: the list comes from the CLI itself
// (`get_agent_commands`, see harness/commands.rs) and from what an agent
// reports during a chat, so new, renamed and custom commands (and skills) show
// up as the agent has them. ↑/↓ choose, Tab or Enter fills it in, Esc closes.
import { element } from './dom.js';

const STORE_KEY = 'noai.agentCommands';
// Claude Code answers without saving anything, so ask again often; agents
// whose answer leaves an empty session are asked at most once a day.
const FRESH = { quick: 5 * 60_000, slow: 24 * 3600_000 };
const SHOWN = 50;

/** The "/word" being typed at the very start of the message, or null. */
export function commandQuery(value, caret) {
  const before = String(value || '').slice(0, caret ?? String(value || '').length);
  const match = before.match(/^\/([^\s/]*(?: [^\s/]*)?)$/);
  // "memory show" style sub-commands are one name with a space.
  return match ? match[1] : null;
}

/** Commands matching `query`: names (and aliases) that start with it first, then ones that contain it. */
export function matchCommands(commands, query) {
  const q = String(query || '').toLowerCase();
  const scored = [];
  for (const command of commands || []) {
    const names = [command.name, ...(command.aliases || [])].map(name => name.toLowerCase());
    const rank = !q ? 0 : names.some(name => name.startsWith(q)) ? (names[0] === q ? -1 : 0) : names.some(name => name.includes(q)) ? 1 : q.length >= 3 && command.description?.toLowerCase().includes(q) ? 2 : null;
    if (rank !== null) scored.push([rank, command]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).map(([, command]) => command);
}

export function initSlashCommands({ input, host, context, fetchCommands }) {
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { cache = {}; }
  const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(cache)); } catch { /* not kept */ } };
  const loading = new Map();
  const menu = element('div', 'slash-menu');
  menu.id = 'slash-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Agent commands');
  menu.hidden = true;
  host.append(menu);
  input.setAttribute('aria-controls', menu.id);
  input.setAttribute('aria-autocomplete', 'list');
  let items = [], active = 0, open = false, dismissed = null;

  const keyOf = (harness, project) => `${harness}\n${project || ''}`;
  /** Cached commands for the agent: the project's own list, else the agent's general one. */
  function cached(harness, project) {
    return cache[keyOf(harness, project)] || cache[keyOf(harness, '')] || null;
  }
  async function load(harness, project) {
    const key = keyOf(harness, project);
    const entry = cached(harness, project);
    const age = entry ? Date.now() - entry.at : Infinity;
    if (entry && age < (entry.askingOnly ? FRESH.slow : FRESH.quick)) return;
    if (loading.has(key)) return loading.get(key);
    const task = (async () => {
      try {
        const answer = await fetchCommands(harness, project);
        cache[key] = answer ? { at: Date.now(), commands: answer.commands || [], askingOnly: !!answer.askingOnly } : { at: Date.now(), commands: null };
        save();
      } catch (error) {
        // Keep what we had; say why only if there's nothing to show.
        if (!entry) cache[key] = { at: Date.now() - FRESH.quick + 30_000, commands: [], error: String(error?.message || error) };
      } finally { loading.delete(key); if (open || commandQuery(input.value, input.selectionStart) !== null) update(); }
    })();
    loading.set(key, task);
    return task;
  }

  function close() {
    open = false;
    menu.hidden = true;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'false');
  }

  function choose(command) {
    if (!command) return;
    const rest = input.value.slice(input.selectionStart).replace(/^\S*/, '');
    input.value = `/${command.name} ${rest.trimStart()}`;
    const caret = command.name.length + 2;
    input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    dismissed = input.value;
    close();
    input.focus();
  }

  function draw(note) {
    menu.replaceChildren();
    if (note) menu.append(element('p', 'slash-menu-note', note));
    items.slice(0, SHOWN).forEach((command, index) => {
      const option = element('div', `slash-menu-item${index === active ? ' is-active' : ''}`);
      option.id = `slash-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === active));
      const top = element('span', 'slash-menu-name', `/${command.name}`);
      if (command.hint) top.append(element('span', 'slash-menu-hint', ` ${command.hint}`));
      option.append(top);
      if (command.description) option.append(element('span', 'slash-menu-description', command.description));
      if (command.aliases?.length) option.title = `Also: ${command.aliases.map(alias => `/${alias}`).join(', ')}`;
      // mousedown keeps the focus (and caret) in the message field.
      option.addEventListener('mousedown', event => { event.preventDefault(); choose(command); });
      menu.append(option);
    });
    if (items.length) {
      input.setAttribute('aria-activedescendant', `slash-option-${active}`);
      menu.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
    }
  }

  function update() {
    const query = commandQuery(input.value, input.selectionStart);
    const ctx = context();
    if (query === null || !ctx?.harness || input.value === dismissed) { close(); return; }
    const entry = cached(ctx.harness, ctx.project);
    if (!entry || Date.now() - entry.at > (entry.askingOnly ? FRESH.slow : FRESH.quick)) void load(ctx.harness, ctx.project);
    if (entry?.commands === null) { close(); return; } // this agent can't list its commands
    items = matchCommands(entry?.commands || [], query);
    // Past the command name you're typing its arguments: only "memory show" style names continue.
    if (query.includes(' ') && !items.length) { close(); return; }
    active = Math.min(active, Math.max(0, items.length - 1));
    const note = !entry ? `Asking ${ctx.label} for its commands…`
      : entry.error && !items.length ? `Couldn’t list ${ctx.label}’s commands: ${entry.error}`
        : !items.length ? `No ${ctx.label} command matches “/${query}”. It will be sent as written.`
          : entry.askingOnly && ctx.bypass ? `${ctx.label} runs these only when the chat asks before acting. With permissions bypassed they go to the model as text.` : '';
    open = true;
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    draw(note);
  }

  input.addEventListener('input', () => { if (input.value !== dismissed) dismissed = null; active = 0; update(); });
  input.addEventListener('click', update);
  input.addEventListener('blur', () => setTimeout(close, 100));
  // Capture: runs before the composer's own Enter-to-send.
  input.addEventListener('keydown', event => {
    if (!open || !items.length) {
      if (open && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); dismissed = input.value; close(); }
      return;
    }
    const shown = Math.min(items.length, SHOWN);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      active = (active + (event.key === 'ArrowDown' ? 1 : shown - 1)) % shown;
      draw(menu.querySelector('.slash-menu-note')?.textContent);
    } else if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey && !event.isComposing) {
      // A fully typed command with Enter sends it, as in the CLI.
      const typed = commandQuery(input.value, input.selectionStart);
      if (event.key === 'Enter' && typed && items[active]?.name.toLowerCase() === typed.toLowerCase()) { close(); return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      choose(items[active]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      dismissed = input.value;
      close();
    }
  }, true);

  return {
    /** A list the agent reported during a chat (ACP `available_commands_update`). */
    remember(harness, project, commands) {
      if (!harness || !Array.isArray(commands)) return;
      const previous = cache[keyOf(harness, project)] || cache[keyOf(harness, '')];
      cache[keyOf(harness, project)] = { at: Date.now(), commands, askingOnly: previous?.askingOnly ?? true };
      save();
      if (open) update();
    },
    /** Fetch ahead of time, so the first "/" has the list (no-op when fresh). */
    warm() { const ctx = context(); if (ctx?.harness) void load(ctx.harness, ctx.project); },
    close,
  };
}
