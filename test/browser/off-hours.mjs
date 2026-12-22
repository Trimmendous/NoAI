// Settings › Automation › Off hours: turn on different hours per day, make
// Saturday all day, turn Sunday off, change Monday's times, and turn on US
// federal holidays. All IPC is synthetic; each save is echoed back.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-off-hours';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  window.automation = { notifyFinished: true, notifyProblems: true, notifyLimits: true, reservePercent: null, offHours: { enabled: true, startMinute: 1320, endMinute: 420 } };
  window.__TAURI__ = {
    event: { listen: async () => () => {}, emitTo: async () => {} },
    core: { invoke: async (command, args) => {
      switch (command) {
        case 'get_tour': return { seen: true };
        case 'load_workspace': return { conversations: [], preferences: {} };
        case 'runtime_status': return { platform: 'macos', harnesses: [] };
        case 'get_automation': return window.automation;
        case 'set_automation': window.automation = JSON.parse(JSON.stringify(args.input)); return window.automation;
        case 'get_rate_gates': case 'get_custom_limits': return {};
        case 'get_job_instructions': return { recurring: '', oneTime: '', summaryLog: true };
        case 'save_workspace': return null;
        default: return [];
      }
    } },
  };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('#open-settings').click();
await page.locator('.settings-nav-item[data-settings-section="automation"]').click();
await page.locator('#off-hours-per-day-row').waitFor();
assert.equal(await page.locator('#off-hours-days').isVisible(), false);
const off = () => page.evaluate(() => window.automation.offHours);

await page.locator('#off-hours-per-day').check();
await page.locator('#off-hours-days').waitFor();
assert.equal(await page.locator('#off-hours-times').isVisible(), false, 'the everyday window gives way to the days');
assert.deepEqual((await off()).days, Array(7).fill({ on: true, startMinute: 1320, endMinute: 420 }));
assert.deepEqual(await page.locator('.off-hours-day-name').allInnerTexts(), ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);

const day = index => page.locator(`.off-hours-day[data-day="${index}"]`);
await day(6).getByLabel('All day').check();
await page.waitForFunction(() => window.automation.offHours.days[6].startMinute === 0);
assert.equal(await day(6).locator('.off-hours-day-times').isVisible(), false);
await day(0).locator('#off-hours-day-0').uncheck();
await page.waitForFunction(() => !window.automation.offHours.days[0].on);
assert.equal(await day(0).getByLabel('All day').isVisible(), false);
await day(1).getByLabel('Monday start').fill('20:30');
await day(1).getByLabel('Monday start').blur();
await page.waitForFunction(() => window.automation.offHours.days[1].startMinute === 1230);
await page.locator('#off-hours-holidays').check();
await page.waitForFunction(() => window.automation.offHours.usHolidays === true);
const saved = await off();
assert.deepEqual(saved.days[6], { on: true, startMinute: 0, endMinute: 0 });
assert.deepEqual(saved.days[0], { on: false, startMinute: 1320, endMinute: 420 });
assert.deepEqual(saved.days[2], { on: true, startMinute: 1320, endMinute: 420 });
await page.locator('#settings-automation').screenshot({ path: `${output}/off-hours-days.png` });

// Back to one window for every day.
await page.locator('#off-hours-per-day').uncheck();
await page.waitForFunction(() => window.automation.offHours.days === null);
assert.equal(await page.locator('#off-hours-times').isVisible(), true);
assert.equal(await page.locator('#off-hours-days').isVisible(), false);
assert.deepEqual(errors, []);
await browser.close();
console.log(`Off hours browser check passed. Screenshots in ${output}`);
