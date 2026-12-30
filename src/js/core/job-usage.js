// What each job has used: tokens and cost over every run it has had.
import { normalizeMetrics, recordedCost } from './metrics.js';
import { rowCost } from './pricing.js';

/** Finds metric rows (from `normalizeMetrics`) by run or agent session without going through all of them per job. */
export function indexMetrics(metrics) {
  const byRun = new Map(), bySession = new Map();
  const add = (map, key, row) => { if (!key) return; const list = map.get(key); if (list) list.push(row); else map.set(key, [row]); };
  for (const row of metrics) { add(byRun, row.runId, row); add(bySession, row.sessionId, row); }
  return { byRun, bySession };
}

const sessionsOf = run => new Set((run.events || []).map(event => event.resumeId).filter(Boolean));

/**
 * Every metric record that belongs to a job: its runs, and the agent sessions
 * those runs created, each once. A run with no recorded usage (its agent's
 * history was deleted, say) is counted from its own saved events instead.
 */
export function jobRows(task, runs, { byRun, bySession }) {
  const rows = new Set(), missing = [];
  for (const run of runs) {
    const found = [...(byRun.get(run.runId) || []), ...[...sessionsOf(run)].flatMap(id => bySession.get(id) || [])];
    for (const row of found) rows.add(row);
    if (!found.some(row => row.reported)) missing.push(run);
  }
  const saved = normalizeMetrics(missing.flatMap(run => {
    // Without usage of its own there's nothing to add to what was recorded.
    if (rows.size && !(run.events || []).some(event => event.usage)) return [];
    for (const row of byRun.get(run.runId) || []) rows.delete(row);
    for (const id of sessionsOf(run)) for (const row of bySession.get(id) || []) rows.delete(row);
    return (run.events || []).map((event, index) => ({
      ...event, id: `${run.runId}:${event.eventId ?? index}`, runId: run.runId,
      harness: run.harness || task.harness, model: event.model || run.model || task.model || '',
      sessionId: event.resumeId, at: event.at || run.startedAt, tool: event.type === 'activity' ? String(event.text || '').split('\n')[0].trim() || undefined : undefined,
    }));
  }));
  return [...rows, ...saved];
}

/** The rows' tokens and cost; `cost` is null when none of it has a price. */
export function sumUsage(rows, prices) {
  const sum = { reported: false, input: 0, output: 0, tokens: 0, cost: 0, costKinds: { recorded: 0, estimated: 0, free: 0, unpriced: 0 } };
  for (const row of rows) {
    if (!row.reported) continue;
    const spent = rowCost(row, prices, recordedCost(row));
    sum.reported = true;
    sum.input += row.inputTokens; sum.output += row.outputTokens;
    sum.cost += spent.amount; sum.costKinds[spent.kind]++;
  }
  sum.tokens = sum.input + sum.output;
  const { recorded, estimated, free } = sum.costKinds;
  if (!recorded && !estimated && !free) sum.cost = null;
  return sum;
}
