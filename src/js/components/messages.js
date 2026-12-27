import { element, timeLabel } from './dom.js';
import { toolInputNode, toolPreview } from './code.js';
import { blockSource } from './markdown.js';
import { addRunButtons } from './command-runner.js';
import { dayKey, dayLabel, fullDateTime } from '../core/day-label.js';
import { getHarness } from '../core/catalog.js';
import { renderMarkdown } from './markdown.js';
import { RETRY_NOTICE, WAIT_TEXT, clockTime, waitedText } from '../core/waits.js';

// Agent replies render as Markdown; the user's own turns stay plain text.
export function renderContent(text, role = 'assistant') {
  return role === 'user' ? element('div', 'message-prose', text) : renderMarkdown(text, 'message-markdown');
}

/** One collapsible step: a tool call ("run_command · pwd") with its input and output, or thinking. */
function stepNode(part) {
  const details = element('details', 'message-step');
  const summary = element('summary');
  if (part.kind === 'thinking') {
    summary.append(element('span', 'job-tool-name', 'Thinking'));
    details.append(summary, element('pre', 'job-tool-io', part.text));
    return details;
  }
  const [name, ...rest] = part.text.split('\n');
  const input = rest.join('\n').trim(), preview = toolPreview(input);
  summary.append(element('span', 'job-tool-name', name.trim() || 'Tool'), ...(preview ? [element('code', 'job-tool-preview', preview)] : []));
  details.append(summary);
  if (input) details.append(toolInputNode(name, input));
  return details;
}

/** Copies `text`, and says so on `button` for a moment. */
async function copyWithFeedback(button, text) {
  try { await navigator.clipboard.writeText(text); button.classList.add('is-copied'); button.title = 'Copied'; }
  catch { button.title = 'Copy unavailable'; }
  setTimeout(() => { button.classList.remove('is-copied'); button.title = button.dataset.label; }, 1400);
}

const BLOCK_NAMES = { P: 'paragraph', UL: 'list', OL: 'list', BLOCKQUOTE: 'quote', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading' };
/**
 * A copy button on each part of a reply (a paragraph, list, table or heading)
 * that shows on hover, so you copy just the part you want. Code blocks already
 * have their own Copy. It copies the Markdown the agent wrote for that part.
 */
function addBlockCopies(container) {
  for (const markdown of container.querySelectorAll('.message-markdown')) {
    for (const block of markdown.children) {
      const source = blockSource.get(block);
      if (!source || block.classList.contains('code-block') || block.tagName === 'HR') continue;
      const kind = block.classList.contains('markdown-table-wrap') ? 'table' : BLOCK_NAMES[block.tagName] || 'part';
      const button = element('button', 'block-copy');
      button.type = 'button';
      button.dataset.label = `Copy this ${kind}`;
      button.title = button.dataset.label;
      button.setAttribute('aria-label', button.dataset.label);
      const glyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      glyph.setAttribute('viewBox', '0 0 24 24'); glyph.setAttribute('aria-hidden', 'true');
      for (const d of ['M9 9h10v11H9z', 'M5 15V4h10']) { const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); glyph.append(path); }
      const check = document.createElementNS('http://www.w3.org/2000/svg', 'path'); check.setAttribute('d', 'm5 12 5 5 9-10'); check.setAttribute('class', 'block-copy-check'); glyph.append(check);
      button.append(glyph);
      button.addEventListener('click', event => { event.stopPropagation(); void copyWithFeedback(button, source); });
      block.classList.add('has-block-copy');
      block.append(button);
    }
  }
}

let runsCommands = false;
/** Shell blocks get a Run button from now on (see command-runner.js). */
export function enableRunButtons() { runsCommands = true; }
let approvalHandler = null;
/** Who answers approval questions: `(runId, requestId, option)` → Promise. */
export function setApprovalHandler(handler) { approvalHandler = handler; }
let retryHandler = null;
/** Who tries a run waiting on a lost connection again now: `(runId)` → Promise. */
export function setRetryHandler(handler) { retryHandler = handler; }

/**
 * The agent asks before acting: what it wants to do, and its own options
 * (Allow, Allow for this session, Deny…). Answered questions say what you chose.
 */
