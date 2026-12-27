// Dashboard › the harness/model table pages through long lists
// instead of growing without end. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-dashboard-pages';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = Math.floor(Date.now() / 1000);
  // 25 models over 40 days: 25 table rows.
  const records = Array.from({ length: 40 }, (_, day) => Array.from({ length: day < 25 ? 2 : 1 }, (_, i) => {
    const model = `model-${String((day + i * 13) % 25).padStart(2, '0')}`;
    return { id: `r${day}-${i}`, at: now - day * 86400 - 60, runId: `run-${day}-${i}`, harness: 'codex', model, type: 'usage', usage: { kind: 'tokens', scope: 'turn', inputTokens: 1000 + day, cacheReadTokens: 10, outputTokens: 100 } };
  })).flat();
  window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async command => {
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return null;
      case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'codex', label: 'Codex', installed: true }] };
      case 'get_activity_metrics': return { records };
      case 'list_local_sessions': return { sessions: [] };
      default: return [];
    }
  } } };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('[data-view="home"]').first().evaluate(n => n.click());
await page.locator('#metrics-range').selectOption('all');
const rows = page.locator('#metrics-breakdown tr');
await page.waitForFunction(() => document.querySelectorAll('#metrics-breakdown tr').length === 10);
const pagerNav = page.locator('#metrics-breakdown-pager');
assert.match(await pagerNav.innerText(), /1–10 of 25 rows/);
const first = await rows.first().innerText();
await pagerNav.getByRole('button', { name: 'Next ›' }).click();
assert.match(await pagerNav.innerText(), /11–20 of 25 rows/);
assert.notEqual(await rows.first().innerText(), first);
await pagerNav.getByRole('button', { name: 'Last page' }).click();
assert.match(await pagerNav.innerText(), /21–25 of 25 rows/);
assert.equal(await rows.count(), 5);
await pagerNav.scrollIntoViewIfNeeded();
await page.screenshot({ path: `${output}/breakdown-last.png` });
// A new filter starts the table at page 1 again.
await page.locator('#metrics-range').selectOption('30d');
await page.waitForFunction(() => /^1–/.test(document.querySelector('#metrics-breakdown-pager .run-pager-label')?.textContent || '1–'));
// The time frame is a dropdown: custom dates appear only when chosen, and the choice is remembered.
const range = page.locator('#metrics-range');
assert.deepEqual(await range.locator('option').allInnerTexts(), ['Last 24 hours', 'Last 7 days', 'Last 30 days', 'Last 90 days', 'All time', 'Custom dates…']);
assert.equal(await page.getByLabel('Time frame', { exact: true }).and(range).count(), 1, 'the dropdown is named by its label');
assert.equal(await page.locator('#metrics-custom').isVisible(), false);
await page.evaluate(() => document.querySelector('main, .app-main')?.scrollTo(0, 0));
await page.screenshot({ path: `${output}/timeframe.png` });
await range.selectOption('custom');
await page.locator('#metrics-custom').waitFor({ state: 'visible' });
await page.locator('.dashboard-timeframe').scrollIntoViewIfNeeded();
await page.screenshot({ path: `${output}/timeframe-custom.png` });
await range.selectOption('90d');
await page.reload();
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
assert.equal(await range.inputValue(), '90d');
assert.deepEqual(errors, []);
console.log(`Dashboard pages browser check passed. Screenshots in ${output}`);
await browser.close();
