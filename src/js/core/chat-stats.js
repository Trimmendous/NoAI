// A chat's numbers at a glance: replies, tokens and how long the agent worked.

const compact = value => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** Totals from a conversation's own messages (no history scan). */
export function chatStats(conversation) {
  const replies = (conversation?.messages || []).filter(message => message.role === 'assistant' && message.status !== 'streaming' && message.status !== 'waiting');
  let input = 0, output = 0, worked = 0;
  for (const message of replies) {
    input += Number(message.tokens?.input) || 0;
    output += Number(message.tokens?.output) || 0;
    const start = Date.parse(message.createdAt), end = Date.parse(message.finishedAt);
    if (Number.isFinite(start) && end > start) worked += (end - start) / 1000;
  }
  return { replies: replies.length, input, output, tokens: input + output, worked };
}

/** "8 replies · 41.2K tokens · 12 min"; empty before the first reply. */
export function chatStatsLabel(stats) {
  if (!stats?.replies) return '';
  const parts = [`${stats.replies} ${stats.replies === 1 ? 'reply' : 'replies'}`];
  if (stats.tokens) parts.push(`${compact(stats.tokens)} tokens`);
  if (stats.worked >= 1) {
    const minutes = Math.round(stats.worked / 60);
    parts.push(stats.worked < 60 ? `${Math.round(stats.worked)} sec` : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`);
  }
  return parts.join(' · ');
}
