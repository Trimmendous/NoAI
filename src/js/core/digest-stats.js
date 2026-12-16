// The digest's facts, worked out on this computer from local history and job
// runs. No model is involved, so they're there even when the agent that writes
// the digest is unreachable, and they never vary from one digest to the next.

import { summarizeMetrics, outcomeTotals } from './metrics.js';

const DAY = 86400;
const MAX_WINDOW = 8 * DAY;

/** Mirrors digest.rs: since the previous digest, at least a day and at most 8 days back. */
export function windowStart(now, previous = null) {
  const day = now - DAY;
  return Math.max(previous == null ? day : Math.min(previous, day), now - MAX_WINDOW);
}

/** Each digest run with the window it covered (`since`…`until`), newest first. */
export function digestWindows(runs = []) {
  const sorted = [...runs].filter(run => Number.isFinite(run.startedAt)).sort((a, b) => b.startedAt - a.startedAt);
  return sorted.map((run, index) => {
    const previous = sorted.slice(index + 1).find(item => item.status === 'completed');
    return { run, since: windowStart(run.startedAt, previous?.startedAt ?? null), until: run.startedAt };
  });
}

/** The window for "Now": everything since the latest finished digest. */
export function liveWindow(runs = [], now = Date.now() / 1000) {
  const latest = [...runs].filter(run => run.status === 'completed').sort((a, b) => b.startedAt - a.startedAt)[0];
  // Exactly since the last digest (a day back when there's none, at most 8 days).
  return { since: latest ? Math.max(latest.startedAt, now - MAX_WINDOW) : now - DAY, until: now };
}

const FAILED = new Set(['failed', 'needs_attention', 'permission_required']);

/**
 * The few numbers worth reading first. `rows` are normalized metric records,
 * `jobRuns` job run metadata (digest runs excluded by the caller).
 */
export function digestFacts(rows, jobRuns, since, until) {
  const report = summarizeMetrics(rows, { range: 'custom', from: since }, until);
  const inWindow = jobRuns.filter(run => run.startedAt >= since && run.startedAt < until);
  const failedRuns = inWindow.filter(run => FAILED.has(run.status));
  const calls = outcomeTotals(report.outcomes);
  return {
    since, until,
    sessions: report.runs,
    tokens: report.usageReports ? report.tokens : null,
    tokenChange: report.usageReports && report.comparison?.percent != null ? report.comparison.percent : null,
    jobRuns: inWindow.length,
    jobFailed: failedRuns.length,
    failedTitles: [...new Set(failedRuns.map(run => run.title).filter(Boolean))].slice(0, 3),
    callRate: calls.rate,
    callErrors: calls.errors,
    topModel: report.models[0]?.tokens ? report.models[0].name : null,
  };
}
