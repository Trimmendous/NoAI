// Dashboard › Cost: estimated at API list prices from the tokens agents
// report, a recorded cost used as is, local models free, unknown models
// marked. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-cost';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = Math.floor(Date.now() / 1000);
  const usage = (id, harness, model, tokens, cost) => ({ id, at: now - 3600, runId: `run-${id}`, harness, model, type: 'usage', usage: { kind: 'tokens', scope: 'turn', ...tokens }, ...(cost ? { cost: { kind: 'recorded', scope: 'turn', currency: 'USD', amount: cost } } : {}) });
  const records = [
    // 100K fresh input + 1M cached + 50K written + 20K output on Sonnet: 0.3 + 0.3 + 0.1875 + 0.3 = $1.0875
    usage('a', 'claude', 'claude-sonnet-4-5', { inputTokens: 1150000, cacheReadTokens: 1000000, cacheWriteTokens: 50000, outputTokens: 20000 }),
    usage('b', 'claude', 'claude-sonnet-4-5', { inputTokens: 10, outputTokens: 10 }, 2),
    usage('c', 'ollama', 'qwen3', { inputTokens: 5000, outputTokens: 500 }),
    usage('d', 'codex', 'my-finetune', { inputTokens: 5000, outputTokens: 500 }),
  ];
  window.priceCalls = [];
  window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (command, args) => {
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return null;
      case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true }, { id: 'ollama', label: 'Ollama', installed: true }, { id: 'codex', label: 'Codex', installed: true }] };
      case 'get_activity_metrics': return { records };
      case 'get_model_prices':
        window.priceCalls.push(args.models);
        return { fetched: now - 600, source: 'LiteLLM', models: {
          'claude/claude-sonnet-4-5': { kind: 'priced', listed: 'claude-sonnet-4-5', price: { i: 3, o: 15, cr: 0.3, cw: 3.75 } },
          'ollama/qwen3': { kind: 'free' },
          'codex/my-finetune': { kind: 'unknown' },
        } };
      case 'list_local_sessions': return { sessions: [] };
      default: return [];
    }
  } } };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('[data-view="home"]').first().evaluate(n => n.click());
await page.locator('input[name="metrics-range"][value="all"]').evaluate(n => { n.checked = true; n.dispatchEvent(new Event('change', { bubbles: true })); });
const tile = page.locator('.metrics-stat', { hasText: 'Cost' });
await page.waitForFunction(() => /\$3\.09/.test(document.querySelector('#metrics-totals')?.innerText || ''));
const text = await tile.innerText();
assert.match(text, /≈ \$3\.09/, 'estimated $1.09 + recorded $2.00');
assert.match(text, /At API prices · estimated from tokens · 1 report without a price/);
assert.match(await tile.locator('.metrics-stat-value').getAttribute('title'), /LiteLLM[\s\S]*subscription/);
const models = await page.evaluate(() => window.priceCalls.flat().map(item => `${item.harness}/${item.model}`).sort());
assert.deepEqual(models, ['claude/claude-sonnet-4-5', 'codex/my-finetune', 'ollama/qwen3'], 'each model is asked for once');
const cells = await page.locator('#metrics-breakdown tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText)));
const cost = model => cells.find(row => row[1] === model).at(-1);
assert.equal(cost('claude-sonnet-4-5'), '≈ $3.09');
assert.equal(cost('qwen3'), 'Free (local)');
assert.equal(cost('my-finetune'), 'No price');
await page.locator('.metrics-daily-section > summary').click();
assert.match(await page.locator('#metrics-daily').innerText(), /\$3\.09/);
await page.locator('#metrics-totals').screenshot({ path: `${output}/cost-tile.png` });
assert.deepEqual(errors, []);
await browser.close();
console.log(`Cost browser check passed. Screenshots in ${output}`);
