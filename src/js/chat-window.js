import { initPageFind } from './components/page-find.js';
// A chat torn off into its own window. It owns nothing: the main Noai
// window sends it the chat (`noai:chat-window-sync`) and does whatever is
// asked here (`noai:chat-window-action`: ready, send, stop, dock).
import { createMessageRenderer, setApprovalHandler } from './components/messages.js';
import { renderContextMeter, openContextMenu } from './components/context-meter.js';
import { autoGrow, fitTextarea } from './components/autogrow.js';
import { attachScrollJump } from './components/scroll-jump.js';
import { setLinkHandler } from './components/markdown.js';
import { applyTheme } from './core/theme.js';
import { applyAccessibility } from './core/accessibility.js';
import { initMatrixRain } from './components/matrix-rain.js';
import { openWebLink } from './services/bridge.js';

const $ = selector => document.querySelector(selector);
initPageFind($('.chat-window'));
const id = new URLSearchParams(location.search).get('id') || '';
const tauri = window.__TAURI__;
const renderMessages = createMessageRenderer($('#chat-window-messages'));
let chat = null;
let renamingTitle = false;

const send = (action, extra = {}) => tauri?.event?.emitTo('main', 'noai:chat-window-action', { id, action, ...extra });

function render() {
  document.title = chat ? `${chat.title} · Noai` : 'Noai chat';
  if (!renamingTitle) $('#chat-window-title').textContent = chat?.title || 'Chat not found';
  $('#chat-window-meta').textContent = chat ? [chat.agent, chat.model, chat.project].filter(Boolean).join(' · ') : '';
  renderMessages(chat ? { id: chat.id, harness: chat.harness, agentLabel: chat.agent, messages: chat.messages } : null);
  renderContextMeter($('#chat-window-context'), chat?.context, chat?.resumeId);
  $('#chat-window-stop').hidden = !chat?.running;
  // While the agent works, sending queues the message in the main window.
  $('#chat-window-send').disabled = !chat || !$('#chat-window-input').value.trim();
  $('#chat-window-send').title = chat?.running ? 'Queue message — sent when the agent finishes' : 'Send message';
  $('#chat-window-status').textContent = !chat ? 'This chat is no longer in Noai.' : [chat.status, chat.queued ? `${chat.queued} queued` : ''].filter(Boolean).join(' · ');
}

applyTheme();
applyAccessibility();
initMatrixRain($('#matrix-rain'));
setLinkHandler(openWebLink);
// The main window saves appearance changes; follow them here too.
addEventListener('storage', event => {
  if (event.key === 'noai.appearance') applyTheme();
  if (event.key === 'noai.accessibility') applyAccessibility();
});

if (!/^[\w-]{1,64}$/.test(id) || !tauri) {
  render();
} else {
  await tauri.event.listen('noai:chat-window-sync', event => {
    if (event.payload?.id !== id) return;
    chat = event.payload.chat;
    render();
  });
  send('ready');
}

attachScrollJump($('#chat-window-messages'), { host: document.querySelector('.composer-dock'), keys: true });
$('#chat-window-input').addEventListener('input', render);
autoGrow($('#chat-window-input'));
$('#chat-window-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('#chat-window-form').requestSubmit(); }
});
$('#chat-window-form').addEventListener('submit', event => {
  event.preventDefault();
  const prompt = $('#chat-window-input').value.trim();
  if (!prompt || !chat) return;
  $('#chat-window-input').value = '';
  fitTextarea($('#chat-window-input'));
  send('send', { prompt });
  render();
});
$('#chat-window-stop').addEventListener('click', () => send('stop'));
// Approval answers go through the main window, which talks to the agent.
setApprovalHandler(async (runId, requestId, option) => { await send('approve', { runId, requestId, option: { id: option.id, label: option.label } }); });
// Compact and Clear are done by the main window (Clear asks there first).
$('#chat-window-context').addEventListener('click', event => {
  if (chat) openContextMenu(event.currentTarget, { busy: chat.running, onCompact: () => send('compact'), onClear: () => send('clear'), confirmClear: true });
});
// Dragging the handle over the main window docks the chat where it's dropped;
// a click docks it beside the current chat.
$('#dock-handle').addEventListener('dragstart', event => {
  event.dataTransfer.setData('application/x-noai-chat', id);
  event.dataTransfer.setData('text/plain', `noai-chat:${id}`);
  event.dataTransfer.effectAllowed = 'move';
});
$('#dock-handle').addEventListener('click', () => send('dock'));

// Double-click the title to rename the chat (Enter saves, Escape cancels).
$('#chat-window-title').title = 'Double-click to rename';
$('#chat-window-title').addEventListener('dblclick', () => {
  if (!chat || renamingTitle) return;
  renamingTitle = true;
  const heading = $('#chat-window-title');
  const input = document.createElement('input');
  input.className = 'chat-window-rename'; input.type = 'text'; input.maxLength = 120;
  input.value = chat.title; input.setAttribute('aria-label', 'Chat name');
  let done = false;
  const finish = save => {
    if (done) return; done = true;
    const value = input.value.replace(/\s+/g, ' ').trim();
    renamingTitle = false;
    input.replaceWith(heading);
    if (save && value && value !== chat.title) { chat = { ...chat, title: value }; send('rename', { title: value }); }
    render();
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  heading.replaceWith(input);
  input.focus(); input.select();
});
