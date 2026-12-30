// The Jobs page: needs you, running and unread on top, then the week as a grid.
// The clock is fixed at Saturday Dec 26 2026, 2:20 PM. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-jobs-board';
await mkdir(output, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US', timezoneId: 'America/New_York' });
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-26T14:20:00-05:00'));
  await page.addInitScript(() => {
    const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime() / 1000, HOUR = 3600, DAY = 86400;
    const job = (id, title, status, intervalSeconds, nextRunAt, runStatus, startedAt, took, extra = {}, run = {}) => ({
      task: { id, title, prompt: 'Work', status, intervalSeconds, nextRunAt, harness: 'codex', lastRunId: runStatus ? `${id}-run` : null, lastResult: runStatus && runStatus !== 'running' ? 'x' : null, createdAt: at(1, 9), ...extra },
      runs: runStatus ? [...(run.earlier ? [{ runId: `${id}-old`, taskId: id, status: 'completed', startedAt: startedAt - DAY, finishedAt: startedAt - DAY + run.earlier, events: [] }] : []),
        { runId: `${id}-run`, taskId: id, status: runStatus, startedAt, scheduledAt: startedAt, finishedAt: took ? startedAt + took : null, events: [{ type: runStatus === 'failed' ? 'error' : 'text', text: run.text || 'Done.' }], retryAt: run.retryAt }] : [],
    });
    window.jobs = [
      job('backups', 'Check the backups', 'scheduled', 6 * HOUR, at(26, 18), 'failed', at(26, 12), 360, {}, { text: 'Could not reach the backup server.' }),
      job('suite', 'Run the full test suite', 'running', 4 * HOUR, null, 'running', at(26, 14, 12), 0, {}, { earlier: 540 }),
      job('nightly', 'Nightly dependency check', 'scheduled', DAY, at(27, 2), 'completed', at(26, 2), 300),
      job('digest', 'Morning reading list', 'scheduled', DAY, at(27, 7), 'completed', at(26, 7), 300),
      job('weekly', 'Weekly cost report', 'scheduled', 7 * DAY, at(28, 10), 'completed', at(21, 10), 300),
      job('access', 'Review who has access', 'scheduled', 90 * DAY, at(26, 9) + 9 * DAY, null),
      job('quarter', 'Watch the queue', 'scheduled', 900, at(26, 14, 30), 'completed', at(26, 14, 15), 60),
      job('off', 'Tidy old branches', 'paused', 30 * DAY, at(30, 9), null),
      job('triage', 'Sort new GitHub issues', 'paused', 7 * DAY, at(23, 9), null),
      job('held', 'Send the holiday note', 'paused', null, at(28, 9), null),
      job('night', 'Rebuild the search index', 'scheduled', DAY, at(26, 22), null, 0, 0, { offHoursOnly: true }),
      job('move', 'Move settings to the new format', 'running', null, null, 'running', at(26, 13, 54), 0),
      job('slow', 'Investigate slow sign-in', 'running', null, null, 'waiting', at(26, 13), 0, {}, { retryAt: at(26, 16, 45) }),
      job('video', 'Record the demo video', 'scheduled', null, at(27, 9), null),
      job('invoice', 'Prepare the January invoice', 'scheduled', null, at(26, 9) + 6 * DAY, null),
      job('domain', 'Renew the domain name', 'scheduled', null, at(26, 9) + 19 * DAY, null),
      job('cert', 'Replace the security certificate', 'scheduled', null, at(26, 9) + 400 * DAY, null),
      job('notes', 'Draft release notes', 'completed', null, null, 'completed', at(26, 14), 360),
      ...Array.from({ length: 29 }, (_, i) => job(`done-${i}`, `Old task ${i + 1}`, i % 3 ? 'completed' : 'cancelled', i % 3 ? null : DAY, null, 'completed', at(24 - i, 9), 300)),
    ];
    // Two runs of one job, a run known only by its session, and one with nothing but its own saved events.
    const usage = (inputTokens, outputTokens) => ({ kind: 'tokens', scope: 'turn', inputTokens, outputTokens });
    const run = id => window.jobs.find(item => item.task.id === id).runs.at(-1);
    window.metrics = [
      { id: 1, runId: 'suite-old', harness: 'codex', model: 'gpt-test', type: 'usage', at: at(25, 14), usage: usage(1000000, 100000) },
      { id: 2, runId: 'suite-run', harness: 'codex', model: 'gpt-test', type: 'usage', at: at(26, 14), usage: usage(500000, 0) },
      { id: 3, runId: 'local:codex:s-1', sessionId: 's-1', harness: 'codex', model: 'no-such-model', type: 'usage', at: at(26, 7), usage: usage(2000, 500) },
    ];
    run('digest').events.push({ type: 'session', resumeId: 's-1' });
    run('notes').events.push({ type: 'usage', model: 'gpt-test', usage: usage(100000, 0) });
    if (!localStorage.getItem('noai.seenJobRuns')) localStorage.setItem('noai.seenJobRuns', JSON.stringify(Object.fromEntries(window.jobs.filter(item => item.task.lastRunId && !['backups', 'nightly', 'notes'].includes(item.task.id)).map(item => [item.task.id, item.task.lastRunId]))));
    window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (command, args) => {
      if (command === 'list_scheduled_tasks') return structuredClone(window.jobs.map(item => item.task));
      if (command === 'resume_scheduled_task') { const { task } = window.jobs.find(item => item.task.id === args.id); Object.assign(task, { status: 'scheduled', nextRunAt: task.nextRunAt + 7 * DAY }); return structuredClone(task); }
      if (command === 'get_scheduled_task_runs') return structuredClone(window.jobs.find(item => item.task.id === args.id)?.runs || []);
      return { get_tour: { seen: true }, load_workspace: null, runtime_status: { platform: 'linux', harnesses: [{ id: 'codex', label: 'Codex', installed: true }] }, get_activity_metrics: { records: window.metrics }, get_model_prices: { models: { 'codex/gpt-test': { kind: 'priced', price: { i: 2, o: 10 } } }, fetched: 0 }, list_local_sessions: { sessions: [] } }[command] ?? [];
    } } };
  });
  await page.goto(process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420');
  await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
  const show = () => page.locator('.nav-item[data-view="jobs"]').evaluate(node => node.click());
  await show();
  const row = title => page.locator('.job-week-row').filter({ hasText: title });
  const cells = title => row(title).locator('.job-band, .job-pad').allInnerTexts();
  await row('Check the backups').waitFor();
  await page.screenshot({ path: `${output}/light.png` });

  assert.match(await page.locator('.job-alert').innerText(), /Failed 12:06 PM[\s\S]*Could not reach the backup server\.[\s\S]*Every 6 hours[\s\S]*Try again/);
  assert.match(await page.locator('.job-week-head').innerText(), /Today\s*Sat 26, 2:20 PM/);
  assert.match(await page.locator('.job-live').first().innerText(), /Run the full test suite[\s\S]*started 2:12 PM[\s\S]*8 min so far, usually 9 min/);
  assert.deepEqual(await cells('Check the backups'), ['4 runs a day']);
  assert.match(await row('Check the backups').locator('.job-state').innerText(), /Failed\s*next 6 PM/);
  assert.match(await row('Run the full test suite').locator('.job-state').innerText(), /Running\s*next 6:12 PM/);
  assert.deepEqual(await cells('Nightly dependency check'), ['2 AM each day']);
  assert.deepEqual(await cells('Weekly cost report'), ['10 AM']);
  assert.deepEqual(await cells('Review who has access'), ['Mon, Jan 4']);
  assert.deepEqual(await cells('Watch the queue'), ['2:30 PM', '96 runs a day']);
  assert.deepEqual(await cells('Rebuild the search index'), ['Off hours', 'Off hours each day']);
  assert.match(await row('Investigate slow sign-in').innerText(), /Waiting until 4:45 PM/);
  assert.match((await cells('Replace the security certificate'))[0], /2028/);
  // What each job used: every run added up, at list prices.
  const used = title => row(title).locator('.job-week-used');
  await used('Run the full test suite').locator('b').waitFor();
  assert.deepEqual(await used('Run the full test suite').locator('b, small').allInnerTexts(), ['≈ $4.00', '1.6M tokens']);
  assert.match(await used('Run the full test suite').getAttribute('title'), /^All 2 runs: 1\.5M tokens in, 100K out\. \$4\.00\. Estimated/);
  assert.deepEqual(await used('Morning reading list').locator('b, small').allInnerTexts(), ['No price', '2.5K tokens']);
  assert.equal(await used('Weekly cost report').innerText(), 'Not reported');
  assert.equal(await used('Record the demo video').innerText(), '');
  await page.screenshot({ path: `${output}/used.png` });
  // A pad sits under its own day.
  const x = async locator => { const box = await locator.boundingBox(); return box.x + box.width / 2; };
  const monday = page.locator('.job-week-head > span').filter({ hasText: 'Mon' });
  assert.ok(Math.abs(await x(monday) - await x(row('Weekly cost report').locator('.job-pad'))) < 3);
  // Ended jobs have their own tab, newest first, a page at a time.
  const finished = page.locator('.job-week-section.is-finished'), pager = finished.locator('.job-pager');
  assert.equal(await finished.count(), 0);
  assert.equal(await page.getByRole('button', { name: /^Show \d+ more|^Show fewer/ }).count(), 0);
  await page.locator('.job-filter.is-finished').click();
  assert.equal(await finished.locator('.job-week-row').count(), 20);
  assert.match(await finished.locator('.job-week-row').first().innerText(), /Draft release notes[\s\S]*Succeeded\s*2:06 PM[\s\S]*≈ \$0\.20/);
  assert.match(await pager.innerText(), /1–20 of 30/);
  assert.equal(await page.getByRole('button', { name: 'Previous page' }).isDisabled(), true);
  await page.screenshot({ path: `${output}/finished.png` });
  await page.getByRole('button', { name: 'Next page' }).focus();
  await page.keyboard.press('Enter');
  assert.match(await pager.innerText(), /21–30 of 30/);
  assert.equal(await finished.locator('.job-week-row').count(), 10);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Previous page');
  // Searching the current jobs finds ended ones too.
  await page.locator('.job-filter.is-all').click();
  await page.locator('#job-search').fill('old task 1');
  await finished.waitFor();
  await page.locator('#job-search').fill('');
  // The keyboard keeps its place when the page is redrawn.
  await page.locator('[data-key="row:weekly"]').focus();
  await page.evaluate(() => { window.jobs.find(item => item.task.id === 'suite').runs.at(-1).events.push({ type: 'text', text: 'More output' }); });
  await page.locator('#scheduled-refresh').evaluate(node => node.click());
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'row:weekly');
  await page.locator('.job-filter.is-repeat').click();
  assert.equal(await page.locator('.job-week-row').count(), 10);
  await page.locator('.job-filter.is-all').click();
  await row('Weekly cost report').hover();
  await page.screenshot({ path: `${output}/hover.png` });
  await row('Weekly cost report').getByRole('button', { name: 'Pause' }).waitFor();

  const fits = () => page.evaluate(() => { const main = document.querySelector('.main-content'); return main.scrollWidth <= main.clientWidth; });
  // Text on the page's own colours stays readable in every theme.
  const contrast = () => page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const paint = colors => { context.fillStyle = '#000'; context.fillRect(0, 0, 1, 1); for (const color of colors) { context.fillStyle = color; context.fillRect(0, 0, 1, 1); } return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const light = rgb => { const [r, g, b] = rgb.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
    const low = [];
    for (const node of document.querySelectorAll('.job-alert strong, .job-alert-unread, .job-live small, .job-inbox small, .job-filter, .job-pad, .job-band, .job-state b, .job-week-paused span, .job-resume, .job-week-name :is(strong, small), .job-week-section > h3, .job-ran, .job-week-used :is(b, small), .job-live-actions button, .job-pager span')) {
      if (!node.checkVisibility()) continue;
      const behind = []; for (let at = node; at; at = at.parentElement) behind.unshift(getComputedStyle(at).backgroundColor);
      const back = light(paint(behind)), text = light(paint([...behind, getComputedStyle(node).color]));
      const ratio = (Math.max(back, text) + .05) / (Math.min(back, text) + .05);
      if (ratio < 4.5) low.push(`${node.className || node.tagName} "${node.textContent.slice(0, 24)}" ${ratio.toFixed(2)}`);
    }
    return [...new Set(low)];
  });
  const theme = value => page.evaluate(value => { const input = document.querySelector(`#theme-options input[value="${value}"]`); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
  for (const name of ['light', 'dark', 'matrix']) {
    await theme(name);
    await page.waitForTimeout(250);
    assert.deepEqual(await contrast(), [], `${name} contrast`);
    for (const width of [1280, 1000, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(100);
      assert.equal(await fits(), true, `${name} fits ${width}`);
      await page.screenshot({ path: `${output}/${name}-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  // Paused: one band over the week that says when it usually runs, with Resume on its end.
  const paused = title => row(title).locator('.job-week-paused').innerText();
  assert.equal(await paused('Sort new GitHub issues'), 'Paused, usually Wed 9 AM');
  assert.equal(await paused('Send the holiday note'), 'Paused, due Mon 9 AM');
  assert.equal(await paused('Tidy old branches'), 'Paused, usually 9 AM');
  const inBand = title => row(title).evaluate(node => { const band = node.querySelector('.job-week-paused').getBoundingClientRect(), button = node.querySelector('.job-resume').getBoundingClientRect(); return button.top >= band.top && button.bottom <= band.bottom && button.right <= band.right; });
  assert.equal(await inBand('Sort new GitHub issues'), true);
  await theme('light');
  await row('Sort new GitHub issues').hover();
  await page.waitForTimeout(250);
  await row('Sort new GitHub issues').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${output}/paused.png` });
  await page.setViewportSize({ width: 390, height: 900 });
  assert.equal(await inBand('Sort new GitHub issues'), true);
  await row('Sort new GitHub issues').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${output}/paused-390.png` });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Resume Sort new GitHub issues' }).click();
  await row('Sort new GitHub issues').locator('.job-week-paused').waitFor({ state: 'detached' });
  assert.deepEqual(await cells('Sort new GitHub issues'), ['9 AM']);
  // Repeating and one-time jobs page on their own.
  await page.evaluate(() => { for (let i = 0; i < 16; i++) for (const every of [86400, null]) window.jobs.push({ task: { ...window.jobs.find(item => item.task.id === (every ? 'access' : 'invoice')).task, id: `more-${i}-${every}`, title: `Extra ${i}`, intervalSeconds: every }, runs: [] }); });
  await page.locator('#scheduled-refresh').click();
  await page.locator('.is-repeat .job-pager').waitFor();
  assert.match(await page.locator('.job-week-section.is-repeat .job-pager').innerText(), /1–20 of 26/);
  assert.match(await page.locator('.job-week-section.is-once .job-pager').innerText(), /1–20 of 23/);
  await page.locator('.job-week-section.is-once').getByRole('button', { name: 'Next page' }).click();
  assert.match(await page.locator('.job-week-section.is-once .job-pager').innerText(), /21–23 of 23/);
  assert.match(await page.locator('.job-week-section.is-repeat .job-pager').innerText(), /1–20 of 26/);
  await page.evaluate(() => { window.jobs = window.jobs.filter(item => !item.task.id.startsWith('more-')); });
  await page.locator('#scheduled-refresh').click();
  await page.locator('.is-repeat .job-pager').waitFor({ state: 'detached' });
  // Narrow: the next run in words instead of the grid.
  await page.setViewportSize({ width: 390, height: 900 });
  assert.match(await row('Record the demo video').locator('.job-week-next').innerText(), /Tomorrow 9 AM/);
  assert.equal(await page.locator('.job-week-head').isVisible(), false);
  await page.locator('.job-filter.is-finished').click();
  await page.locator('#scheduled-refresh').click();
  const inside = await page.evaluate(() => { const strip = document.querySelector('#job-filters').getBoundingClientRect(), tab = document.querySelector('.job-filter.is-finished').getBoundingClientRect(); return tab.left >= strip.left - 1 && tab.right <= strip.right + 1; });
  assert.equal(inside, true);
  assert.deepEqual(errors, []);
  console.log(`Jobs board browser check passed. Screenshots in ${output}`);
} finally { await browser.close(); }
