// Jobs › New results: unread jobs from every tab, read one at a time, all at
// once (with Undo) or by opening them. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-job-inbox';
await mkdir(output, { recursive: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(10000);
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(() => {
  const now = Math.floor(Date.now() / 1000);
  // Everything but "Old report" finished since it was last opened.
  if (!localStorage.getItem('noai.seenJobRuns')) localStorage.setItem('noai.seenJobRuns', JSON.stringify({ old: 'old-run' }));
  const job = (id, title, status, ago, text, extra = {}) => ({ task: { id, title, status, harness: 'codex', lastRunId: `${id}-run`, lastResult: 'x', createdAt: now - 9000, ...extra },
    run: { runId: `${id}-run`, taskId: id, status: status === 'scheduled' ? 'completed' : status, startedAt: now - ago - 60, finishedAt: now - ago, harness: 'codex', events: [{ type: status === 'failed' ? 'error' : 'text', text }] } });
  const every = { intervalSeconds: 86400, nextRunAt: now + 5000 };
  const jobs = [
    job('nightly', 'Nightly dependency check', 'scheduled', 300, '## Summary\n\nTwo packages have **updates**.', every),
    job('notes', 'Draft release notes', 'completed', 60, 'Drafted the notes in RELEASE.md.'),
    job('backup', 'Check the backups', 'failed', 900, 'Could not reach the server.'),
    ...['One', 'Two', 'Three'].map((name, i) => job(`x${i}`, `Review ${name}`, 'completed', 2000 + i, 'Looks good.')),
    job('old', 'Old report', 'completed', 8000, 'Already read.'),
  ];
  window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (command, args) => {
    if (command === 'list_scheduled_tasks') return jobs.map(item => item.task);
    if (command === 'get_scheduled_task_runs') return jobs.filter(item => item.task.id === args.id).map(item => item.run);
    return { get_tour: { seen: true }, load_workspace: null, runtime_status: { platform: 'linux', harnesses: [{ id: 'codex', label: 'Codex', installed: true }] }, get_activity_metrics: { records: [] }, list_local_sessions: { sessions: [] } }[command] ?? [];
  } } };
});
await page.goto(process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420');
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
const nav = page.locator('.nav-item[data-view="jobs"]');
await nav.click();
const inbox = page.locator('#job-inbox'), items = inbox.locator('.job-inbox-item'), dot = page.locator('.jobs-unseen-dot');
await items.first().waitFor();
// Newest first, from Scheduled and Completed alike, five at a time.
assert.equal(await inbox.locator('.job-inbox-count').innerText(), '6');
assert.deepEqual(await items.locator('strong').allInnerTexts(), ['Draft release notes', 'Nightly dependency check', 'Check the backups', 'Review One', 'Review Two']);
assert.match(await items.nth(1).innerText(), /Two packages have updates\.[\s\S]*Succeeded/);
assert.match(await items.nth(2).innerText(), /Could not reach the server\.[\s\S]*Failed/);
await inbox.getByRole('button', { name: 'Show all 6' }).click();
assert.equal(await items.count(), 6);
// The table marks the same jobs.
await page.locator('.job-filter.is-scheduled').click();
assert.equal(await page.locator('.job-table-row.is-unread', { hasText: 'Nightly' }).locator('.job-new-pill').count(), 1);
await page.screenshot({ path: `${output}/inbox.png` });
// One at a time.
await inbox.getByRole('button', { name: 'Mark Draft release notes as read' }).click();
assert.equal(await items.count(), 5);
// Opening one reads it.
await items.first().locator('.job-inbox-open').click();
await page.locator('#job-heading').waitFor();
await nav.click();
await page.waitForFunction(() => document.querySelectorAll('.job-inbox-item').length === 4);
assert.equal(await page.locator('.job-table-row.is-unread').count(), 0);
// All at once, with a way back.
await inbox.getByRole('button', { name: 'Mark all as read' }).click();
assert.match(await inbox.innerText(), /Marked 4 as read\s*Undo/);
assert.equal(await dot.isVisible(), false);
await page.screenshot({ path: `${output}/cleared.png` });
await inbox.getByRole('button', { name: 'Undo' }).click();
assert.equal(await items.count(), 4);
assert.equal(await dot.isVisible(), true);
await page.setViewportSize({ width: 420, height: 900 });
await page.screenshot({ path: `${output}/narrow.png` });
assert.equal(await inbox.evaluate(node => node.scrollWidth <= node.clientWidth), true);
await inbox.getByRole('button', { name: 'Mark all as read' }).click();
// Still read after a restart.
await page.reload();
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await nav.evaluate(node => node.click());
await page.locator('.job-table-row').first().waitFor();
assert.equal(await inbox.isVisible(), false);
assert.deepEqual(errors, []);
console.log(`New results browser check passed. Screenshots in ${output}`);
await browser.close();
