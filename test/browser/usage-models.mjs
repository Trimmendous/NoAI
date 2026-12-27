// Dashboard › Usage history (per-agent chips, limits, columns) and Models ›
// Graph (selecting a model opens its details card), and the Account window's
// sources. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-usage-models';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = Math.floor(Date.now() / 1000), H = 3600;
  if (!localStorage.getItem('noai.limitHistory')) {
    const cycles = (count, hours, peak) => Array.from({ length: count }, (_, i) => { const end = now - H - (count - 1 - i) * hours * 1.6 * H; return { start: end - hours * H, end, peak: peak(i), limit: null }; });
    localStorage.setItem('noai.limitHistory', JSON.stringify({
      'codex|codex · 5-hour limit': { provider: 'codex', providerLabel: 'Codex', label: 'codex · 5-hour limit', windowSeconds: 5 * H, unit: '', cycles: cycles(18, 5, i => [28, 26, 41, 2, 80, 97][i % 6]), current: { start: now - H, resetsAt: now + 4 * H, peak: 11 } },
      'codex|codex · Weekly limit': { provider: 'codex', providerLabel: 'Codex', label: 'codex · Weekly limit', windowSeconds: 168 * H, unit: '', cycles: [], current: { start: now - 100 * H, resetsAt: now + 68 * H, peak: 41 } },
      'claude|Weekly limit': { provider: 'claude', providerLabel: 'Claude Code', label: 'Weekly limit', windowSeconds: 168 * H, unit: '', cycles: [], current: { start: now - 160 * H, resetsAt: now + 8 * H, peak: 19 } },
    }));
    localStorage.setItem('noai.modelsView', 'graph');
  }
  const records = Array.from({ length: 160 }, (_, i) => ['codex', 'claude'].map(harness => ({ id: `${harness}${i}`, at: now - i * H - 60, runId: `${harness}-${i}`, harness, model: harness === 'codex' ? `gpt-test-${i % 3}` : 'claude-test', type: 'usage', usage: { kind: 'tokens', scope: 'turn', inputTokens: 40000, outputTokens: 2000 } }))).flat();
  window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (command, args) => {
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return null;
      case 'runtime_status': return { platform: 'linux', harnesses: [{ id: 'codex', label: 'Codex', installed: true, version: '1.2.3', path: '/usr/bin/codex',
        usageSources: [{ text: 'Codex gets them from OpenAI.', command: 'https://chatgpt.com/backend-api/wham/usage' }, { text: 'Compare them on your usage page.', url: 'https://chatgpt.com/settings/usage' }],
        releases: { title: 'Where new versions and release notes come from', summary: 'Compared with GitHub.', steps: [{ text: 'The latest version number and its release notes.', url: 'https://api.github.com/repos/openai/codex/releases/latest' }] } }, { id: 'claude', label: 'Claude Code', installed: true }] };
      case 'get_harness_models': return args.harness === 'codex' ? Array.from({ length: 12 }, (_, i) => ({ id: `gpt-test-${i}`, label: `GPT Test ${i}` })) : [{ id: 'claude-test', label: 'Claude Test' }];
      case 'get_provider_usage': return [{ id: 'codex', label: 'Codex', plan: 'Plus', source: 'provider', status: 'available', fetchedAt: now, windows: [{ label: 'Weekly limit', usedPercent: 41, resetsAt: now + 68 * H, windowSeconds: 168 * H }] }];
      case 'open_web_link': window.opened = args.url; return null;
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
const open = view => page.locator(`.nav-item[data-view="${view}"]`).first().evaluate(n => n.click());

// ---- Usage history: on without any setup.
await open('home');
const history = page.locator('#limit-history');
const codex = history.locator('.usage-history-card[data-provider="codex"]'), claude = history.locator('.usage-history-card[data-provider="claude"]');
await codex.waitFor();
await claude.waitFor();
await history.scrollIntoViewIfNeeded();
await history.screenshot({ path: `${output}/usage-1.png` });
assert.match(await claude.innerText(), /19%\s*used so far in this window/);
assert.match(await codex.innerText(), /11%\s*used so far in this window\s*\d+%\s*used on average in finished windows/);
assert.match(await history.locator('.usage-history-total').innerText(), /used together/);
// The keyboard walks the columns and the readout follows.
const columns = codex.locator('.usage-history-column');
assert.ok(await columns.count() > 10);
assert.equal(await codex.locator('.usage-history-column[tabindex="0"]').count(), 1);
await columns.last().focus();
assert.match(await codex.locator('.usage-history-readout').innerText(), /\(now\)\s*11% used so far/);
await page.keyboard.press('Home');
assert.equal(await columns.first().evaluate(node => node === document.activeElement), true);
await columns.nth(3).hover();
assert.equal(await columns.nth(3).evaluate(node => node.classList.contains('is-active')), true);
// Another limit of the same agent, then the agent switched off; both are remembered.
await codex.getByLabel('Codex limit').selectOption({ label: 'Weekly' });
assert.match(await codex.innerText(), /41%/);
await history.getByRole('button', { name: 'Codex', exact: true }).click();
assert.equal(await codex.count(), 0);
assert.equal(await history.locator('.usage-history-total').isVisible(), false);
await page.reload();
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await open('home');
await claude.waitFor();
assert.equal(await codex.count(), 0);
await history.getByRole('button', { name: 'Codex', exact: true }).click();
assert.match(await codex.innerText(), /41%/);
await codex.getByLabel('Codex limit').selectOption({ label: '5-hour' });

// ---- Models graph: a model opens its card.
await open('models');
const card = page.locator('.flock-details:visible');
const node = page.getByRole('button', { name: /^GPT Test 1, / });
await node.click();
await card.getByText('gpt-test-1', { exact: true }).waitFor();
assert.match(await card.innerText(), /GPT Test 1\s[\s\S]*tokens in the last 30 days/);
await card.getByRole('button', { name: 'Chat with this model' }).waitFor();
await page.waitForTimeout(800); // let the drawing animations finish
await page.screenshot({ path: `${output}/graph-1.png` });
// A refresh keeps the card; Escape closes it and returns to the model.
await page.locator('#models-refresh').click();
await page.waitForFunction(() => !document.querySelector('#models-refresh').disabled);
await card.getByText('gpt-test-1', { exact: true }).waitFor();
await node.focus();
await page.keyboard.press('Escape');
assert.equal(await card.count(), 0);
await page.keyboard.press('Enter');
await card.waitFor();
await card.getByRole('button', { name: 'Close' }).click();
assert.equal(await node.evaluate(item => item === document.activeElement), true);
// The agent in the middle lists its models, and each opens in turn.
await page.getByRole('button', { name: 'Codex, 12 models' }).click();
await card.locator('.flock-model-item').first().click();
await card.locator('.flock-id').waitFor();
// So do the rows below the graph.
await page.locator('.ui-row', { hasText: 'GPT Test 7' }).click();
await card.getByText('gpt-test-7', { exact: true }).waitFor();
// Flocks still open the same card.
await page.locator('input[name="models-view"][value="flocks"]').evaluate(n => n.click());
await page.locator('.flock-tag').first().dispatchEvent('click');
await card.locator('.flock-model-item').first().click();
await card.locator('.flock-id').waitFor();

// And so do the solar systems: planets, the sun, and the sun's own list.
await page.locator('input[name="models-view"][value="solar"]').evaluate(n => n.click());
const planet = page.locator('.solar-planet[aria-label^="GPT Test 1,"]'), sun = page.getByRole('button', { name: 'Codex, 12 models' });
await planet.dispatchEvent('click');
await card.getByText('gpt-test-1', { exact: true }).waitFor();
assert.match(await card.innerText(), /GPT Test 1\s[\s\S]*tokens in the last 30 days/);
await card.getByRole('button', { name: 'Chat with this model' }).waitFor();
await page.waitForTimeout(400);
await page.screenshot({ path: `${output}/solar-1.png` });
await card.getByRole('button', { name: 'Close and let the planets move on' }).click();
assert.equal(await card.count(), 0);
assert.equal(await planet.evaluate(node => node === document.activeElement), true);
// It keeps the keyboard as it passes behind the sun and back.
const side = () => planet.evaluate(node => [...node.parentNode.parentNode.children].indexOf(node.parentNode));
const before = await side();
await page.mouse.move(5, 5); // hovering slows them down
for (let i = 0; i < 60 && await side() === before; i++) await page.waitForTimeout(250);
assert.notEqual(await side(), before);
assert.equal(await planet.evaluate(node => node === document.activeElement), true);
await sun.dispatchEvent('click');
await card.locator('.flock-model-item').first().waitFor();
await page.waitForTimeout(400);
await page.screenshot({ path: `${output}/solar-2-sun.png` });
await card.locator('.flock-model-item').first().click();
await card.locator('.flock-id').waitFor();
await page.keyboard.press('Escape');
assert.equal(await card.count(), 0);

// ---- The Account window writes out where usage and new versions come from.
await open('accounts');
await page.locator('.account-panel, .account-card', { hasText: 'Codex' }).first().locator('h3').click();
const account = page.locator('#account-dialog');
const numbers = account.locator('.account-section', { hasText: 'Where these numbers come from' });
assert.match(await numbers.innerText(), /From the provider[\s\S]*https:\/\/chatgpt\.com\/backend-api\/wham\/usage[\s\S]*https:\/\/chatgpt\.com\/settings\/usage/);
const versions = account.locator('.account-section', { hasText: 'Where new versions and release notes come from' });
await versions.getByRole('button', { name: 'https://api.github.com/repos/openai/codex/releases/latest' }).click();
assert.equal(await page.evaluate(() => window.opened), 'https://api.github.com/repos/openai/codex/releases/latest');
await account.screenshot({ path: `${output}/account.png` });
await account.locator('#account-done').click();
await open('models');

// ---- Narrow and dark.
await page.locator('input[name="models-view"][value="graph"]').evaluate(n => n.click());
await page.setViewportSize({ width: 420, height: 900 });
await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
await page.getByRole('button', { name: /^GPT Test 1, / }).click();
await card.waitFor();
await page.screenshot({ path: `${output}/graph-2-narrow.png` });
await open('home');
await codex.waitFor();
assert.equal(await history.evaluate(node => node.scrollWidth <= node.clientWidth), true, 'usage history fits a narrow window');
await history.screenshot({ path: `${output}/usage-2-narrow.png` });
assert.deepEqual(errors, []);
console.log(`Usage history and model graph browser check passed. Screenshots in ${output}`);
await browser.close();
