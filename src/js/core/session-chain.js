// A chat whose context was cleared or compacted runs in several agent sessions
// (the agent CLI always gives a fresh session a new ID). For metrics, they're
// one session under the chat's first ID: its "root".

export const SUMMARY_LIMIT = 60000;

export function compactionIssue(summary, truncated) {
  if (truncated) return 'The agent cut its summary short. This chat will continue in its original session.';
  if (summary.length > SUMMARY_LIMIT) return 'The summary is too long to carry into a fresh session. This chat will continue in its original session.';
  if (!summary) return 'Compaction didn’t produce a summary, so the context was kept.';
  return null;
}

const key = (harness, id) => `${harness}:${id}`;

/** The chat's agent sessions, oldest first, the current one last. */
export function chainOf(chat) {
  const parts = [...(chat?.sessionChain || [])];
  if (chat?.resumeId && chat?.harness) parts.push({ harness: chat.harness, id: chat.resumeId });
  const seen = new Set();
  return parts.filter(part => !seen.has(key(part.harness, part.id)) && seen.add(key(part.harness, part.id)));
}

/** The chain with the current session added, for when the chat starts a fresh one. */
export function extendChain(chat) {
  return chainOf(chat).slice(-50);
}

/** `harness:id` → the root session ID, for every chat that has more than one part. */
export function rootMap(conversations = []) {
  const roots = new Map();
  for (const chat of conversations) {
    const chain = chainOf(chat);
    if (chain.length < 2) continue;
    // Parts on the same agent share a root: switching agents starts a new chain.
    const first = new Map();
    for (const part of chain) {
      if (!first.has(part.harness)) first.set(part.harness, part.id);
      roots.set(key(part.harness, part.id), first.get(part.harness));
    }
  }
  return roots;
}

/** Metric records with each later part's session ID replaced by its root. */
export function foldRecords(records = [], conversations = [], roots = rootMap(conversations)) {
  if (!roots.size) return records;
  return records.map(record => {
    const root = record?.sessionId && roots.get(key(record.harness, record.sessionId));
    return root && root !== record.sessionId ? { ...record, sessionId: root, partSessionId: record.sessionId } : record;
  });
}

/**
 * Local session rows with a chat's parts merged into one: the newest part's
 * row (so its page opens at the latest transcript), shown under the root ID,
 * with `parts` listing the earlier ones.
 */
export function mergeChains(sessions = [], conversations = [], roots = rootMap(conversations)) {
  if (!roots.size) return sessions;
  const groups = new Map();
  const rest = [];
  for (const session of sessions) {
    const root = roots.get(key(session.harness, session.sessionId));
    if (!root) { rest.push(session); continue; }
    const group = key(session.harness, root);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(session);
  }
  const merged = [...groups.entries()].map(([group, parts]) => {
    parts.sort((a, b) => (a.startedAt || a.updatedAt || 0) - (b.startedAt || b.updatedAt || 0));
    const latest = parts.at(-1);
    const root = group.slice(group.indexOf(':') + 1);
    return {
      ...latest,
      sessionId: root,
      partSessionId: latest.sessionId,
      title: parts[0].title && parts[0].title !== 'Untitled session' ? parts[0].title : latest.title,
      startedAt: Math.min(...parts.map(part => part.startedAt || part.updatedAt || Infinity)),
      updatedAt: Math.max(...parts.map(part => part.updatedAt || 0)),
      messageCount: parts.reduce((sum, part) => sum + (part.messageCount || 0), 0),
      parts: parts.slice(0, -1),
    };
  });
  return [...rest, ...merged].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}
