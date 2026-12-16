// Jobs you haven't looked at yet: a job whose latest run finished after you
// last opened it. The Jobs item in the sidebar gets a dot (like Accounts for
// CLI updates) and each such job a dot in the list; opening the job clears it.
// Kept on this computer only.

const KEY = 'noai.seenJobRuns';
const ACTIVE = new Set(['running', 'waiting']);

/** The id of the job's latest finished run, or null while it's running or before its first run. */
export function finishedRunId(task) {
  if (!task?.lastRunId || task.kind === 'digest' || ACTIVE.has(task.status)) return null;
  return task.lastResult != null || ['completed', 'failed', 'needs_attention', 'cancelled'].includes(task.status) ? task.lastRunId : null;
}

export function createJobSeen(storage = globalThis.localStorage) {
  let seen = null, version = 0;
  try { seen = JSON.parse(storage?.getItem(KEY) || 'null'); } catch { seen = null; }
  // First launch with this feature: everything that already ran counts as seen.
  let baseline = !seen || typeof seen !== 'object';
  if (baseline) seen = {};
  const save = () => { version++; try { storage?.setItem(KEY, JSON.stringify(seen)); } catch { /* not kept */ } };
  const isUnseen = task => { const run = finishedRunId(task); return !!run && seen[task.id] !== run; };
  return {
    isUnseen,
    unseen: tasks => (tasks || []).filter(isUnseen),
    /** Call with every job list: takes the first baseline and forgets deleted jobs. */
    sync(tasks) {
      const ids = new Set((tasks || []).map(task => task.id));
      let changed = false;
      if (baseline) { for (const task of tasks || []) { const run = finishedRunId(task); if (run) seen[task.id] = run; } baseline = false; changed = true; }
      for (const id of Object.keys(seen)) if (!ids.has(id)) { delete seen[id]; changed = true; }
      if (changed) save();
    },
    markSeen(task) {
      const run = finishedRunId(task);
      if (!run || seen[task.id] === run) return false;
      seen[task.id] = run; save();
      return true;
    },
    markAll(tasks) {
      let changed = false;
      for (const task of tasks || []) { const run = finishedRunId(task); if (run && seen[task.id] !== run) { seen[task.id] = run; changed = true; } }
      if (changed) save();
      return changed;
    },
    version: () => version,
  };
}
