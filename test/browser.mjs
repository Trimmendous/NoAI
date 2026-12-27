// Optional development check: NOAI_PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/browser.mjs
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const { chromium } = await import(process.env.NOAI_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const errors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'light' });
const page = await context.newPage();
page.setDefaultTimeout(8000);
page.on('pageerror', error => errors.push(error.message));
// The first-run tour has its own check (test/browser/tour.mjs).
await context.addInitScript(() => localStorage.setItem('noai.tour.v1', JSON.stringify({ seen: true, outcome: 'skipped' })));
const url = process.env.NOAI_TEST_URL || 'http://127.0.0.1:1420';
await mkdir('/tmp/noai-check', { recursive: true });
try {
  await page.goto(url);
  // Sticky dates must hand off without stacking, even when scrolling backwards.
  assert.equal(await page.evaluate(async () => {
    const { createMessageRenderer } = await import('/js/components/messages.js');
    const pane = document.createElement('div');
    pane.className = 'messages';
    Object.assign(pane.style, { position: 'fixed', inset: '0', width: '360px', height: '240px' });
    document.body.append(pane);
    try {
      const render = createMessageRenderer(pane);
      const messages = [3, 1, 0].flatMap(days => {
        const date = new Date();
        date.setDate(date.getDate() - days);
        return Array.from({ length: 6 }, (_, i) => ({
          id: days + '-' + i, role: 'user', content: 'Test', createdAt: date.toISOString(),
        }));
      });
      render({ id: 'dates', messages });
      const labels = [...pane.querySelectorAll('.message-day-label')];
      if (labels.length !== 3 || labels[2].textContent !== 'Today') return false;
      for (let pos = pane.scrollHeight; pos >= 0; pos -= 8) {
        pane.scrollTop = pos;
        const rects = labels.map(label => label.getBoundingClientRect());
        if (rects.some((rect, i) => i && rect.top < rects[i - 1].bottom)) return false;
      }
      return true;
    } finally { pane.remove(); }
  }), true, 'chat date labels overlap');

  await page.locator('button[data-view="chat"]').click();
  await page.waitForFunction(() => document.body.dataset.runtime === 'preview');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.locator('[data-prompt]').first().click();
  assert.match(await page.locator('#prompt-input').inputValue(), /understand/);
  assert.equal(await page.locator('#send-button').isDisabled(), true);
  await page.locator('#open-settings').click();
  await page.locator('input[name="palette"][value="blue"]').check();
  assert.equal(await page.locator('html').getAttribute('data-palette'), 'blue');
  await page.locator('label:has(input[name="theme"][value="dark"]) .theme-preview').click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()), '#111112');
  await page.screenshot({ path: '/tmp/noai-check/dark.png', fullPage: true });
  await page.waitForTimeout(350);
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.runtime === 'preview');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.locator('html').getAttribute('data-palette'), 'blue');
  await page.locator('#header-settings').click(); await page.locator('#theme-options label:has(input[value="light"]) .theme-preview').click();
  await page.locator('#open-settings').click();
  await page.locator('input[name="palette"][value="sage"]').check();
  await page.screenshot({ path: '/tmp/noai-check/light.png', fullPage: true });
  await page.locator('button[data-view="accounts"]').click();
  assert.equal(await page.locator('.account-card').count(), 2);
  assert.match(await page.locator('#account-list').innerText(), /Open the desktop app to check this account/);
  await page.locator('button[data-view="chat"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('[data-action="toggle-sidebar"]').click();
  await page.locator('button[data-view="sessions"]').click();
  assert.equal(await page.locator('body').evaluate(node => node.classList.contains('sidebar-open')), false);
  await page.screenshot({ path: '/tmp/noai-check/mobile.png', fullPage: true });

  const native = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await native.addInitScript(() => {
    const events = new Map();
    window.testRequests = [];
    window.testTasks = JSON.parse(localStorage.getItem('test.tasks') || '[]');
    window.testSaveTasks = () => localStorage.setItem('test.tasks', JSON.stringify(window.testTasks));
    window.testJobs = JSON.parse(localStorage.getItem('test.jobs') || '[]');
    window.testSaveJobs = () => localStorage.setItem('test.jobs', JSON.stringify(window.testJobs));
    window.testEmit = event => events.get('noai:run')?.({ payload: event });
    window.__TAURI__ = {
      core: { invoke: async (command, args) => { if (command === 'get_tour') return { seen: true };
        if (command === 'list_local_sessions') return {sessions:Array.from({length:28}, (_, i) => ({id:`local-${i}`,sessionId:`provider-${i}`,title:i === 0 ? 'Design the garden tracker' : `Local session ${i}`,harness:i % 2 ? 'claude' : 'codex',model:i % 2 ? 'claude-model' : 'codex-model',projectPath:'/home/fixture/garden',messageCount:102,startedAt:1800000000,updatedAt:1800000000-i,sourcePath:`/history/session-${i}.jsonl`,archived:i===2}))};
        if (command === 'get_local_session') return {messages:args.offset ? [{role:'assistant',text:'Final page',at:1800000010}] : [{role:'user',text:'Build a garden tracker <script>unsafe()</script>',at:1800000000},{role:'assistant',text:'Here is the plan.',at:1800000001}],nextOffset:args.offset ? null : 100,total:102,records:[{id:'session-usage',runId:'local:codex:provider-0',sessionId:'provider-0',harness:'codex',model:'codex-model',at:1800000000,type:'usage',usage:{kind:'tokens',scope:'turn',inputTokens:120,outputTokens:40,cacheReadTokens:30}}]};
        if (command === 'runtime_status') return { platform: 'linux', harnesses: [{ id: 'codex', label: 'Codex', installed: true, version: 'fixture', bypassDescription: 'Skip tool approvals and the Codex sandbox.', permissions: [{ id: 'workspace-network', label: 'Project + network', description: 'Fixture' }, { id: 'workspace-write', label: 'Project only · offline', description: 'Fixture' }, { id: 'read-only', label: 'Read only', description: 'Fixture' }, { id: 'provider-default', label: 'Existing CLI settings', description: 'Fixture' }] }, { id: 'claude', label: 'Claude Code', installed: true, bypassDescription: 'Skip Claude Code tool permission checks.', permissions: [{ id: 'auto-review', label: 'Automatic permission review', description: 'Fixture' }, { id: 'provider-default', label: 'Existing CLI settings', description: 'Fixture' }] }] };
        if (command === 'load_workspace') return JSON.parse(localStorage.getItem('test.workspace') || 'null');
        if (command === 'save_workspace') { localStorage.setItem('test.workspace', JSON.stringify(args.workspace)); return; }
        if (command === 'ensure_project') return args.projectPath || `/home/fixture/.noai/${crypto.randomUUID()}`;
        if (command === 'list_scheduled_tasks') return structuredClone(window.testTasks);
        if (command === 'create_scheduled_task') {
          const task = { ...args.input, id: crypto.randomUUID(), status: 'scheduled', nextRunAt: args.input.startAt, createdAt: Date.now() / 1000 };
          window.testTasks.push(task); window.testSaveTasks(); return task;
        }
        if (command === 'edit_scheduled_task') {
          const task = window.testTasks.find(task => task.id === args.id);
          if (['cancelled', 'completed'].includes(task.status)) throw new Error('This job has ended.');
          const timed = ['scheduled', 'paused'].includes(task.status) && (task.lastRunId || null) === args.expectedLastRunId;
          Object.assign(task, args.input, timed ? {nextRunAt:args.input.startAt} : {}); window.testSaveTasks(); return task;
        }
        if (command === 'retry_scheduled_task') {
          const task = window.testTasks.find(task => task.id === args.id);
          if (!['needs_attention','failed','paused','cancelled'].includes(task.status) || (task.lastRunId || null) !== args.expectedLastRunId) throw new Error('Job changed');
          Object.assign(task,{status:'scheduled',nextRunAt:args.startAt,pendingResumeId:'fixture-session'});
          window.testSaveTasks(); return structuredClone(task);
        }
        if (command === 'cancel_scheduled_task') {
          window.testTasks.find(task => task.id === args.id).status = 'cancelled'; window.testSaveTasks(); return;
        }
        if (command === 'get_scheduled_task_runs') return window.testTaskRuns?.[args.id] || [{ runId: 'fixture-run', status: 'completed', startedAt: 2000000000, result: 'Completed', events: [{ type:'text', text:'Job output <script>safe</script>' }] }];
        if (command === 'choose_project') return '/tmp/noai-fixture';
        if (command === 'set_background_mode' || command === 'connect_events') return;
        if (command === 'get_active_runs') return [];
        if (command === 'get_activity_metrics') return {records:[
          {id:1,at:Date.now()/1000-1800,runId:'metrics-a',type:'usage',harness:'codex',model:'fixture-model',usage:{kind:'tokens',scope:'turn',inputTokens:100,outputTokens:30,cacheReadTokens:20}},
          {id:2,at:Date.now()/1000-1700,runId:'metrics-a',type:'activity',harness:'codex',model:'fixture-model',tool:'command_execution'},
          {id:3,at:Date.now()/1000-1600,runId:'metrics-b',type:'usage',harness:'claude',model:'claude-fixture',usage:{kind:'tokens',scope:'turn',inputTokens:200,outputTokens:40}},
          {id:4,at:Date.now()/1000-1500,runId:'metrics-b',type:'activity',harness:'claude',model:'claude-fixture',tool:'Read'}
        ]};
        if (command === 'get_harness_models') return [{ id: 'fixture-model', label: 'Fixture model' }];
        if (command === 'check_cli_releases') {
          const version = localStorage.getItem('test.latestCli') || '1.2.3';
          return [{ id:'codex', installedVersion:'fixture', version, available:true, updateMethod:'npm', url:'https://github.com/openai/codex/releases/latest' }];
        }
        if (command === 'update_installed_cli' && args.id === 'codex') throw {
          title: 'CLI update needs attention',
          summary: 'npm couldn’t write to the CLI’s installation.',
          steps: [{ text: 'Retry after fixing npm permissions.', command: 'npm install --global @openai/codex@latest' }],
        };
        if (command === 'get_provider_usage') return [{ id: 'codex', label: 'Codex', accountLabel: 'Fixture account', plan: 'Fixture plan', source: 'provider', status: 'available', fetchedAt: 1000, windows: [{ label: 'Session', usedPercent: 42, resetsAt: 2100000000 }] }];
        if (command === 'get_rate_gates') return {};
        if (command === 'get_resume_jobs') return structuredClone(window.testJobs);
        if (command === 'cancel_resume_job') {
          const job = window.testJobs.find(job => job.id === args.jobId);
          job.status = 'cancelled';
          const event = { eventId: job.events.length + 1, type: 'done', text: 'Cancelled' };
          job.events.push(event);
          window.testSaveJobs();
          window.testEmit({ ...event, runId: job.runId, conversationId: job.conversationId });
          return;
        }
        if (command === 'start_run') { window.testRequests.push(args.request); return; }
        if (command === 'cancel_run') { const req = window.testRequests.at(-1); window.testEmit({ ...req, type: 'done', text: 'Cancelled' }); return; }
        throw new Error(`Unexpected command: ${command}`);
      } },
      event: { listen: async (name, callback) => { events.set(name, callback); return () => events.delete(name); } },
    };
  });
  const chat = await native.newPage();
  chat.setDefaultTimeout(8000);
  chat.on('pageerror', error => errors.push(error.message));
  await chat.goto(url);
  await chat.locator('button[data-view="chat"]').click();
  await chat.waitForFunction(() => document.body.dataset.agents === '2');
  assert.equal(await chat.locator('#chat-bypass-permissions').isChecked(), false);
  await chat.locator('#chat-bypass-permissions').check();
  await chat.locator('#prompt-input').fill('Explain this project');
  await chat.locator('#send-button').click();
  await chat.waitForFunction(() => window.testRequests.length === 1);
  assert.match(await chat.evaluate(() => window.testRequests[0].projectPath), /^\/home\/fixture\/.noai\/[0-9a-f-]{36}$/);
  assert.equal(await chat.evaluate(() => window.testRequests[0].dangerouslyBypassPermissions), true);
  const queueLabel = chat.locator('.message-working-label');
  await chat.evaluate(() => window.testEmit({ ...window.testRequests[0], type: 'queued', text: 'Waiting for fixture capacity.' }));
  await queueLabel.filter({ hasText: 'Waiting for fixture capacity.' }).waitFor();
  await chat.evaluate(() => window.testEmit({ ...window.testRequests[0], type: 'admitted' }));
  await queueLabel.filter({ hasText: 'Starting' }).waitFor();
  // Bypassing permissions can be switched mid-reply (test/browser/dangerous.mjs covers what it does).
  assert.equal(await chat.locator('#chat-bypass-permissions').isDisabled(), false);
  await chat.evaluate(() => {
    const req = window.testRequests[0];
    window.testEmit({ ...req, type: 'session', resumeId: 'native-session-1', model: 'fixture-model' });
    window.testEmit({ ...req, type: 'text', text: 'A useful answer.\n```js\nconst x = "<script>alert(1)</script>";\n```' });
    window.testEmit({ ...req, type: 'done' });
  });
  await chat.locator('.message.role-assistant').filter({ hasText: 'A useful answer' }).waitFor();
  assert.equal(await chat.locator('.message-content script').count(), 0);
  await chat.locator('#prompt-input').fill('Continue');
  await chat.locator('#send-button').click();
  await chat.waitForFunction(() => window.testRequests.length === 2);
  assert.equal(await chat.evaluate(() => window.testRequests[1].resumeId), 'native-session-1');
  for (const prompt of ['Later', 'Urgent']) {
    await chat.locator('#prompt-input').fill(prompt);
    await chat.locator('#send-button').click();
  }
  await chat.locator('.composer-queue-item').filter({ hasText: 'Urgent' }).getByRole('button', { name: 'Stop & send' }).click();
  await chat.waitForFunction(() => window.testRequests.length === 3);
  assert.equal(await chat.evaluate(() => window.testRequests[2].prompt), 'Urgent');
  assert.equal(await chat.evaluate(() => window.testRequests[2].resumeId), 'native-session-1');
  assert.equal(await chat.locator('.composer-queue-text').textContent(), 'Later');
  await chat.locator('#stop-button').click();
  await chat.getByRole('button', { name: 'Send next', exact: true }).waitFor();
  await chat.getByRole('button', { name: 'Remove from queue' }).click();
  await chat.locator('#stop-button').waitFor({ state: 'hidden' });
  await chat.locator('#composer-context').click();
  await chat.getByRole('menuitem', { name: /Compact context/ }).click();
  await chat.waitForFunction(() => window.testRequests.length === 4);
  await chat.evaluate(() => {
    const req = window.testRequests.at(-1);
    window.testEmit({ ...req, type: 'text', text: 'Partial summary' });
    window.testEmit({ ...req, type: 'notice', outputTruncated: true, text: 'Reply cut short.' });
    window.testEmit({ ...req, type: 'done' });
  });
  await chat.getByText(/This chat will continue in its original session/).waitFor();
  await chat.locator('#prompt-input').fill('Continue after compaction');
  await chat.locator('#send-button').click();
  await chat.waitForFunction(() => window.testRequests.length === 5);
  const continuation = await chat.evaluate(() => window.testRequests.at(-1));
  assert.equal(continuation.resumeId, 'native-session-1');
  assert.equal(continuation.prompt, 'Continue after compaction');
  await chat.evaluate(() => window.testEmit({ ...window.testRequests.at(-1), type: 'done' }));
  await chat.locator('#prompt-input').fill('An unsent draft');
  await chat.waitForTimeout(350);
  await chat.reload();
  await chat.locator('button[data-view="chat"]').click();
  await chat.waitForFunction(() => document.body.dataset.agents === '2');
  assert.equal(await chat.locator('#prompt-input').inputValue(), 'An unsent draft');
  await chat.locator('#rename-chat').click();
  await chat.locator('#edit-input').fill('My saved conversation');
  await chat.locator('#edit-confirm').click();
  assert.equal(await chat.locator('#main-title').innerText(), 'My saved conversation');
  await chat.locator('#harness-select').selectOption('claude');
  await chat.locator('#confirm-dialog[open]').getByRole('heading', { name: 'Hand off this chat to Claude Code?' }).waitFor();
  assert.equal(await chat.locator('#harness-select').inputValue(), 'codex');
  await chat.locator('#confirm-cancel').click();
  assert.equal(await chat.locator('#harness-select').inputValue(), 'codex');
  assert.equal(await chat.locator('#chat-bypass-permissions').isChecked(), true);
  assert.equal(await chat.locator('#prompt-input').inputValue(), 'An unsent draft');
  assert.equal(await chat.evaluate(() => window.testRequests.length), 0);

  await chat.locator('#harness-select').selectOption('claude');
  await chat.locator('#confirm-ok').click();
  assert.equal(await chat.locator('#main-title').innerText(), 'My saved conversation');
  assert.equal(await chat.locator('#harness-select').inputValue(), 'claude');
  assert.equal(await chat.locator('#chat-bypass-permissions').isChecked(), false);
  assert.match(await chat.locator('#chat-bypass-description').innerText(), /Claude/);
  assert.equal(await chat.locator('#prompt-input').inputValue(), 'An unsent draft');
  assert.equal(await chat.evaluate(() => window.testRequests.length), 0);
  await chat.locator('#prompt-input').fill('Wait through a timed limit');
  await chat.locator('#send-button').click();
  await chat.waitForFunction(() => window.testRequests.length === 1);
  const handoff = await chat.evaluate(() => window.testRequests[0]);
  const authors = chat.locator('.role-assistant .message-header strong');
  assert.equal(await authors.first().textContent(), 'fixture-model');
  assert.equal(await authors.nth(1).textContent(), 'Codex');
  assert.equal(await authors.last().textContent(), 'Claude Code');
  assert.equal(handoff.harness, 'claude');
  assert.equal(handoff.resumeId, null);
  assert.match(handoff.prompt, /A useful answer/);
  assert.match(handoff.prompt, /Wait through a timed limit/);
  await chat.evaluate(() => {
    const req = window.testRequests[0];
    const events = [
      { eventId: 1, type: 'session', resumeId: 'claude-session-1' },
      { eventId: 2, type: 'text', text: 'Before the limit.' },
      { eventId: 3, type: 'waiting', retryAt: 2100000000, text: 'Timed quota reached.' },
    ];
    window.testJobs = [{ id: req.runId, runId: req.runId, conversationId: req.conversationId, harness: req.harness, status: 'waiting', reason: 'Timed quota reached.', retryAt: 2100000000, attempts: 0, events }];
    window.testSaveJobs();
    for (const event of events) window.testEmit({ ...req, ...event });
  });
  await chat.locator('#stop-button').filter({ hasText: 'Cancel resume' }).waitFor();
  await chat.waitForTimeout(350);
  await chat.reload();
  await chat.locator('button[data-view="chat"]').click();
  await chat.locator('#stop-button').filter({ hasText: 'Cancel resume' }).waitFor();
  assert.equal(await chat.locator('#send-button').isDisabled(), true);
  await chat.evaluate(() => {
    const job = window.testJobs[0];
    job.reason = 'Held by your usage budget: daily usage is 85% used. Reset time unknown.';
    job.events.push({ eventId: 4, type: 'waiting', text: job.reason, retryAt: job.retryAt });
    window.testSaveJobs();
  });
  await chat.reload();
  await chat.locator('button[data-view="chat"]').click();
  await chat.locator('.message-notice').filter({ hasText: 'Usage reserve reached' }).getByText(/Checking again at/).waitFor();
  await chat.evaluate(() => {
    const job = window.testJobs[0];
    job.status = 'completed';
    job.events.push({ eventId: 5, type: 'resumed' }, { eventId: 6, type: 'text', text: 'After the reset.' }, { eventId: 7, type: 'done' });
    window.testSaveJobs();
  });
  await chat.reload();
  await chat.locator('button[data-view="chat"]').click();
  await chat.locator('.message.role-assistant').filter({ hasText: 'After the reset.' }).waitFor();
  const replayed = await chat.locator('.message.role-assistant').last().innerText();
  assert.equal(replayed.match(/Before the limit\./g)?.length, 1);
  assert.equal(replayed.match(/After the reset\./g)?.length, 1);
  assert.equal(await chat.locator('#stop-button').isVisible(), false);
  const accountsTab = chat.locator('.nav-item[data-view="accounts"]');
  const updateDot = accountsTab.locator('.accounts-update-dot');
  await updateDot.waitFor();
  await accountsTab.click();
  await updateDot.waitFor({ state:'hidden' });
  await chat.locator('.account-cli-update').getByText('CLI update available · v1.2.3', { exact:true }).waitFor();
  await chat.evaluate(() => localStorage.setItem('test.latestCli', '1.2.4'));
  await chat.reload();
  await updateDot.waitFor();
  await accountsTab.click();
  await updateDot.waitFor({ state:'hidden' });
  const installedUpdate = chat.locator('.account-card').filter({ hasText: 'Fixture plan' });
  await installedUpdate.getByText('CLI update available · v1.2.4', { exact:true }).waitFor();
  assert.equal(await chat.locator('.account-cli-update').count(), 1);
  await installedUpdate.getByRole('button', { name: 'Update CLI' }).click();
  const updateHelp = chat.getByRole('dialog', { name: 'CLI update needs attention' });
  await updateHelp.getByText('npm couldn’t write to the CLI’s installation.').waitFor();
  await native.grantPermissions(['clipboard-read', 'clipboard-write']);
  await updateHelp.getByRole('button', { name: 'Copy', exact: true }).click();
  await updateHelp.getByRole('button', { name: 'Copied', exact: true }).waitFor();
  assert.equal(await chat.evaluate(() => navigator.clipboard.readText()), 'npm install --global @openai/codex@latest');
  await updateHelp.getByRole('button', { name: 'Close' }).click();
  await updateHelp.waitFor({ state: 'hidden' });
  await chat.locator('#refresh-accounts').click();
  await installedUpdate.getByText('CLI update available · v1.2.4', { exact:true }).waitFor();
  assert.equal(await updateDot.isVisible(), false);
  await chat.locator('.account-card').filter({ hasText: 'Fixture plan' }).waitFor();
  assert.equal(await chat.locator('.account-card .account-bar-track').getAttribute('aria-label'), 'Session: 42% used');
  await chat.locator('.account-card').filter({ hasText: 'Cursor' }).getByRole('button', { name: 'Change name', exact: true }).click();
  await chat.locator('#edit-input').fill('My plan');
  await chat.locator('#edit-confirm').click();
  await chat.locator('.account-card').filter({ hasText: 'My plan · user set' }).waitFor();
  await chat.locator('button[data-view="chat"]').click();
  await chat.screenshot({ path: '/tmp/noai-check/conversation.png', fullPage: true });
  await chat.locator('#delete-chat').click();
  await chat.locator('#edit-confirm').click();
  assert.equal(await chat.locator('.chat-tab').count(), 0);
  await chat.locator('button[data-view="jobs"]').click();
  await chat.locator('.scheduled-empty-state').filter({hasText:'No jobs yet'}).waitFor();
  assert.equal(await chat.locator('[data-view="changes"]').count(), 0);
  await chat.locator('#scheduled-new-job').click();
  assert.equal(await chat.locator('#scheduled-worktree').count(), 0);
  await chat.locator('#scheduled-dialog[open]').waitFor();
  assert.equal(await chat.locator('#scheduled-permissions').inputValue(), 'workspace-network');
  await chat.locator('#scheduled-title-input').fill('Recurring review');
  assert.equal(await chat.locator('#scheduled-bypass-permissions').isChecked(), false);
  await chat.locator('#scheduled-bypass-permissions').check();
  await chat.locator('#scheduled-prompt').fill('Review changes and report findings');
  await chat.locator('input[name="scheduled-repeat"][value="interval"]').check();
  await chat.locator('#scheduled-interval').fill('2');
  await chat.locator('#scheduled-interval-unit').selectOption('3600');
  await chat.locator('#scheduled-submit').click();
  const jobRow = title => chat.locator('.job-table-row').filter({has:chat.locator('.job-row-title', {hasText:title})});
  await chat.locator('#scheduled-list .job-table-row').filter({hasText:'Recurring review'}).waitFor();
  assert.equal(await chat.locator('#scheduled-dialog').evaluate(node => node.open), false);
  let task = await chat.evaluate(() => window.testTasks[0]);
  assert.equal(task.intervalSeconds, 7200);
  assert.equal(task.worktree, false);
  assert.equal(task.dangerouslyBypassPermissions, true);
  assert.equal(task.permissions, 'workspace-network');
  assert.equal(await chat.locator('#scheduled-bypass-permissions').isChecked(), false);
  assert.equal(task.autoResume, true);
  assert.match(task.projectPath, /^\/home\/fixture\/.noai\/[0-9a-f-]{36}$/);
  await chat.locator('#scheduled-new-job').click();
  await chat.locator('#scheduled-permissions').selectOption('workspace-write');
  await chat.locator('#scheduled-title-input').fill('Tomorrow one time');
  await chat.locator('#scheduled-prompt').fill('Run a one-time check');
  await chat.locator('input[name="scheduled-start"][value="later"]').check();
  const localTime = await chat.evaluate(() => {
    const date = new Date(Date.now() + 86400000);
    return new Date(date.getTime() - date.getTimezoneOffset()*60000).toISOString().slice(0,16);
  });
  await chat.locator('#scheduled-time').fill(localTime);
  await chat.locator('#scheduled-project').fill('/tmp/explicit-job-project');
  await chat.locator('#scheduled-submit').click();
  await jobRow('Tomorrow one time').waitFor();
  task = await chat.evaluate(() => window.testTasks[1]);
  assert.equal(task.intervalSeconds, null);
  assert.equal(task.projectPath, '/tmp/explicit-job-project');
  assert.ok(task.startAt > Date.now()/1000);
  await chat.reload();
  await chat.locator('button[data-view="chat"]').click();
  await chat.locator('button[data-view="jobs"]').click();
  assert.equal(await chat.locator('#scheduled-list .job-table-row').count(), 2);
  // Edit and cancel live on the job page.
  const editFromDetail = async title => { await jobRow(title).click(); await chat.locator('#job-content').getByRole('button', {name:'Edit', exact:true}).click(); await chat.locator('#scheduled-dialog[open]').waitFor(); };
  await editFromDetail('Recurring review');
  assert.equal(await chat.locator('#scheduled-title-input').inputValue(), 'Recurring review');
  assert.equal(await chat.locator('#scheduled-interval').inputValue(), '2');
  await chat.locator('#scheduled-title-input').fill('Recurring review edited');
  await chat.locator('#scheduled-prompt').fill('Updated prompt');
  await chat.locator('#scheduled-harness').selectOption('claude');
  assert.equal(await chat.locator('#scheduled-permissions').inputValue(), 'provider-default');
  await chat.locator('#scheduled-permissions').selectOption('auto-review');
  const consent = chat.locator('#scheduled-automatic-approval');
  assert.equal(await consent.isChecked(), false);
  assert.equal(await consent.evaluate(input => input.validity.valueMissing), true);
  await consent.check();
  await chat.locator('#scheduled-model').selectOption('__custom__');
  await chat.locator('#scheduled-custom-model').fill('edited-model');
  await chat.locator('input[name="scheduled-start"][value="later"]').check();
  await chat.locator('#scheduled-time').fill(localTime);
  await chat.locator('#scheduled-interval-unit').selectOption('1');
  await chat.locator('#scheduled-interval').fill('90');
  await chat.locator('#scheduled-project').fill('/tmp/edited-project');
  await chat.locator('#scheduled-auto-resume').uncheck();
  await chat.locator('#scheduled-submit').click();
  await chat.locator('#job-heading').filter({hasText:'Recurring review edited'}).waitFor();
  const edited = await chat.evaluate(() => window.testTasks.find(task => task.title === 'Recurring review edited'));
  assert.equal(edited.prompt, 'Updated prompt'); assert.equal(edited.harness, 'claude'); assert.equal(edited.model, 'edited-model');
  assert.equal(edited.permissions, 'auto-review');
  assert.equal(edited.allowAutomaticApproval, true);
  assert.equal(edited.intervalSeconds, 90); assert.equal(edited.projectPath, '/tmp/edited-project'); assert.equal(edited.autoResume, false);
  await chat.locator('#job-content').getByRole('button', {name:'Edit', exact:true}).click();
  assert.equal(await chat.locator('#scheduled-custom-model').inputValue(), 'edited-model');
  assert.equal(await chat.locator('#scheduled-interval').inputValue(), '90');
  await chat.locator('#scheduled-edit-cancel').click();
  await chat.locator('#job-back').click();
  await editFromDetail('Tomorrow one time');
  assert.equal(await chat.locator('#scheduled-permissions').inputValue(), 'workspace-write');
  await chat.locator('#scheduled-prompt').fill('Edited one-off prompt');
  await chat.locator('#scheduled-submit').click();
  await chat.locator('#scheduled-dialog').waitFor({state:'hidden'});
  assert.equal(await chat.evaluate(() => window.testTasks.find(task => task.title === 'Tomorrow one time').prompt), 'Edited one-off prompt');
  await chat.locator('#job-content').getByRole('button', {name:'Edit', exact:true}).click();
  assert.equal(await chat.locator('#scheduled-permissions').inputValue(), 'workspace-write');
  await chat.locator('#scheduled-prompt').fill('Must not save after it ends');
  await chat.evaluate(() => { window.testTasks.find(task => task.title === 'Tomorrow one time').status = 'completed'; });
  await chat.locator('#scheduled-submit').click();
  await chat.locator('#scheduled-form-status').filter({hasText:'has ended'}).waitFor();
  assert.equal(await chat.locator('#scheduled-submit').isDisabled(), true);
  assert.equal(await chat.evaluate(() => window.testTasks.find(task => task.title === 'Tomorrow one time').prompt), 'Edited one-off prompt');
  await chat.locator('#scheduled-edit-cancel').click();
  await chat.locator('#job-back').click();

  await jobRow('Recurring review edited').click();
  await chat.locator('#view-job').waitFor();
  // A recurring job opens on its overview; a run opens on its own page.
  await chat.locator('#job-content .job-run-row').first().click();
  assert.equal(await chat.locator('#view-jobs').isVisible(), false);
  assert.equal(await chat.getByText('View session', {exact:true}).count(), 0);
  await chat.getByRole('button', {name:'Open conversation', exact:true}).click();
  await chat.locator('#job-conversation-stream .job-message').filter({hasText:'Job output'}).waitFor();
  assert.equal(await chat.locator('#job-conversation-stream script').count(), 0);
  await native.grantPermissions(['clipboard-read', 'clipboard-write']);
  await chat.locator('.job-message').filter({hasText:'Job output'}).getByRole('button', {name:'Copy', exact:true}).click();
  assert.equal(await chat.evaluate(() => navigator.clipboard.readText()), 'Job output <script>safe</script>');
  await chat.locator('#job-conversation-back').click();
  await chat.locator('#job-back').click();
  await chat.locator('#job-content').getByRole('button', {name:'Cancel job'}).click();
  await chat.locator('#job-content').getByRole('button', {name:'Confirm cancel'}).click();
  await chat.waitForFunction(() => window.testTasks.find(task => task.title === 'Recurring review edited').status === 'cancelled');
  await chat.locator('#job-back').click();
  assert.equal(await chat.evaluate(() => window.testTasks.find(task => task.title === 'Recurring review edited').status), 'cancelled');
  await chat.locator('.job-filter.is-scheduled').click();
  assert.equal(await jobRow('Recurring review edited').count(), 0);
  await chat.locator('.job-filter.is-completed').click();
  const cancelledJob = chat.locator('.job-table-row').filter({ hasText: 'Recurring review edited' }).filter({ hasText: 'Cancelled' });
  await cancelledJob.waitFor();
  assert.doesNotMatch(await cancelledJob.innerText(), /Run #/);
  await chat.evaluate(() => {
    const make = (id, status, intervalSeconds = null) => ({id, title:id, status, intervalSeconds, harness:'claude', model:'claude-fixture', prompt:'Check work', createdAt:2000000000, lastRunId:`${id}-run`});
    window.testTasks = [make('Recurring waiting', 'running', 3600), make('Paused check', 'needs_attention'), make('Failed check', 'needs_attention'), ...Array.from({length:30}, (_, i) => make(`Finished ${i}`, 'completed'))];
    window.testTaskRuns = Object.fromEntries(window.testTasks.map(task => [task.id, [{runId:task.lastRunId, conversationId:`session-${task.id}`, status:task.id === 'Recurring waiting' ? 'waiting' : task.status, startedAt:2000000000, events: task.id === 'Failed check' ? [{type:'error', text:'Command failed'}] : [{type:'text',text:'Session output',model:'actual-model'}, {type:'usage',model:'actual-model',usage:{kind:'tokens',scope:'turn',inputTokens:120,outputTokens:40,cacheReadTokens:30}}, {type:'activity',text:'Read'}, {type:'waiting', retryAt:2100000000}]}]]));
  });
  await chat.locator('#scheduled-refresh').click();
  await chat.locator('.job-filter.is-scheduled').click();
  const list = chat.locator('#scheduled-list');
  await list.locator('.scheduled-status').filter({hasText:'Waiting for reset'}).waitFor();
  assert.equal(await list.locator('.job-table-row').count(), 2);
  assert.match(await list.innerText(), /Needs attention/);
  await chat.locator('.job-filter.is-attention').click();
  assert.equal(await chat.locator('#scheduled-list .job-table-row').count(), 2);
  await chat.locator('.job-filter.is-completed').click();
  // 30 completed jobs and one failed job.
  assert.equal(await list.locator('.job-table-row').count(), 20);
  assert.match(await list.innerText(), /Succeeded/);
  assert.match(await chat.locator('.job-pager').innerText(), /1–20 of 31/);
  await chat.locator('.job-pager').getByRole('button', {name:'Next ›'}).click();
  assert.equal(await list.locator('.job-table-row').count(), 11);
  await chat.locator('#job-search').fill('Finished 7');
  assert.equal(await list.locator('.job-table-row').count(), 1);
  assert.equal(await chat.locator('.job-pager').count(), 0);
  await chat.locator('#job-search').fill('');
  await chat.locator('#scheduled-title').scrollIntoViewIfNeeded();
  await chat.screenshot({path:'/tmp/noai-check/jobs-overview.png', fullPage:true});
  await chat.setViewportSize({width:390, height:844});
  assert.equal(await chat.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await chat.screenshot({path:'/tmp/noai-check/jobs-mobile.png', fullPage:true});
  await chat.setViewportSize({width:1280, height:900});
  await jobRow('Finished 0').click();
  await chat.locator('#job-heading').filter({hasText:'Finished 0'}).waitFor();
  await chat.locator('#job-back').click();
  await chat.locator('.job-filter.is-scheduled').click();
  await jobRow('Recurring waiting').click();
  await chat.locator('#job-content .job-run-row').first().click();
  assert.match(await chat.locator('#job-content').innerText(), /actual-model/);
  assert.equal(await chat.locator('#job-content .job-prompt').evaluate(node => node.open), false);
  const sessionStats = chat.locator('#job-content').getByRole('region', {name:'Session stats', exact:true});
  await sessionStats.locator('.session-stats-more > summary').click();
  await sessionStats.getByText('Usage by model', {exact:true}).waitFor();
  assert.equal(await sessionStats.locator('.session-stats-grid > div').filter({has:chat.getByText('Total tokens', {exact:true})}).locator('dd').innerText(), '160');
  assert.equal(await sessionStats.locator('.session-stats-grid > div').filter({has:chat.getByText('Cached input', {exact:true})}).locator('dd').innerText(), '30');
  await chat.screenshot({path:'/tmp/noai-check/job-detail.png', fullPage:true});
  await chat.getByRole('button', {name:'Open conversation', exact:true}).click();
  await chat.locator('.job-message details summary').filter({hasText:'Read'}).click();
  await chat.screenshot({path:'/tmp/noai-check/job-conversation.png', fullPage:true});
  await chat.locator('#job-conversation-back').click();
  await chat.locator('#job-back').click();
  await chat.locator('#job-back').click();
  await chat.evaluate(() => {
    window.testJobs.push({runId:'Recurring waiting-run', status:'running'});
  });
  await chat.locator('#scheduled-refresh').click();
  await jobRow('Recurring waiting').locator('.scheduled-status').filter({hasText:'Running'}).waitFor();
  await chat.evaluate(() => {
    window.testJobs.find(job => job.runId === 'Recurring waiting-run').status = 'waiting';
    window.testTasks = window.testTasks.filter(task => !task.title.startsWith('Finished'));
  });
  await chat.locator('#scheduled-refresh').click();
  await chat.locator('.job-filter.is-attention').click();
  await jobRow('Failed check').click();
  await chat.locator('#job-content').getByRole('button', {name:'Retry',exact:true}).click();
  await chat.locator('#job-content').getByText(/Retry scheduled/).first().waitFor();
  assert.equal(await chat.locator('#job-content').getByRole('button',{name:'Retry',exact:true}).count(),0);
  const retried = await chat.evaluate(() => window.testTasks.find(task=>task.id==='Failed check'));
  assert.ok(retried.nextRunAt >= Date.now()/1000+55);
  assert.equal(retried.lastRunId,'Failed check-run');
  await chat.locator('#job-back').click();
  await jobRow('Paused check').click();
  assert.equal(await chat.locator('#job-content').getByRole('button',{name:'Retry',exact:true}).count(),1);
  await chat.locator('#job-back').click();

  await chat.locator('button[data-view="home"]').click();
  await chat.locator('#metrics-chart svg').waitFor();
  assert.equal(await chat.locator('#metrics-harness').inputValue(), '');
  assert.equal(await chat.locator('#metrics-model').inputValue(), '');
  assert.match(await chat.locator('#metrics-totals').innerText(), /370/);
  await chat.locator('#metrics-harness').selectOption('claude');
  assert.match(await chat.locator('#metrics-totals').innerText(), /240/);
  assert.equal(await chat.locator('#metrics-breakdown tr').count(), 1);
  await chat.locator('#metrics-model').selectOption('claude-fixture');
  assert.match(await chat.locator('#metrics-tools').innerText(), /Read/);
  await chat.locator('#metrics-value').selectOption('tools');
  assert.match(await chat.locator('#metrics-chart svg').getAttribute('aria-label'), /Tool events over time/);
  await chat.locator('#metrics-harness').selectOption('');
  await chat.locator('#metrics-value').selectOption('total');
  await chat.screenshot({path:'/tmp/noai-check/activity-metrics.png',fullPage:true});
  await chat.locator('button[data-view="jobs"]').click();
  await chat.locator('#open-settings').click();
  await chat.locator('label:has(input[name="theme"][value="dark"]) .theme-preview').click();
  await chat.locator('input[name="palette"][value="graphite"]').check();
  await chat.locator('button.nav-item[data-view="jobs"]').click();
  await chat.locator('.main-content').evaluate(node => { node.scrollTop = 0; });
  await chat.screenshot({path:'/tmp/noai-check/jobs-dark.png',fullPage:true});
  await chat.setViewportSize({width:390,height:844});
  assert.equal(await chat.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (await chat.locator('body').evaluate(node => node.classList.contains('sidebar-open'))) await chat.locator('.sidebar-close').click();
  await chat.locator('.main-content').evaluate(node => { node.scrollTop = 0; });
  await chat.screenshot({path:'/tmp/noai-check/jobs-mobile.png',fullPage:true,animations:'disabled'});

  await chat.setViewportSize({width:1440,height:960});
  await chat.locator('button[data-view="sessions"]').click();
  await chat.locator('#sessions-body .session-row').first().waitFor();
  assert.equal(await chat.locator('#sessions-body .session-row').count(), 25);
  await chat.locator('#sessions-next').click();
  assert.equal(await chat.locator('#sessions-previous').isDisabled(), false);
  await chat.locator('#sessions-search').fill('Design the garden');
  assert.equal(await chat.locator('#sessions-body .session-row').count(), 1);
  await chat.screenshot({path:'/tmp/noai-check/sessions-table.png',fullPage:true,animations:'disabled'});
  await chat.locator('#sessions-body .session-row').filter({hasText:'Design the garden tracker'}).click();
  await chat.locator('#session-statistics').getByText('Total tokens',{exact:true}).first().waitFor();
  assert.equal(await chat.locator('#session-statistics .session-stats-grid > div').filter({has:chat.getByText('Total tokens',{exact:true})}).locator('dd').innerText(), '160');
  await chat.locator('.main-content').evaluate(node => {node.scrollTop = 0;});
  await chat.screenshot({path:'/tmp/noai-check/session-detail.png',fullPage:true,animations:'disabled'});
  await chat.goBack();
  await chat.locator('#view-sessions').waitFor({state:'visible'});
  await chat.goForward();
  // The conversation opens on its own page, at the newest messages.
  await chat.locator('#session-open-conversation').click();
  await chat.locator('#view-session-conversation').waitFor({state:'visible'});
  assert.equal(await chat.locator('#view-session').isVisible(), false);
  await chat.locator('#session-transcript').getByText('Final page',{exact:true}).waitFor();
  assert.equal(await chat.locator('#session-load-more').isVisible(), false);
  assert.ok(await chat.locator('.main-content').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 4), 'opens scrolled to the bottom');
  await chat.locator('#session-load-earlier').click();
  await chat.locator('#session-transcript').getByText('Here is the plan.', {exact:true}).waitFor();
  assert.equal(await chat.locator('#session-load-earlier').isVisible(), false);
  assert.equal(await chat.locator('#session-transcript script').count(), 0);
  assert.equal(await chat.locator('#session-transcript .session-message').first().innerText().then(text => text.includes('Build a garden tracker')), true);
  await chat.locator('#session-conversation-top').click();
  assert.equal(await chat.locator('.main-content').evaluate(node => node.scrollTop), 0);
  await chat.locator('#session-conversation-bottom').click();
  assert.ok(await chat.locator('.main-content').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 4));
  await chat.screenshot({path:'/tmp/noai-check/session-conversation.png',fullPage:true,animations:'disabled'});
  await chat.locator('#session-conversation-back').click();
  await chat.locator('#view-session').waitFor({state:'visible'});
  await chat.locator('#session-back').click();
  assert.equal(await chat.locator('#sessions-search').inputValue(), 'Design the garden');
  await chat.locator('#sessions-search').fill('');
  await chat.locator('#sessions-filters .ui-filter[data-filter="claude"]').click();
  assert.equal(await chat.locator('#sessions-body .session-row').count(), 14);
  await chat.locator('#sessions-filters .ui-filter[data-filter=""]').click();
  await chat.setViewportSize({width:390,height:844});
  await chat.screenshot({path:'/tmp/noai-check/sessions-mobile.png',fullPage:true,animations:'disabled'});
  assert.equal(await chat.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log('Browser checks passed: themes, mobile, native IPC fixtures, session continuation, cancellation, drafts, safe rendering, timed-quota wait, restart recovery without duplicate output, provider telemetry, manual plan labels, conversation actions, Activity charts and harness/model filters.');
} finally {
  await browser.close();
}
