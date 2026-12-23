// Sample data for the first-run tour. Every name, number and reply here is
// invented; it only exists so the real pages have something to show.

const DAY = 86400;

function demoJobs(now) {
  const base = { harness: 'codex', model: 'Sample model', projectPath: '/sample/website', permissions: 'workspace-network', autoResume: true, createdAt: now - 9 * DAY };
  return [
    { ...base, id: 'demo-tests', title: 'Nightly test run', prompt: 'Run the test suite and fix anything that broke today.', status: 'scheduled', intervalSeconds: DAY, nextRunAt: now + 5 * 3600, lastRunId: 'demo-tests-2', lastResult: 'All 214 tests pass. Fixed one flaky date test.' },
    { ...base, id: 'demo-deps', title: 'Weekly dependency check', prompt: 'List outdated dependencies and open a short upgrade plan.', harness: 'claude', status: 'scheduled', intervalSeconds: 7 * DAY, nextRunAt: now + 3 * DAY, lastRunId: 'demo-deps-1', lastResult: 'Three packages are behind; none have security notices.' },
    { ...base, id: 'demo-docs', title: 'Tidy the README', prompt: 'Make the README setup steps match the current scripts.', status: 'completed', lastRunId: 'demo-docs-1', lastResult: 'Rewrote the setup section and fixed two broken links.' },
    { ...base, id: 'demo-bug', title: 'Investigate slow sign-in', prompt: 'Find out why sign-in takes over two seconds.', status: 'needs_attention', lastRunId: 'demo-bug-1', lastResult: 'Needs your approval to run the profiler.' },
    { ...base, id: 'demo-report', title: 'Friday summary', prompt: 'Summarise this week’s commits for the team.', status: 'scheduled', nextRunAt: now + 2 * DAY },
  ];
}

function demoRuns(id, now) {
  const job = demoJobs(now).find(task => task.id === id);
  if (!job?.lastRunId) return [];
  const startedAt = now - 6 * 3600;
  return [{
    taskId: id, runId: job.lastRunId, harness: job.harness, model: job.model, projectPath: job.projectPath, prompt: job.prompt,
    startedAt, finishedAt: startedAt + 420, status: job.status === 'needs_attention' ? 'needs_attention' : 'completed', result: job.lastResult,
    events: [
      { type: 'activity', at: startedAt + 20, eventId: 1, text: 'Read package.json' },
      { type: 'text', at: startedAt + 400, eventId: 2, text: job.lastResult },
      { type: 'usage', at: startedAt + 410, eventId: 3, usage: { kind: 'tokens', scope: 'turn', inputTokens: 48000, cacheReadTokens: 30000, outputTokens: 3200 } },
    ],
  }];
}

function demoMetrics(now) {
  const records = [];
  for (let day = 0; day < 30; day++) {
    for (let n = 0; n < 3; n++) {
      const at = now - day * DAY - n * 3 * 3600;
      const harness = (day + n) % 3 ? 'codex' : 'claude';
      const model = harness === 'codex' ? 'Sample model' : 'Sample model mini';
      const common = { at, runId: `demo-run-${day}-${n}`, sessionId: `demo-session-${day % 12}`, harness, model };
      records.push({ ...common, id: `demo-u-${day}-${n}`, type: 'usage', usage: { kind: 'tokens', scope: 'turn', inputTokens: 9000 + ((day * 7919 + n * 104729) % 26000), cacheReadTokens: 6000 + day * 300, outputTokens: 1800 + ((day * 31 + n * 17) % 40) * 60 } });
      records.push({ ...common, id: `demo-t-${day}-${n}`, type: 'activity', tool: ['Read', 'Shell', 'Edit'][n] });
    }
  }
  return { records, importStatus: { files: 30, errors: 0 } };
}

const SESSION_TITLES = ['Add dark mode to settings', 'Fix the checkout rounding bug', 'Explain the auth middleware', 'Write tests for the cart', 'Speed up image uploads', 'Plan the search feature', 'Clean up old feature flags', 'Review the API error codes', 'Migrate dates to UTC', 'Draft release notes', 'Find unused CSS', 'Refactor the email jobs'];

function demoSessions(now) {
  // Each session's tokens add up from the sample records it owns (and the same session's other agent).
  const totals = new Map();
  for (const record of demoMetrics(now).records) {
    if (record.type !== 'usage') continue;
    const total = totals.get(record.sessionId) || { input: 0, cacheRead: 0, output: 0 }, usage = record.usage;
    total.input += usage.inputTokens - usage.cacheReadTokens; total.cacheRead += usage.cacheReadTokens; total.output += usage.outputTokens;
    totals.set(record.sessionId, total);
  }
  return {
    errors: 0,
    sessions: SESSION_TITLES.map((title, i) => ({ tokens: totals.get(`demo-session-${i}`),
      id: `demo-session-${i}`, sessionId: `demo-session-${i}`, title,
      harness: i % 3 ? 'codex' : 'claude', model: i % 3 ? 'Sample model' : 'Sample model mini',
      projectPath: i % 2 ? '/sample/website' : '/sample/mobile-app',
      startedAt: now - i * DAY * 0.8 - 5400, updatedAt: now - i * DAY * 0.8, messageCount: 12 + i * 5,
    })),
  };
}

function demoSession(id, now) {
  const index = Number(String(id).split('-').pop()) || 0;
  const title = SESSION_TITLES[index] || SESSION_TITLES[0];
  return {
    records: [],
    nextOffset: null,
    messages: [
      { role: 'user', at: now - 3600, text: title },
      { role: 'assistant', at: now - 3500, text: 'Sample reply: I looked through the project, made the change and ran the tests. Everything passes.' },
    ],
  };
}

/** A bridge handler for `setDemoBridge`: sample answers for reads, undefined for anything else. */
export function createDemoBridge(now = Math.floor(Date.now() / 1000)) {
  return (command, args = {}) => {
    switch (command) {
      case 'list_scheduled_tasks': return demoJobs(now);
      case 'get_scheduled_task_runs': return demoRuns(args.id, now);
      case 'get_resume_jobs': case 'get_active_runs': return [];
      case 'get_activity_metrics': return demoMetrics(now);
      case 'list_local_sessions': return demoSessions(now);
      case 'get_local_session': return demoSession(args.id, now);
      case 'find_local_session': return null;
      // Made-up prices (USD per million tokens) so sample sessions show a cost.
      case 'get_model_prices': return { fetched: now, source: 'Sample', models: Object.fromEntries((args.models || []).map(({ harness, model }) => [`${harness}/${model}`,
        { kind: 'priced', listed: model, price: model === 'Sample model mini' ? { i: 0.25, o: 2, cr: 0.025, cw: 0.3 } : { i: 2, o: 10, cr: 0.2, cw: 2.5 } }])) };
      default: return undefined;
    }
  };
}
