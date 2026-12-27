// Settings › Search: finds sections, groups, rows and choices by name, everyday
// words and descriptions, then opens and highlights them. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-settings-search';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(() => {
  window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async command => ({
    get_tour: { seen: true }, load_workspace: null, runtime_status: { platform: 'linux', harnesses: [] }, get_activity_metrics: { records: [] }, list_local_sessions: { sessions: [] },
  }[command] ?? []) } };
});
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.keyboard.press('Control+,');
const search = page.locator('#settings-search'), results = page.locator('#settings-results .settings-nav-item'), found = page.locator('.is-found');
assert.equal(await search.evaluate(node => node === document.activeElement), true, 'the shortcut lands in the search box');

// Everyday words, across sections; the list of sections gives way to results.
await search.fill('dark mode');
assert.match(await results.first().innerText(), /Theme\s+Appearance/);
assert.equal(await page.locator('#settings-nav').isVisible(), false);
await search.fill('job');
assert.ok(new Set(await results.locator('small').allInnerTexts()).size > 3, 'results come from several sections');
await page.screenshot({ path: `${output}/results.png` });

// Enter opens the setting, highlights it and focuses its switch without changing it.
await search.fill('wake');
await page.keyboard.press('Enter');
await page.locator('#settings-automation').waitFor();
assert.match(await found.innerText(), /Wake the computer/);
await search.fill('animations');
const before = await page.locator('#motion-setting').isChecked();
await page.keyboard.press('Enter');
assert.equal(await page.locator('#motion-setting').evaluate(node => node === document.activeElement), true);
assert.equal(await page.locator('#motion-setting').isChecked(), before);
await page.screenshot({ path: `${output}/found.png` });

// A row that waits for another switch opens its group instead.
await search.fill('federal holidays');
await results.first().click();
assert.match(await found.innerText(), /Off hours/);
// Erase is found, never pressed.
await search.fill('uninstall');
await page.keyboard.press('Enter');
await page.locator('#settings-privacy').waitFor();
assert.equal(await page.locator('dialog[open]').count(), 0);
// Arrow keys choose; nothing found says so; Escape clears, then leaves.
await search.fill('notifications');
await page.keyboard.press('ArrowDown');
assert.equal(await results.nth(1).getAttribute('aria-selected'), 'true');
await search.fill('zzzz');
assert.match(await page.locator('#settings-search-status').innerText(), /No settings match “zzzz”/);
await page.keyboard.press('Escape');
assert.equal(await page.locator('#settings-nav').isVisible(), true);
await page.keyboard.press('Escape');
assert.equal(await page.locator('#view-settings').isVisible(), false);

// ⌘K finds settings too.
await page.keyboard.press('Control+k');
await page.locator('#palette-input').fill('text size');
await page.keyboard.press('Enter');
await page.locator('#settings-appearance').waitFor();
assert.match(await found.locator('..').innerText(), /Text size/);

await page.setViewportSize({ width: 420, height: 900 });
await search.fill('usage');
await results.first().waitFor();
await page.screenshot({ path: `${output}/narrow.png` });
assert.deepEqual(errors, []);
console.log(`Settings search browser check passed. Screenshots in ${output}`);
await browser.close();
