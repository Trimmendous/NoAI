import { element, timeLabel } from './dom.js';
import { getHarness } from '../core/catalog.js';
import { renderMarkdown } from './markdown.js';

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
  const input = rest.join('\n').trim(), preview = input.split('\n')[0];
  summary.append(element('span', 'job-tool-name', name.trim() || 'Tool'), ...(preview ? [element('code', 'job-tool-preview', preview.length > 90 ? `${preview.slice(0, 89)}…` : preview)] : []));
  details.append(summary);
  if (input) details.append(element('pre', 'job-tool-io', input));
  return details;
}

let approvalHandler = null;
/** Who answers approval questions: `(runId, requestId, option)` → Promise. */
export function setApprovalHandler(handler) { approvalHandler = handler; }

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

/** A reply's steps in order: text as Markdown, tools and thinking as collapsed rows. */
function renderParts(parts, message = {}) {
  const fragment = element('div', 'message-parts');
  let tool = null;
  for (const part of parts) {
    if (part.kind === 'text') { fragment.append(renderMarkdown(part.text, 'message-markdown')); tool = null; continue; }
    if (part.kind === 'approval') { fragment.append(approvalNode(part, message)); tool = null; continue; }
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

export function createMessageRenderer(container) {
  const nodes = new Map();
  let conversationId;
  return (conversation) => {
    const changedConversation = conversationId !== conversation?.id;
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 90;
    if (changedConversation) {
      container.replaceChildren();
      nodes.clear();
      conversationId = conversation?.id;
    }
    const messages = conversation?.messages ?? [];
    const ids = new Set(messages.map(message => message.id));
    for (const [id, entry] of nodes) {
      if (!ids.has(id)) { entry.node.remove(); nodes.delete(id); }
    }
    for (const message of messages) {
      let entry = nodes.get(message.id);
      if (!entry) {
        const node = element('article', `message role-${message.role}`);
        const header = element('div', 'message-header');
        const name = message.role === 'user' ? 'You' : message.role === 'system' ? 'Noai' : conversation.agentLabel || getHarness(conversation.harness)?.label || 'Agent';
        header.append(element('span', 'message-avatar', name.slice(0, 1)), element('strong', '', name));
        const time = element('time', '', timeLabel(message.createdAt));
        time.dateTime = message.createdAt;
        header.append(time);
        const content = element('div', 'message-content');
        const status = element('span', 'message-status');
        const copy = element('button', 'message-copy', 'Copy');
        copy.type = 'button';
        copy.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(entry.copyText || ''); copy.textContent = 'Copied'; }
          catch { copy.textContent = 'Copy unavailable'; }
          setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
        });
        node.append(header, content, status, copy);
        entry = { node, content, status };
        nodes.set(message.id, entry);
        container.append(node);
      }
      const steps = message.role === 'assistant' && message.parts?.length ? message.parts : null;
      // A reply with steps but no text still shows why ("Stopped.", "No response received.").
      const fallback = steps && !steps.some(part => part.kind === 'text') && message.content ? [{ kind: 'text', text: message.content }] : [];
      // The status is part of the key so approval cards update when the reply ends.
      const displayText = steps ? JSON.stringify([...steps, ...fallback, message.status]) : message.content || (message.status === 'streaming' ? 'Thinking…' : '');
      if (entry.text !== displayText) {
        // Rows the reader opened stay open as more steps arrive.
        const open = new Set([...entry.content.querySelectorAll('details.message-step')].flatMap((details, index) => details.open ? [index] : []));
        entry.content.replaceChildren(steps ? renderParts([...steps, ...fallback], message) : renderContent(displayText, message.role));
        entry.content.querySelectorAll('details.message-step').forEach((details, index) => { if (open.has(index)) details.open = true; });
        entry.text = displayText;
      }
      entry.copyText = message.content || (steps || []).filter(part => part.kind === 'text').map(part => part.text).join('\n\n');
      entry.node.querySelector('.message-copy').hidden = !entry.copyText;
      entry.status.textContent = message.status === 'waiting' ? 'Waiting for quota — automatic resume scheduled.' : message.status === 'streaming' ? 'Working' : message.status === 'interrupted' ? 'Interrupted — send a follow-up to continue.' : message.status === 'error' ? 'Run ended with an error. Check Activity for recovery details.' : '';
      entry.node.classList.toggle('is-streaming', message.status === 'streaming');
    }
    if (nearBottom || changedConversation) container.scrollTop = container.scrollHeight;
  };
}