function approvalNode(part, message) {
  const card = element('div', `message-approval${part.answer ? ' is-answered' : ''}`);
  card.append(element('p', 'message-approval-title', part.title || 'Allow this action?'));
  if (part.detail && part.detail.trim() !== (part.title || '').trim()) card.append(element('pre', 'job-tool-io', part.detail));
  const live = ['streaming', 'waiting'].includes(message.status);
  if (part.answer) card.append(element('p', 'message-approval-answer', `You chose: ${part.answer}`));
  else if (!live) card.append(element('p', 'message-approval-answer', 'Not answered: this reply ended first.'));
  else {
    const actions = element('div', 'message-approval-actions');
    for (const option of part.options || []) {
      const reject = String(option.kind || '').startsWith('reject');
      const button = element('button', reject ? 'secondary-button is-compact' : 'primary-button is-compact', option.label || option.id);
      button.type = 'button';
      button.addEventListener('click', async () => {
        actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
        try { await approvalHandler?.(message.runId, part.requestId, option); }
        catch { actions.querySelectorAll('button').forEach(node => { node.disabled = false; }); }
      });
      actions.append(button);
    }
    card.append(actions);
  }
  return card;
}

/** "in 1:23" until `until` (Unix seconds); "now" once it's passed. */
function untilText(until) {
  const left = until - Date.now() / 1000;
  return left > 0 ? `in ${elapsed(left)}` : 'now';
}

/**
 * A pause in the reply, louder than its text: a lost connection or a usage
 * limit (when it tries again, counting down). Once the agent is back, the
 * pause folds into one quiet line saying how long it lasted.
 */
function noticeNode(part, message, back = null) {
  const tone = ['connection', 'limit', 'reserve', 'resumed'].includes(part.tone) ? part.tone : 'limit';
  const at = Number(part.at) || null;
  if (back) {
    // The retry event can precede admission to the launch queue.
    const node = element('div', `message-notice is-resolved is-${tone}`);
    node.setAttribute('role', 'note');
    const backAt = Number(back.at) || null;
    const icon = element('span', 'message-notice-icon', '✓');
    icon.setAttribute('aria-hidden', 'true');
    const took = at && backAt ? ` after ${waitedText(backAt - at)}` : '';
    const line = element('span', 'message-notice-line', `${WAIT_TEXT[tone].title}${at ? ` at ${clockTime(at)}` : ''} · retry requested${backAt ? ` at ${clockTime(backAt)}` : ''}${took}`);
    const stripped = String(part.text || '').replace(/^connection problem:\s*/i, '').trim();
    if (stripped) line.title = stripped;
    node.append(icon, line);
    return node;
  }
  const node = element('div', `message-notice is-${tone}`);
  node.setAttribute('role', 'status');
  const icon = element('span', 'message-notice-icon', tone === 'connection' ? '⚡︎' : tone === 'resumed' ? '↻' : '⏳︎');
  icon.setAttribute('aria-hidden', 'true');
  const copy = element('div', 'message-notice-copy');
  if (tone === 'resumed') {
    copy.append(element('strong', '', `Retry requested${at ? ` at ${clockTime(at)}` : ''}`), element('span', '', part.text || RETRY_NOTICE));
  } else {
    const text = WAIT_TEXT[tone];
    copy.append(element('strong', '', `${text.title}${at ? ` at ${clockTime(at)}` : ''}`));
    // The backend's reason, without repeating its "Connection problem:" prefix.
    const stripped = String(part.text || '').replace(/^connection problem:\s*/i, '').trim();
    const reason = stripped ? stripped[0].toUpperCase() + stripped.slice(1) : '';
    if (reason) copy.append(element('span', '', reason));
    const retry = Number(part.retryAt) || null;
    const parts = message.parts || [];
    const live = message.status === 'waiting' && part === [...parts].reverse().find(item => item.kind === 'notice');
    if (retry && live) {
      const when = element('span', 'message-notice-when', `${text.retry} at ${clockTime(retry)} · `);
      const clock = element('span', 'message-notice-countdown', untilText(retry));
      clock.dataset.until = String(retry);
      when.append(clock);
      startTicker();
      copy.append(when);
    } else if (!live && at && Date.parse(message.finishedAt) / 1000 > at) {
      // It never came back on its own (stopped, failed or restarted): say how long it waited.
      copy.append(element('span', 'message-notice-when', `Waited ${waitedText(Date.parse(message.finishedAt) / 1000 - at)}`));
    }
    if (live && tone === 'connection' && retryHandler && message.runId) {
      const button = element('button', 'message-notice-retry', 'Retry now');
      button.type = 'button';
      button.addEventListener('click', () => { button.disabled = true; button.textContent = 'Retrying…'; void Promise.resolve(retryHandler(message.runId)).catch(() => { button.disabled = false; button.textContent = 'Retry now'; }); });
      node.append(icon, copy, button);
      return node;
    }
  }
  node.append(icon, copy);
  return node;
}

