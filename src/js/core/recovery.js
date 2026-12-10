import { PART_LIMIT, PART_TEXT_LIMIT } from './state.js';
import { waitKind } from './waits.js';
/** Adds one step to a reply's parts; text joins the text right before it. */
export function addPart(parts = [], kind, text, joiner = '', isError = false) {
  const clipped = kind !== 'text' && text.length > PART_TEXT_LIMIT ? `${text.slice(0, PART_TEXT_LIMIT - 1)}…` : text;
  const last = parts.at(-1);
  if (kind === 'text' && last?.kind === 'text') return [...parts.slice(0, -1), { ...last, text: `${last.text}${joiner}${clipped}` }];
  return [...parts, { kind, text: clipped, ...(isError ? { isError: true } : {}) }].slice(-PART_LIMIT);
}

// Merge a durable job snapshot without replaying already rendered output.
// The native journal is authoritative for scheduled runs; newer live events win.
export function recoverJobMessage(message, job) {
  const events = Array.isArray(job.events) ? job.events : [];
  const previousId = message.lastEventId || 0;
  const lastEventId = events.reduce((id, event) => Math.max(id, event.eventId || 0), 0);
  if (previousId > lastEventId) return message;
  const joiner = job.harness?.startsWith('plugin-') ? '\n' : '\n\n';
  const text = events.filter(event => event.type === 'text' && event.text).map(event => event.text).join(joiner);
  const statuses = { waiting: 'waiting', running: 'streaming', completed: 'complete', cancelled: 'interrupted', needs_attention: 'error' };
  let parts = message.parts || [];
  if (!parts.length && previousId && message.content) parts = addPart(parts, 'text', message.content);
  const lastNotice = () => parts.findLast(part => part.kind === 'notice');
  const appendNotice = notice => { parts = [...parts, { kind: 'notice', ...notice }].slice(-PART_LIMIT); };
  const wait = event => appendNotice({
    tone: waitKind(event.text), text: event.text || '', retryAt: event.retryAt || null,
    at: event.at || job.updatedAt || Math.floor(Date.now() / 1000),
  });
  for (const event of events) {
    if ((event.eventId || 0) <= previousId) continue;
    if (event.type === 'text' && event.text) parts = addPart(parts, 'text', event.text, joiner);
    if (event.type === 'activity' && event.text) parts = addPart(parts, 'tool', event.text);
    if (['reasoning', 'thinking', 'tool_output', 'tool_error'].includes(event.type) && event.text) {
      parts = addPart(parts, event.type.startsWith('tool_') ? 'output' : 'thinking', event.text, '', event.type === 'tool_error');
    }
    if (event.type === 'waiting') wait(event);
    if (event.type === 'resumed') appendNotice({
      tone: 'resumed',
      text: lastNotice()?.tone === 'connection' ? 'Back online: the agent picked up where it left off.' : 'The usage limit reset: the agent picked up where it left off.',
      at: event.at || job.updatedAt || Math.floor(Date.now() / 1000),
    });
  }
  if (job.status === 'waiting' && (!lastNotice() || lastNotice()?.tone === 'resumed')) {
    wait({ text: job.reason, retryAt: job.retryAt });
  }
  return {
    ...message,
    ...(parts.length ? { parts } : {}),
    content: job.eventsTruncated
      ? parts.filter(part => part.kind === 'text').map(part => part.text).join(joiner) || message.content
      : text || message.content,
    status: statuses[job.status] || message.status,
    lastEventId,
    runId: job.runId,
  };
}
