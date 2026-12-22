// Accounts › right-click a card › Set limits: add a 5-hour token limit with
// weights, see it as a bar on the card, reset it and delete it. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-limits';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  window.calls = [];
  window.saved = [];
  const report = () => (window.saved.length ? { ollama: { limits: window.saved, windows: window.saved.flatMap(limit => (limit.tokens ? [{ limitId: limit.id, label: 'Your 5-hour limit for llama · tokens', unit: 'tokens', usedPercent: 92, remaining: limit.tokens * 0.08, limit: limit.tokens, resetsAt: Math.floor(Date.now() / 1000) + 3600, windowSeconds: 18000 }] : [])) } } : {});
  window.__TAURI__ = {
    event: { listen: async () => () => {}, emitTo: async () => {} },
    core: { invoke: async (command, args) => {
      window.calls.push({ command, args });
      switch (command) {
        case 'get_tour': return { seen: true };
        case 'load_workspace': return { conversations: [], preferences: {} };
        case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'ollama', label: 'Ollama', installed: true, version: '0.13.0' }] };
        case 'harness_models': return [{ id: 'llama3:8b', label: 'llama3:8b' }];
        case 'get_custom_limits': return report();
        case 'set_custom_limits': window.saved = args.limits; return args.limits;
        case 'reset_custom_limit': return null;
        case 'get_rate_gates': return {};
        case 'get_activity_metrics': return { records: [] };
        case 'list_local_sessions': return { sessions: [] };
        case 'save_workspace': return null;
        default: return [];
      }
    } },
  };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('.nav-item[data-view="accounts"]').first().evaluate(n => n.click());
const card = page.locator('.account-panel', { hasText: 'Ollama' });
await card.waitFor();
await card.locator('h3').click({ button: 'right' });
await page.getByRole('menuitem', { name: 'Set limits…' }).click();
await page.locator('#limits-dialog[open]').waitFor();
// No limits yet: the form opens straight away.
assert.equal(await page.locator('#limits-editor').isVisible(), true);
await page.locator('#limit-model').fill('llama');
await page.locator('#limit-tokens').fill('200000');
await page.locator('.limits-weights summary').click();
await page.locator('#limit-weight-cached').fill('0.1');
await page.locator('#limit-weight-output').fill('4');
await page.screenshot({ path: `${output}/limits-1-form.png` });
await page.locator('#limit-save').click();
await page.locator('.limits-item').waitFor();
const saved = await page.evaluate(() => window.calls.find(c => c.command === 'set_custom_limits').args);
assert.equal(saved.harness, 'ollama');
assert.equal(saved.limits.length, 1);
const [limit] = saved.limits;
assert.deepEqual([limit.model, limit.tokens, limit.requests, limit.everySeconds, limit.weights], ['llama', 200000, undefined, 18000, { input: 1, cached: 0.1, output: 4 }]);
assert.ok(limit.anchor > Date.now() / 1000, 'the next reset defaults to the end of a window starting now');
assert.match(await page.locator('.limits-item').innerText(), /200K tokens per 5-hour window · llama only · cached input ×0\.1 · output ×4/);
await page.screenshot({ path: `${output}/limits-2-list.png` });
await page.locator('.limits-item').getByRole('button', { name: 'Reset now' }).click();
await page.waitForFunction(() => window.calls.some(c => c.command === 'reset_custom_limit'));
assert.deepEqual(await page.evaluate(() => window.calls.find(c => c.command === 'reset_custom_limit').args), { harness: 'ollama', id: limit.id });
await page.locator('#limits-close').click();
// The card shows the limit as a bar.
const bars = card.locator('.account-custom-limits');
await bars.waitFor();
assert.match(await bars.innerText(), /5-hour limit for llama[\s\S]*184K of 200K tokens/);
await page.screenshot({ path: `${output}/limits-3-card.png` });
// Edit from the card, then delete.
await bars.getByRole('button', { name: 'Edit' }).click();
await page.locator('#limits-dialog[open]').waitFor();
await page.locator('.limits-item').getByRole('button', { name: 'Delete' }).click();
await page.locator('.limits-empty').waitFor();
assert.deepEqual(await page.evaluate(() => window.saved), []);
assert.deepEqual(errors, []);
console.log(`Custom limits browser check passed. Screenshots in ${output}`);
await browser.close();