/** A reply's steps in order: text as Markdown, tools and thinking as collapsed rows. */
function renderParts(parts, message = {}) {
  const fragment = element('div', 'message-parts');
  let tool = null;
  const folded = new Set();
  for (const part of parts) {
    if (part.kind === 'text') { fragment.append(renderMarkdown(part.text, 'message-markdown')); tool = null; continue; }
    if (part.kind === 'approval') { fragment.append(approvalNode(part, message)); tool = null; continue; }
    if (part.kind === 'notice') {
      // A wait the agent came back from folds into one line; its "resumed" notice goes with it.
      if (part.tone === 'resumed' && folded.has(part)) continue;
      const next = part.tone !== 'resumed' ? parts.slice(parts.indexOf(part) + 1).find(item => item.kind === 'notice') : null;
      const back = next?.tone === 'resumed' ? next : null;
      if (back) folded.add(back);
      fragment.append(noticeNode(part, message, back));
      tool = null;
      continue;
    }
    if (part.kind === 'output') {
      // Output belongs to the tool call before it; a stray one gets its own row.
      const target = tool && !tool.classList.contains('has-output') ? tool : (() => { const details = element('details', 'message-step'), summary = element('summary'); summary.append(element('span', 'job-tool-name', 'Tool output')); details.append(summary); fragment.append(details); return details; })();
      target.append(element('p', 'message-step-label', part.isError ? 'Error' : 'Output'), element('pre', `job-tool-io${part.isError ? ' is-error' : ''}`, part.text));
      target.classList.add('has-output');
      if (part.isError) target.classList.add('is-failed');
      continue;
    }
    const node = stepNode(part);
    fragment.append(node);
    tool = part.kind === 'tool' ? node : null;
  }
  return fragment;
}

