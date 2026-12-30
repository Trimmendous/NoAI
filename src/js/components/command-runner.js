import { element, basename } from './dom.js';
import { icon } from './ui.js';
import { codeSource } from './markdown.js';
import { shellCommand, commandProblem, commandRisks, shareOutput } from '../core/run-command.js';
import { createTerminalText } from '../core/terminal-text.js';

// Run on a chat's shell blocks: the command runs in a terminal of its own, only
// after a click, and its output opens under the block. Output lives in this
// window's memory: it survives switching chats, not quitting, and is never saved
// or sent to the agent; "Add to message" only puts it in the message box.

let api = null;
const sessions = new Map(), byId = new Map();

/**
 * Turns Run on. `bridge`: canRunCommands, runCommand, typeIntoCommand, stopCommand, listenCommands and
 * addToMessage(chatId, write), where `write(draft)` returns the new draft. */
export async function initCommandRunner(bridge, onReady = () => {}) {
  try {
    if (await bridge.canRunCommands() !== true) return;
    await bridge.listenCommands(update => byId.get(update?.id)?.receive(update));
  } catch { return; }
  api = bridge;
  onReady();
}

function createSession(command, folder) {
  const views = new Set();
  const session = {
    command, folder, state: 'idle', id: '', output: createTerminalText(), secret: false, code: null, error: '', open: true, asking: false, startedAt: 0, took: 0, views,
    changed() {
      // Views from a reply that has been drawn again are gone from the page.
      for (const view of views) { if (view.seen && !view.root.isConnected) views.delete(view); else view.draw(); }
    },
    receive(update) {
      if (update.kind === 'output') session.output.write(String(update.text || ''));
      else if (update.kind === 'secret') { session.secret = !!update.on; if (session.secret) session.open = true; }
      else if (update.kind === 'exit') session.finish(update.stopped ? 'stopped' : update.code === 0 ? 'done' : 'failed', update.code);
      queueDraw(session);
    },
    finish(state, code = null) {
      byId.delete(session.id);
      Object.assign(session, { state, code, secret: false, took: Date.now() - session.startedAt });
    },
    async run() {
      if (session.state === 'running') return;
      const id = crypto.randomUUID();
      Object.assign(session, { state: 'running', id, output: createTerminalText(), secret: false, code: null, error: '', open: true, asking: false, startedAt: Date.now() });
      byId.set(id, session);
      session.changed();
      try { await api.runCommand({ id, script: command.script, shell: command.shell, folder: folder || null }); }
      catch (error) { session.error = String(error?.message || error); session.finish('failed'); session.changed(); }
    },
    async stop() { try { await api.stopCommand(session.id); } catch { /* it ended first */ } },
  };
  return session;
}

const waiting = new Set();
function queueDraw(session) {
  if (!waiting.size) setTimeout(() => { const all = [...waiting]; waiting.clear(); all.forEach(item => item.changed()); }, 50);
  waiting.add(session);
}

