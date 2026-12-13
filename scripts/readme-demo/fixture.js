// Browser-side demo data for README screenshots. Everything here is invented:
// no real history, projects or accounts. Injected before the app loads.
(() => {
  const now = Math.floor(Date.now() / 1000);
  const day = 86400;
  const agents = [
    { id: 'claude', label: 'Claude Code', models: [['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5'], ['claude-fable-5-2', 'Fable 5.2']] },
    { id: 'codex', label: 'Codex', models: [['gpt-5.5-codex', 'GPT-5.5 Codex'], ['gpt-5.5', 'GPT-5.5'], ['gpt-5.5-mini', 'GPT-5.5 mini']] },
    { id: 'gemini', label: 'Gemini CLI', models: [['gemini-3-pro', 'Gemini 3 Pro'], ['gemini-3-flash', 'Gemini 3 Flash'], ['gemini-3-flash-lite', 'Gemini 3 Flash-Lite']] },
    { id: 'antigravity', label: 'Antigravity', models: [['gemini-3-pro-high', 'Gemini 3 Pro (High)'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['gpt-oss-120b', 'GPT-OSS 120B']] },
    { id: 'ollama', label: 'Ollama', models: [['qwen3:latest', 'qwen3:latest'], ['llama3.2:3b', 'llama3.2:3b']] },
    ...(window.__demoAllAgents ? [{ id: 'grok', label: 'Grok Build', models: [['grok-build', 'Grok Build']] }, { id: 'pi', label: 'Pi', models: [['ollama/qwen3:0.6b-32k', 'Qwen3 0.6B (local)']] }, { id: 'omp', label: 'Oh My Pi', models: [['ollama/qwen3:0.6b-32k', 'qwen3:0.6b-32k']] }, { id: 'codebuddy', label: 'CodeBuddy', models: [['sonnet', 'sonnet']] }, { id: 'vibe', label: 'Mistral Vibe', models: [['devstral-2', 'Devstral 2']] }, { id: 'kimi', label: 'Kimi', models: [['kimi-code/k3.1-pro', 'K3.1 Pro']] }] : []),
  ];
  // Seeded random so every run draws the same charts.
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

  const projects = ['/Users/demo/code/atlas-api', '/Users/demo/code/pixel-garden', '/Users/demo/code/ledger-web', '/Users/demo/code/notes-cli'];
  const titles = ['Add rate limiting to the upload API', 'Fix flaky date tests', 'Dark mode for the settings page', 'Migrate auth to passkeys', 'Speed up the search index', 'Write release notes for 2.4', 'Refactor the billing webhooks', 'Profile slow dashboard queries', 'Add CSV export', 'Tidy the CLI help text'];
  const tools = ['Read', 'Edit', 'Bash', 'Grep', 'Write', 'WebSearch'];
  const records = [], sessions = [];
  let n = 0;
  for (let d = 0; d < 60; d++) {
    const busy = 2 + Math.floor(rand() * 5) + (d % 7 < 5 ? 2 : 0);
    for (let k = 0; k < busy; k++) {
      const agent = agents[Math.floor(rand() * rand() * agents.length)];
      const model = agent.models[Math.floor(rand() * Math.min(2, agent.models.length))][0];
      const at = now - d * day - Math.floor(rand() * 14) * 3600 - 600;
      const id = `s${n++}`;
      const input = 20000 + Math.floor(rand() * 90000), output = 2000 + Math.floor(rand() * 14000);
      records.push({ id: `u-${id}`, at, runId: `r-${id}`, sessionId: id, harness: agent.id, model, type: 'usage', usage: { kind: 'tokens', scope: 'turn', inputTokens: input, cacheReadTokens: Math.floor(input * 0.7), outputTokens: output } });
      for (let t = 0; t < 3 + Math.floor(rand() * 9); t++) records.push({ id: `a-${id}-${t}`, at: at + t * 40, runId: `r-${id}`, sessionId: id, harness: agent.id, model, type: 'activity', tool: tools[Math.floor(rand() * rand() * tools.length)] });
      if (sessions.length < 48) sessions.push({ id: `/demo/sessions/${id}.jsonl`, sessionId: id, harness: agent.id, model, title: titles[n % titles.length], projectPath: projects[n % projects.length], startedAt: at - 1800, updatedAt: at, messageCount: 20 + Math.floor(rand() * 90), context: { used: 60000 + Math.floor(rand() * 90000), window: 200000 } });
    }
  }

  // A chat's second part, after its context was cleared (for tests that clear).
  if (window.__extraSession) sessions.unshift({ id: '/demo/sessions/chat-0-part-1.jsonl', sessionId: 's0', harness: 'claude', model: 'claude-opus-5-5', title: 'Add rate limiting to the upload API', projectPath: projects[0], startedAt: now - 3600, updatedAt: now - 3300, messageCount: 12 }, { id: '/demo/sessions/s-new.jsonl', sessionId: 's-new', harness: 'claude', model: 'claude-opus-5-5', title: 'Carry on', projectPath: projects[0], startedAt: now, updatedAt: now + 5, messageCount: 2 });
  // The session behind the chat the tour sends.
  sessions.unshift({ id: '/demo/sessions/demo-chat.jsonl', sessionId: 'demo-chat', harness: 'claude', model: 'claude-opus-5-5', title: 'Add rate limiting to the upload API', projectPath: projects[0], startedAt: now - 40, updatedAt: now, messageCount: 3, context: { used: 51300, window: 200000 } });
  [[48200, 3100, 0], [21000, 900, -20]].forEach(([input, output, ago], i) => records.push({ id: `u-demo-${i}`, at: now + ago, runId: 'r-demo', sessionId: 'demo-chat', harness: 'claude', model: 'claude-opus-5-5', type: 'usage', usage: { kind: 'tokens', scope: 'turn', inputTokens: input, cacheReadTokens: input * 3, outputTokens: output } }));
  ['Grep', 'Read', 'Edit', 'Bash'].forEach((tool, i) => records.push({ id: `a-demo-${i}`, at: now - 30 + i * 5, runId: 'r-demo', sessionId: 'demo-chat', harness: 'claude', model: 'claude-opus-5-5', type: 'activity', tool }));

  const usage = [
    { id: 'claude', label: 'Claude Code', plan: 'Max', source: 'provider', status: 'available', fetchedAt: now - 60, windows: [
      { label: '5-hour', usedPercent: 42, resetsAt: now + 2.2 * 3600, windowSeconds: 5 * 3600 },
      { label: 'Weekly', usedPercent: 61, resetsAt: now + 2.6 * day, windowSeconds: 7 * day },
      { label: 'Weekly · Opus', usedPercent: 37, resetsAt: now + 2.6 * day, windowSeconds: 7 * day }] },
    { id: 'codex', label: 'Codex', plan: 'Pro', source: 'provider', status: 'available', fetchedAt: now - 120, windows: [
      { label: '5-hour', usedPercent: 18, resetsAt: now + 3.9 * 3600, windowSeconds: 5 * 3600 },
      { label: 'Weekly', usedPercent: 33, resetsAt: now + 4.1 * day, windowSeconds: 7 * day }] },
    { id: 'gemini', label: 'Gemini CLI', plan: 'Free', source: 'provider', status: 'available', fetchedAt: now - 300, windows: [
      { label: 'Daily requests', usedPercent: 71, resetsAt: now + 7 * 3600, windowSeconds: day }] },
    { id: 'antigravity', label: 'Antigravity', source: 'provider', status: 'available', fetchedAt: now - 200, windows: [
      { label: 'Gemini 3 Pro', usedPercent: 25, resetsAt: now + 3 * 3600, windowSeconds: 5 * 3600 },
      { label: 'Claude models', usedPercent: 54, resetsAt: now + 3 * 3600, windowSeconds: 5 * 3600 }] },
  ];

  const tasks = [
    { id: 'task-1', title: 'Nightly dependency check', prompt: 'Check for outdated dependencies and open a summary.', harness: 'codex', model: 'gpt-5.5-codex', projectPath: projects[0], status: 'scheduled', intervalSeconds: day, nextRunAt: now + 5 * 3600, createdAt: now - 20 * day, permissions: 'workspace-write', autoResume: true, lastRunId: 'job-1-0' },
    { id: 'task-2', title: 'Weekly changelog draft', prompt: 'Draft the changelog from merged work.', harness: 'claude', model: 'claude-sonnet-5-5', projectPath: projects[2], status: 'scheduled', intervalSeconds: 7 * day, nextRunAt: now + 3 * day, createdAt: now - 40 * day, permissions: 'workspace-write', autoResume: true, lastRunId: 'job-2-0' },
    { id: 'task-3', title: 'Triage new issues', prompt: 'Label and summarise new issues.', harness: 'gemini', model: 'gemini-3-flash', projectPath: projects[1], status: 'completed', createdAt: now - 2 * day, permissions: 'read-only', autoResume: true, lastRunId: 'job-3-0' },
  ];
  const runs = id => Array.from({ length: 6 }, (_, i) => ({ taskId: id, runId: `job-${id.split('-')[1]}-${i}`, harness: tasks.find(t => t.id === id).harness, model: tasks.find(t => t.id === id).model, projectPath: projects[0], startedAt: now - day * (i + 1), finishedAt: now - day * (i + 1) + 600 + i * 90, status: i === 3 ? 'failed' : 'completed',
    events: [{ type: 'usage', at: now - day * (i + 1) + 500, eventId: 0, usage: { kind: 'tokens', scope: 'turn', inputTokens: 90000 + i * 7000, cacheReadTokens: 150000, outputTokens: 7000 } }, { type: 'activity', at: now - day * (i + 1) + 20, eventId: 1, text: 'Bash\nnpm outdated' }, { type: 'text', at: now - day * (i + 1) + 400, eventId: 2, text: 'Three packages have minor updates; none are breaking. Summary saved to `deps.md`.' }] }));

  const message = (role, content, extra = {}) => ({ id: crypto.randomUUID(), role, content, status: 'complete', createdAt: new Date((now - 3600) * 1000).toISOString(), ...extra });
  const chats = titles.slice(0, 6).map((title, i) => ({ id: `chat-${i}`, title, harness: agents[i % 3].id, model: agents[i % 3].models[0][0], projectPath: projects[i % projects.length], createdAt: new Date((now - i * 7200) * 1000).toISOString(), updatedAt: new Date((now - i * 7200) * 1000).toISOString(), messages: [message('user', title), message('assistant', 'Done: see the summary above.', { tokens: { input: 32000, output: 2100 }, finishedAt: new Date((now - 3300) * 1000).toISOString() })], resumeId: `s${i}` }));
  // A chat spread over several days, for day labels.
  if (window.__demoMultiDay) chats[0].messages = Array.from({ length: 24 }, (_, i) => { const at = new Date((now - (23 - i) * 9 * 3600) * 1000).toISOString(); return { ...message(i % 2 ? 'assistant' : 'user', `${i % 2 ? 'Reply' : 'Question'} ${i}: ${'Words for room. '.repeat(10)}`), createdAt: at, finishedAt: at }; });
  // A long chat, for scrolling tests.
  if (window.__demoLongChat) chats[0].messages = Array.from({ length: 80 }, (_, i) => message(i % 2 ? 'assistant' : 'user', `${i % 2 ? 'Reply' : 'Question'} ${i}: ${'Some text to make this message take up room. '.repeat(6)}`, i % 2 ? { finishedAt: new Date((now - 3300) * 1000).toISOString() } : {}));
  const workspace = { version: 1, conversations: chats, activeConversationId: window.__demoActive || null, projectPath: projects[0], preferences: { theme: window.__demoTheme || 'dark', palette: 'blue', paletteVersion: 2, customModels: {}, autoResume: true, backgroundMode: true, manualPlans: {}, onboarded: true } };

  const listeners = new Map();
  window.__demo = {
    emit(channel, payload) { for (const callback of listeners.get(channel) || []) callback({ payload }); },
    lastRun: null,
    unknown: new Set(),
  };
  const permissions = [{ id: 'workspace-write', label: 'Project only', description: 'Edit files in the project.' }, { id: 'read-only', label: 'Read only', description: 'Look, don’t touch.' }];
  window.__TAURI__ = {
    event: { listen: async (channel, callback) => { if (!listeners.has(channel)) listeners.set(channel, new Set()); listeners.get(channel).add(callback); return () => listeners.get(channel).delete(callback); } },
    core: { invoke: async (command, args = {}) => {
      switch (command) {
        case 'load_workspace': return workspace;
        case 'save_workspace': window.__lastSaved = args; return null;
        case 'runtime_status': return { platform: window.__demoPlatform || 'macos', version: 'demo', harnesses: agents.map(agent => ({ id: agent.id, label: agent.label, installed: true, version: ({ claude: '2.1.333 (Claude Code)', codex: 'codex-cli 0.98.0', gemini: '0.21.0', antigravity: 'agy 1.4.2', ollama: 'ollama version is 0.13.1' })[agent.id] || 'demo', approvals: agent.id === 'claude', permissions })) };
        case 'get_activity_metrics': return { records: window.__demoNoModels === 'all' ? [] : records.filter(record => !window.__demoNoModels?.includes?.(record.harness)), importStatus: { files: sessions.length, errors: 0 } };
        case 'list_local_sessions': return { sessions, errors: 0 };
        case 'find_local_session': { const s = sessions.find(item => item.sessionId === args.sessionId) || { ...sessions[0], sessionId: args.sessionId }; return { ...s, compactions: 0 }; }
        case 'get_local_session': return { records: records.filter(r => `/demo/sessions/${r.sessionId}.jsonl` === args.id), messages: [
          { role: 'user', at: now - 3000, text: 'Add rate limiting to the upload API.' },
          { role: 'assistant', at: now - 2950, activities: [{ kind: 'tool', text: 'Grep\nupload' }, { kind: 'tool', text: 'Read\nsrc/routes/upload.ts' }], text: 'I’ll add a token-bucket limiter in front of the upload route.' },
          { role: 'assistant', at: now - 2800, activities: [{ kind: 'tool', text: 'Edit\nsrc/routes/upload.ts' }, { kind: 'tool', text: 'Bash\nnpm test' }], text: 'Done. Uploads are limited to 20 a minute per user, with a `Retry-After` header. All 148 tests pass.' }], nextOffset: null };
        case 'get_provider_usage': return [...usage, { id: 'ollama', label: 'Ollama', plan: 'Local', source: 'local server', status: 'available', fetchedAt: now, detail: 'Local server', windows: [] }];
        case 'get_harness_models': if (window.__demoNoModels === 'all' || window.__demoNoModels?.includes?.(args.harness)) return [];
          return (agents.find(agent => agent.id === args.harness)?.models || []).map(([id, label]) => ({ id, label, source: 'agent' }));
        case 'list_scheduled_tasks': return tasks;
        case 'get_scheduled_task_runs': return runs(args.id);
        case 'get_rate_gates': return {};
        case 'start_run': window.__demo.lastRun = args.request; return null;
        case 'list_plugins': return window.__demoPlugins || [];
        case 'get_resume_jobs': case 'get_active_runs': case 'list_changes': return [];
        default: window.__demo.unknown.add(command); return null;
      }
    } },
  };
  try { localStorage.setItem('noai.modelsView', 'solar'); } catch { /* ignore */ }
})();