/** A tool call's input in a few words: its description, command, file or query rather than raw JSON. */
function toolDetail(input) {
  const text = String(input || '').trim();
  if (text.startsWith('{')) {
    try {
      const value = JSON.parse(text);
      const pick = ['description', 'command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt'].map(key => value?.[key]).find(item => typeof item === 'string' && item.trim());
      if (pick) return pick.replace(/\s+/g, ' ').trim();
    } catch { /* not JSON after all */ }
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** "Reconnecting... 3/5 (stream disconnected…: Connection refused (os error 61))" → "Reconnecting · 3/5 · Connection refused". */
export function reconnectLabel(text) {
  const raw = String(text || '').trim();
  const attempt = raw.match(/(\d+\s*\/\s*\d+)/)?.[1]?.replace(/\s+/g, '');
  const waiting = /waiting for network/i.test(raw);
  const reason = raw.match(/\(([^()]*(?:\([^()]*\))?[^()]*)\)\s*$/)?.[1] || '';
  const cause = reason.split(/:\s*/).pop().replace(/\s*\(os error \d+\)/i, '').trim();
  return ['Reconnecting', attempt || (waiting ? 'waiting for the network' : ''), cause && cause.length < 70 ? cause : ''].filter(Boolean).join(' · ');
}

/** What a running reply is doing right now, from its latest step. */
export function workingLabel(message) {
  if (message.status === 'streaming' && message.queueReason) return message.queueReason;
  // The agent retrying its connection: "Reconnecting · 3/5 · Connection refused".
  if (message.status === 'streaming' && message.reconnecting) return reconnectLabel(message.reconnecting);
  if (message.status === 'waiting') {
    const wait = [...(message.parts || [])].reverse().find(part => part.kind === 'notice' && part.tone !== 'resumed');
    if (wait?.tone === 'reserve') return WAIT_TEXT.reserve.status;
    return wait?.tone === 'connection' ? 'Connection lost · retrying on its own' : 'Waiting for the usage limit to reset · resumes on its own';
  }
  const parts = message.parts || [];
  if (parts.some(part => part.kind === 'approval' && !part.answer)) return 'Waiting for your approval';
  const last = parts.at(-1);
  if (!last) return message.content ? 'Writing…' : 'Starting…';
  if (last.kind === 'tool') {
    const [name, ...rest] = String(last.text || '').split('\n');
    const detail = toolDetail(rest.join('\n'));
    return `Running ${name.trim() || 'a tool'}${detail ? ` · ${detail.length > 70 ? `${detail.slice(0, 69)}…` : detail}` : ''}`;
  }
  if (last.kind === 'thinking') return 'Thinking…';
  if (last.kind === 'output') return 'Reading the result…';
  if (last.kind === 'approval') return 'Carrying on…';
  return 'Writing…';
}

/** "0:42", "12:05", "1:02:09". */
export function elapsed(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// One clock for every running reply on screen; it stops when none is left.
let ticker = null;
function tick() {
  const clocks = document.querySelectorAll('.message-working-time[data-since]');
  const countdowns = document.querySelectorAll('.message-notice-countdown[data-until]');
  if (!clocks.length && !countdowns.length) { clearInterval(ticker); ticker = null; return; }
  for (const clock of clocks) clock.textContent = elapsed(Date.now() / 1000 - Number(clock.dataset.since));
  for (const clock of countdowns) clock.textContent = untilText(Number(clock.dataset.until));
}
function startTicker() { if (!ticker) ticker = setInterval(tick, 1000); }

/** The live strip at the bottom of a running reply: dots, what it's doing, time so far. */
function workingNode(message) {
  const node = element('div', `message-working${message.status === 'waiting' || (message.parts || []).some(part => part.kind === 'approval' && !part.answer) ? ' is-waiting' : ''}`);
  const dots = element('span', 'message-working-dots');
  dots.setAttribute('aria-hidden', 'true');
  dots.append(element('i'), element('i'), element('i'));
  const since = Date.parse(message.createdAt) / 1000;
  const clock = element('span', 'message-working-time', Number.isFinite(since) ? elapsed(Date.now() / 1000 - since) : '');
  if (Number.isFinite(since)) clock.dataset.since = String(since);
  node.append(dots, element('span', 'message-working-label', workingLabel(message)), clock);
  startTicker();
  return node;
}

export function createMessageRenderer(container) {
  const nodes = new Map();
  const dayGroups = [];
  let conversationId;
  // A newly opened chat starts at its newest message. If the view isn't laid
  // out yet (hidden, zero height), that waits until it is.
  let pinPending = false;
  const pin = () => { if (pinPending && container.clientHeight > 0) { container.scrollTop = container.scrollHeight; pinPending = false; } };
  if (typeof ResizeObserver === 'function') new ResizeObserver(pin).observe(container);
  return (conversation) => {
    const changedConversation = conversationId !== conversation?.id;
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 90;
    if (changedConversation) {
      container.replaceChildren();
      nodes.clear();
      dayGroups.length = 0;
      conversationId = conversation?.id;
    }
    const messages = conversation?.messages ?? [];
    const ids = new Set(messages.map(message => message.id));
    for (const [id, entry] of nodes) {
      if (!ids.has(id)) { entry.node.remove(); entry.divider?.remove(); nodes.delete(id); }
    }
    for (const message of messages) {
      let entry = nodes.get(message.id);
      if (!entry) {
        const node = element('article', `message role-${message.role}`);
        const header = element('div', 'message-header');
        const avatar = element('span', 'message-avatar');
        const author = element('strong');
        header.append(avatar, author);
        const time = element('time', '', timeLabel(message.createdAt));
        time.dateTime = message.createdAt;
        time.title = fullDateTime(message.createdAt);
        header.append(time);
        const content = element('div', 'message-content');
        const status = element('span', 'message-status');
        const copy = element('button', 'message-copy', message.role === 'assistant' ? 'Copy all' : 'Copy');
        copy.type = 'button';
        copy.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(entry.copyText || ''); copy.textContent = 'Copied'; }
          catch { copy.textContent = 'Copy unavailable'; }
          setTimeout(() => { copy.textContent = message.role === 'assistant' ? 'Copy all' : 'Copy'; }, 1500);
        });
        // A reply's Copy all sits with its name and time, above the bubble.
        if (message.role === 'assistant') { header.append(copy); node.append(header, content, status); }
        else node.append(header, content, status, copy);
        entry = { node, content, status, avatar, author };
        nodes.set(message.id, entry);

      }
      const agent = getHarness(message.harness)?.label || message.agentLabel || message.harness
        || conversation.agentLabel || getHarness(conversation.harness)?.label || conversation.harness || 'Agent';
      const name = message.role === 'user' ? 'You' : message.role === 'system' ? 'Noai'
        : message.model || agent;
      if (entry.author.textContent !== name) {
        entry.author.textContent = name;
        entry.avatar.textContent = name.slice(0, 1);
      }
      const steps = message.role === 'assistant' && message.parts?.length ? message.parts : null;
      // A reply with steps but no text still shows why ("Stopped.", "No response received.").
      const fallback = steps && !steps.some(part => part.kind === 'text') && message.content ? [{ kind: 'text', text: message.content }] : [];
      // The status is part of the key so approval cards update when the reply ends.
      const displayText = steps ? JSON.stringify([...steps, ...fallback, message.status]) : message.content || '';
      const live = message.role === 'assistant' && ['streaming', 'waiting'].includes(message.status);
      // Run waits for the whole reply, and needs the chat's folder.
      const runKey = message.role === 'assistant' && !live ? `${runsCommands}:${conversation.projectPath || ''}` : '';
      if (entry.text !== displayText || entry.runKey !== runKey) {
        // Rows the reader opened stay open as more steps arrive.
        const open = new Set([...entry.content.querySelectorAll('details.message-step')].flatMap((details, index) => details.open ? [index] : []));
        entry.content.replaceChildren(steps ? renderParts([...steps, ...fallback], message) : renderContent(displayText, message.role));
        if (message.role === 'assistant') addBlockCopies(entry.content);
        if (runKey) addRunButtons(entry.content, conversation.id, message.id, conversation.projectPath);
        entry.content.querySelectorAll('details.message-step').forEach((details, index) => { if (open.has(index)) details.open = true; });
        // Nothing written yet (or ever): no empty bubble, just the live strip or how it ended.
        entry.content.hidden = message.role === 'assistant' && !entry.content.textContent.trim() && !entry.content.querySelector('img');
        entry.text = displayText;
        entry.runKey = runKey;
      }
      entry.copyText = message.content || (steps || []).filter(part => part.kind === 'text').map(part => part.text).join('\n\n');
      entry.node.querySelector('.message-copy').hidden = !entry.copyText;
      const label = live ? `${message.status}:${workingLabel(message)}` : '';
      if (live) { if (entry.label !== label) { entry.status.replaceChildren(workingNode(message)); entry.label = label; } }
      else entry.label = '';
      if (!live) entry.status.textContent = message.status === 'interrupted' ? 'Interrupted — send a follow-up to continue.' : message.status === 'error' ? 'Run ended with an error. Send a follow-up to try again.' : '';
      entry.node.classList.toggle('is-streaming', message.status === 'streaming');
    }
    // A small day label above the first message of each day, only when the
    // chat spans more than one day (a same-day chat doesn't need it).
    const days = messages.map(message => dayKey(message.createdAt));
    const spansDays = new Set(days.filter(Boolean)).size > 1 || (days[0] && days[0] !== dayKey(Date.now()));
    // A sticky label stops at the bottom of its own day. Reuse the groups
    // during streaming so unchanged messages stay mounted.
    let groupCount = 0;
    let group;
    let previous;
    messages.forEach((message, index) => {
      const entry = nodes.get(message.id);
      const starts = spansDays && days[index] && days[index] !== days[index - 1];
      if (!group || starts) {
        group = dayGroups[groupCount++];
        if (!group) {
          group = element('div', 'message-day-group');
          dayGroups.push(group);
          container.append(group);
        }
        previous = null;
      }
      const first = entry.divider || entry.node;
      const expected = previous ? previous.nextSibling : group.firstChild;
      if (expected !== first) {
        if (entry.divider) group.insertBefore(entry.divider, expected);
        group.insertBefore(entry.node, expected);
      }
      previous = entry.node;
      if (!starts) { entry.divider?.remove(); entry.divider = null; return; }
      if (!entry.divider) {
        entry.divider = element('div', 'message-day');
        entry.divider.setAttribute('role', 'separator');
        entry.divider.append(element('span', 'message-day-label'));
      }
      const label = dayLabel(message.createdAt);
      const text = entry.divider.firstChild;
      if (text.textContent !== label) text.textContent = label;
      entry.divider.title = fullDateTime(message.createdAt).replace(/ at .*$/, '');
      if (entry.divider.nextSibling !== entry.node) entry.node.before(entry.divider);
    });
    while (dayGroups.length > groupCount) dayGroups.pop().remove();
    if (changedConversation) pinPending = true;
    if (nearBottom && !pinPending) container.scrollTop = container.scrollHeight;
    pin();
  };
}
