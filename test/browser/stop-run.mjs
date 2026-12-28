// Stopping a run in progress: ask first, force if it carries on; the repeating
// job stays scheduled. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-stop-run';
await mkdir(output, { recursive: true });
async function open(platform) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => { throw error; });
  await page.addInitScript(platform => {
    const now = Math.floor(Date.now() / 1000);
    const job = (id, title, runStatus, extra = {}) => ({ task: { id, title, prompt: 'Work', status: 'running', harness: 'codex', lastRunId: `${id}-run`, createdAt: now - 9000, ...extra },
      run: { runId: `${id}-run`, taskId: id, status: runStatus, startedAt: now - 300, harness: 'codex', events: [{ type: 'text', text: 'Working on it.' }] } });
    const jobs = [job('review', 'Nightly review', 'running', { intervalSeconds: 86400 }), job('once', 'Tidy the docs', 'running'), job('limit', 'Held by a limit', 'waiting')];
    window.jobs = jobs; window.stops = [];
    window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (command, args) => {
      if (command === 'list_scheduled_tasks') return structuredClone(jobs.map(item => item.task));
      if (command === 'get_scheduled_task_runs') return structuredClone(jobs.filter(item => item.task.id === args.id).map(item => item.run));
      if (command === 'stop_scheduled_run') {
        window.stops.push([args.id, args.force]);
        if (window.failStop) throw new Error('Try again in a moment.');
        const { task, run } = jobs.find(item => item.task.id === args.id);
        run.stopRequest = args.force ? 'forced' : 'asked';
        if (args.force || run.status === 'waiting') {
          Object.assign(run, { status: 'cancelled', finishedAt: now, result: 'You force stopped this run before it finished.' });
          Object.assign(task, task.intervalSeconds ? { status: 'scheduled', nextRunAt: now + 5000 } : { status: 'cancelled' }, { lastResult: run.result });
        }
        return structuredClone(task);
      }
      return { get_tour: { seen: true }, load_workspace: null, runtime_status: { platform, harnesses: [{ id: 'codex', label: 'Codex', installed: true }] }, get_activity_metrics: { records: [] }, list_local_sessions: { sessions: [] } }[command] ?? [];
    } } };
  }, platform);
  await page.goto(process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420');
  await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
  await page.locator('.nav-item[data-view="jobs"]').click();
  await page.locator('.job-filter.is-running').click();
  return page;
}
try {
  const page = await open('linux');
  const row = title => page.locator('.job-week-row').filter({ hasText: title });
  const content = page.locator('#job-content'), press = name => content.getByRole('button', { name, exact: true });
  await row('Nightly review').waitFor();
  await page.screenshot({ path: `${output}/list.png` });
  await row('Nightly review').getByRole('button', { name: /^Nightly review/ }).click();
  await page.screenshot({ path: `${output}/running.png` });

  // A failed request says why and can be tried again.
  await page.evaluate(() => { window.failStop = true; });
  await press('Stop run').click();
  await page.getByText(/Try again in a moment/).waitFor();
  assert.equal(await press('Stop run').isEnabled(), true);
  await page.evaluate(() => { window.failStop = false; });

  await press('Stop run').click();
  await content.getByText(/asked to stop and may need a moment/).waitFor();
  assert.equal(await press('Stopping…').isDisabled(), true);
  await page.screenshot({ path: `${output}/stopping.png` });
  // Force asks once more, and keeps asking while the running job is redrawn.
  await press('Force stop').click();
  await press('Confirm force stop').waitFor();
  assert.equal((await page.evaluate(() => window.stops)).length, 2);
  await press('Confirm force stop').click();
  await press('Force stop').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.stops.at(-1)), ['review', true]);
  // Only the run ended: the job can still be paused.
  await press('Pause').waitFor();
  await content.getByText(/You force stopped this run/).waitFor();
  await page.screenshot({ path: `${output}/stopped.png` });

  // From the list: one button asks, then turns into force.
  await page.locator('.nav-item[data-view="jobs"]').click();
  await page.locator('.job-filter.is-running').click();
  await row('Tidy the docs').hover();
  await row('Tidy the docs').getByRole('button', { name: 'Stop run' }).click();
  await row('Tidy the docs').getByText('Stopping…').waitFor();
  await row('Tidy the docs').getByRole('button', { name: 'Force stop' }).click();
  await row('Tidy the docs').getByRole('button', { name: 'Confirm force stop' }).click();
  await row('Tidy the docs').waitFor({ state: 'detached' });
  // Nothing is running while it waits for a limit, so there's nothing to force.
  await page.locator('.job-filter.is-waiting').click();
  await row('Held by a limit').getByRole('button', { name: /^Held by a limit/ }).click();
  await press('Stop run').waitFor();
  assert.equal(await press('Force stop').count(), 0);
  await page.setViewportSize({ width: 420, height: 900 });
  await page.screenshot({ path: `${output}/narrow.png` });

  // Windows can't ask an agent to stop, so it isn't offered.
  const windows = await open('windows');
  await windows.locator('.job-week-row').filter({ hasText: 'Nightly review' }).getByRole('button', { name: /^Nightly review/ }).click();
  await windows.locator('#job-content').getByRole('button', { name: 'Force stop', exact: true }).waitFor();
  assert.equal(await windows.locator('#job-content').getByRole('button', { name: 'Stop run', exact: true }).count(), 0);
  console.log('Stop run browser checks passed.');
} finally { await browser.close(); }
