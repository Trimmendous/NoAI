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
// The failure stands on its own; the rest are newest first, one extra is shown rather than folded.
const alert = page.locator('.job-alert');
assert.match(await alert.innerText(), /Failed[\s\S]*Unread[\s\S]*Check the backups[\s\S]*Could not reach the server\./);
assert.match(await inbox.locator('h3').innerText(), /Other unread results\s*5/);
assert.deepEqual(await items.locator('strong').allInnerTexts(), ['Draft release notes', 'Nightly dependency check', 'Review One', 'Review Two', 'Review Three']);
assert.match(await page.locator('.job-filter.is-unread').innerText(), /Unread\s*6/);
assert.equal(await items.count(), 5);
// The week marks the same jobs.
assert.equal(await page.locator('.job-week-row.is-unread', { hasText: 'Nightly' }).count(), 1);
await page.screenshot({ path: `${output}/inbox.png` });
// Reading a one-time failure clears its card; it stays in the list.
await alert.getByRole('button', { name: 'Mark as read' }).click();
assert.equal(await alert.count(), 0);
await page.locator('.job-week-row.is-you', { hasText: 'Check the backups' }).waitFor();
// One at a time.
await inbox.getByRole('button', { name: 'Mark Draft release notes as read' }).click();
assert.equal(await items.count(), 4);
// Opening one reads it.
await items.first().locator('.job-inbox-open').click();
await page.locator('#job-heading').waitFor();
await nav.click();
await page.waitForFunction(() => document.querySelectorAll('.job-inbox-item').length === 3);
assert.equal(await page.locator('.job-week-row.is-unread', { hasText: 'Nightly' }).count(), 0);
// All at once, with a way back.
await inbox.getByRole('button', { name: 'Mark all as read' }).click();
assert.match(await inbox.innerText(), /Marked 3 as read\s*Undo/);
assert.equal(await dot.isVisible(), false);
await page.screenshot({ path: `${output}/cleared.png` });
await inbox.getByRole('button', { name: 'Undo' }).click();
assert.equal(await items.count(), 3);
assert.equal(await dot.isVisible(), true);
await page.setViewportSize({ width: 420, height: 900 });
await page.screenshot({ path: `${output}/narrow.png` });
assert.equal(await inbox.evaluate(node => node.scrollWidth <= node.clientWidth), true);
await inbox.getByRole('button', { name: 'Mark all as read' }).click();
// Still read after a restart.
await page.reload();
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await nav.evaluate(node => node.click());
await page.locator('.job-week-row').first().waitFor();
assert.equal(await inbox.isVisible(), false);
assert.deepEqual(errors, []);
console.log(`New results browser check passed. Screenshots in ${output}`);
await browser.close();