const button = (label, onClick, className = 'text-button') => {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
};
const seconds = ms => ms < 950 ? 'under a second' : ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round(ms % 60000 / 1000)}s`;
function stateText(session) {
  if (session.state === 'running') return session.secret ? 'Waiting for a password' : 'Running';
  if (session.state === 'done') return `Finished in ${seconds(session.took)}`;
  if (session.state === 'stopped') return 'Stopped';
  return session.error ? 'Couldn’t start' : session.code == null ? 'Ended unexpectedly' : `Failed (exit code ${session.code})`;
}

function mount(block, session, chatId) {
  const place = session.folder ? basename(session.folder) : 'your home folder';
  const header = block.querySelector('.code-header'), copy = header.lastElementChild;
  const run = button('Run', () => {
    if (session.state === 'running') return void session.stop();
    const problem = commandProblem(session.command.script), risks = commandRisks(session.command.script);
    if (!problem && !risks.length) return void session.run();
    session.asking = true; session.changed();
    root.querySelector('.command-ask button')?.focus();
  }, 'text-button code-run');
  header.insertBefore(run, copy);

  const root = element('div', 'command-panel');
  const ask = element('div', 'command-ask');
  ask.setAttribute('role', 'group');
  const bar = element('div', 'command-bar');
  const state = element('span', 'command-state');
  state.setAttribute('role', 'status');
  const where = element('span', 'command-where', `in ${place}`);
  where.title = session.folder || 'Your home folder';
  const toggle = button('Hide output', () => { session.open = !session.open; session.changed(); });
  const copyOutput = button('Copy output', async () => {
    try { await navigator.clipboard.writeText(session.output.text.trim()); copyOutput.textContent = 'Copied'; }
    catch { copyOutput.textContent = 'Copy unavailable'; }
    setTimeout(() => { copyOutput.textContent = 'Copy output'; }, 1500);
  });
  const share = button('Add to message', () => {
    const { command, state, code, output } = session;
    api.addToMessage(chatId, draft => shareOutput({ ...command, state, code, output: output.text }, draft));
  });
  share.title = 'Put the command and its output in your message, so you can ask about it. Nothing is sent until you send it.';
  const close = button('Close', () => { session.state = 'idle'; session.changed(); run.focus(); });
  bar.append(state, where, toggle, copyOutput, share, close);
  const output = element('pre', 'command-output');
  output.tabIndex = 0;
  output.setAttribute('aria-label', 'Command output');
  const form = element('form', 'command-input');
  const input = element('input', 'text-field');
  Object.assign(input, { type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 1000 });
  const send = element('button', 'secondary-button', 'Send');
  send.type = 'submit';
  // The eye shows what you typed at a password prompt; every new prompt starts hidden.
  const field = element('div', 'command-field');
  const eye = button('', () => {
    const { selectionStart, selectionEnd } = input;
    mask(input.type === 'text');
    input.focus({ preventScroll: true });
    input.setSelectionRange(selectionStart, selectionEnd);
  }, 'command-eye');
  // Pressing it leaves the keyboard in the field.
  eye.addEventListener('pointerdown', event => event.preventDefault());
  function mask(hidden) {
    input.type = hidden ? 'password' : 'text';
    eye.replaceChildren(icon(hidden ? 'eye' : 'eye-off'));
    eye.title = hidden ? 'Show password' : 'Hide password';
    eye.setAttribute('aria-label', eye.title);
  }
  field.append(input, eye);
  form.append(field, send);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const text = input.value;
    input.value = '';
    if (session.secret) mask(true);
    try { await api.typeIntoCommand(session.id, text); }
    catch (error) { session.output.write(`\n${String(error?.message || error)}\n`); session.changed(); }
  });
  root.append(ask, bar, output, form);
  block.append(root);

  let shown = null, wasSecret = false;
  const view = { root, seen: false, draw() {
    view.seen ||= root.isConnected;
    const running = session.state === 'running', idle = session.state === 'idle';
    run.textContent = running ? 'Stop' : idle ? 'Run' : 'Run again';
    run.title = running ? 'Stop this command' : `Run this in ${session.folder || 'your home folder'}`;
    root.hidden = idle && !session.asking;
    ask.hidden = !session.asking;
    if (session.asking && !ask.childElementCount) {
      const problem = commandProblem(session.command.script), risks = commandRisks(session.command.script);
      const cancel = button('Cancel', () => { session.asking = false; session.changed(); run.focus(); }, 'secondary-button');
      ask.append(element('p', '', problem || `This ${new Intl.ListFormat('en', { type: 'conjunction' }).format(risks)}. Run it in ${place}?`), cancel);
      if (!problem) ask.append(button('Run anyway', () => void session.run(), 'secondary-button command-confirm'));
    } else if (!session.asking) ask.replaceChildren();
    bar.hidden = idle;
    root.dataset.state = session.state;
    if (state.textContent !== stateText(session)) state.textContent = stateText(session);
    close.hidden = running;
    const text = (session.error || session.output.text).trimEnd();
    toggle.hidden = !text && !running;
    toggle.textContent = session.open ? 'Hide output' : 'Show output';
    toggle.setAttribute('aria-expanded', String(session.open));
    copyOutput.hidden = !text || !session.open;
    share.hidden = !!session.error || session.secret || (running && !text);
    output.hidden = idle || !session.open;
    if (!output.hidden && shown !== text) {
      const following = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
      output.textContent = text || (running ? '' : 'No output.');
      shown = text;
      if (following) output.scrollTop = output.scrollHeight;
    }
    if (!running && !text) output.textContent = 'No output.';
    form.hidden = !running || !session.open;
    if (session.secret !== wasSecret) {
      // A half-typed line never turns from hidden to readable, or into a password.
      input.value = '';
      wasSecret = session.secret;
      mask(wasSecret);
      if (wasSecret) input.focus({ preventScroll: true });
    }
    eye.hidden = !session.secret;
    input.placeholder = session.secret ? 'Password' : 'Type a reply, if it asks';
    input.setAttribute('aria-label', session.secret ? 'Password for this command' : 'Reply to this command');
  } };
  session.views.add(view);
  view.draw();
  queueMicrotask(() => { view.seen = root.isConnected; });
}

/** Adds Run to the finished shell blocks of a reply. `chatId` and `messageId` name the reply. */
export function addRunButtons(container, chatId, messageId, folder) {
  if (!api) return;
  [...container.querySelectorAll('.message-markdown .code-block')].forEach((block, index) => {
    const source = codeSource.get(block);
    const command = source?.closed && shellCommand(source.language, source.code, source.guessed);
    if (!command?.script) return;
    const name = JSON.stringify([chatId, messageId, index, folder || '', command.script]);
    if (!sessions.has(name)) sessions.set(name, createSession(command, folder || ''));
    mount(block, sessions.get(name), chatId);
  });
}
