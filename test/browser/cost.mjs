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
  const usage = (id, harness, model, tokens, cost) => ({ id, at: now - 3600, runId: `run-${id}`, sessionId: `s-${harness}`, harness, model, type: 'usage', usage: { kind: 'tokens', scope: 'turn', ...tokens }, ...(cost ? { cost: { kind: 'recorded', scope: 'turn', currency: 'USD', amount: cost } } : {}) });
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
      case 'list_local_sessions': return { sessions: [['claude', 'claude-sonnet-4-5'], ['ollama', 'qwen3'], ['codex', 'my-finetune'], ['gemini', 'gemini-2.5-pro']].map(([harness, model], i) => ({
        id: `local-${harness}`, harness, sessionId: `s-${harness}`, model, title: `${harness} session`, projectPath: '/tmp/demo', startedAt: now - 7200, updatedAt: now - 3600 - i, messageCount: 4, tokens: { input: 1000, output: 100 },
      })) };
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
// Where the money goes: estimates split by kind of token, reported costs as one slice.
const legend = async () => page.locator('.cost-donut-legend li').evaluateAll(items => items.map(item => item.innerText.replace(/\s+/g, ' ').trim()));
assert.deepEqual(await legend(), [
  'Reported by agents (not split) $2.00 65%',
  'Fresh input $0.30 9.7%',
  'Cache reads $0.30 9.7%',
  'Output $0.30 9.7%',
  'Cache writes $0.19 6.1%',
]);
assert.equal(await page.locator('.cost-slice').count(), 5);
await page.locator('.cost-slice.series-cacheWrite').hover();
assert.match(await page.locator('.cost-donut-readout').innerText(), /Cache writes: \$0\.19 · 6\.1% of \$3\.09/);
assert.match(await page.locator('.cost-donut-note').innerText(), /1 report has no price/);
await page.locator('.metrics-cost-figure').screenshot({ path: `${output}/cost-donut.png` });
// Its own harness filter: Ollama alone is free.
await page.locator('#metrics-cost-harness').selectOption('ollama');
assert.match(await page.locator('#metrics-cost-split').innerText(), /No cost for this selection/);
assert.match(await page.locator('#metrics-totals').innerText(), /\$3\.09/, 'the tiles keep the dashboard filters');
await page.locator('#metrics-cost-harness').selectOption('claude');
assert.equal(await page.locator('.cost-slice').count(), 5);
// A narrow window: tile text stays inside its tile, and wrapped filters start at the left.
await page.setViewportSize({ width: 960, height: 1000 });
await page.waitForFunction(() => document.querySelector('.dashboard-filters')?.classList.contains('is-wrapped'));
const overflow = await page.locator('#metrics-totals .ui-stat').evaluateAll(tiles => tiles.filter(tile => [...tile.querySelectorAll('*')].some(node => node.getBoundingClientRect().right > tile.getBoundingClientRect().right + 1)).length);
assert.equal(overflow, 0, 'nothing runs past a tile');
const filters = await page.locator('.dashboard-filters').boundingBox(), frame = await page.locator('.dashboard-timeframe-label').boundingBox();
assert.ok(Math.abs(filters.x - frame.x) < 2, 'wrapped filters line up with the time frame label');
await page.setViewportSize({ width: 1280, height: 1000 });
await page.waitForFunction(() => !document.querySelector('.dashboard-filters')?.classList.contains('is-wrapped'));
// Insights: the same estimate, its own split and per-agent and per-model costs, no new price requests.
const asked = await page.evaluate(() => window.priceCalls.length);
await page.locator('#insight-generate').evaluate(n => n.click());
await page.locator('input[name="insight-range"][value="all"]').evaluate(n => { n.checked = true; n.dispatchEvent(new Event('change', { bubbles: true })); });
await page.waitForFunction(() => /\$3\.09/.test(document.querySelector('.insight-tiles')?.innerText || ''));
const insightTile = await page.locator('.insight-tiles .metrics-stat', { hasText: 'Cost' }).innerText();
assert.match(insightTile, /≈ \$3\.09/);
assert.match(insightTile, /At API prices · estimated from tokens · 1 report without a price/);
const insightSection = title => page.locator('.insight-section', { has: page.locator('h3', { hasText: title }) });
assert.equal(await insightSection('Where the money goes').locator('.cost-slice').count(), 5);
assert.match(await insightSection('Cost by agent').innerText(), /Claude Code[\s\S]*\$3\.09/);
const byModel = await insightSection('Cost by model').innerText();
assert.match(byModel, /claude-sonnet-4-5[\s\S]*\$3\.09/);
assert.doesNotMatch(byModel, /qwen3|my-finetune/, 'free and unpriced models cost nothing');
assert.equal(await page.evaluate(() => window.priceCalls.length), asked, 'Insights reuses the Dashboard prices');
await insightSection("Where the money goes").locator("xpath=..").screenshot({ path: `${output}/insights-cost.png` });
// Sessions: a Cost column right after Tokens, from each session's own records.
await page.locator('[data-view="sessions"]').first().evaluate(n => n.click());
await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 4 && /\$3\.09/.test(document.querySelector('#sessions-body')?.innerText || ''));
const heads = await page.locator('.sessions-head-cell').allInnerTexts();
assert.deepEqual(heads.slice(-2), ['Tokens', 'Cost']);
const sessionCost = title => page.locator('.session-row', { hasText: title }).locator('.session-cost').innerText();
assert.equal(await sessionCost('claude session'), '≈ $3.09');
assert.equal(await sessionCost('ollama session'), 'Free (local)');
assert.equal(await sessionCost('codex session'), 'No price');
assert.equal(await sessionCost('gemini session'), '—', 'no usage records, no cost');
await page.locator('.sessions-head-cell.is-cost').click();
assert.match(await page.locator('.session-row').first().innerText(), /claude session/, 'sorts by cost');
const columns = await page.locator('.session-row').first().evaluate(row => {
  const box = cell => row.querySelector(cell).getBoundingClientRect();
  return { tokens: box('.session-tokens').right, cost: box('.session-cost').left };
});
assert.ok(Math.abs(columns.tokens - columns.cost) < 2, 'cost sits right after tokens');
const headBox = await page.locator('.sessions-head-cell.is-cost').boundingBox(), cellBox = await page.locator('.session-row .session-cost').first().boundingBox();
assert.ok(Math.abs(headBox.x - cellBox.x) < 2, 'heading lines up with its column');
await page.locator('#sessions-body').screenshot({ path: `${output}/sessions-cost.png` });
await page.setViewportSize({ width: 600, height: 1000 });
const narrowHead = await page.locator('.sessions-head-cell.is-cost').boundingBox(), narrowCell = await page.locator('.session-row .session-cost').first().boundingBox();
assert.ok(Math.abs(narrowHead.x - narrowCell.x) < 2, 'lines up on a narrow window too');
await page.setViewportSize({ width: 390, height: 800 });
const phone = await page.locator('.session-row').first().evaluate(row => ({ title: row.querySelector('.ui-row-copy').getBoundingClientRect().width, cost: row.querySelector('.session-cost').getBoundingClientRect().right <= row.getBoundingClientRect().right + 1 }));
assert.ok(phone.title > 120 && phone.cost, `a phone keeps room for the title (${phone.title}px) and the cost`);
const phoneHead = await page.locator('.sessions-head-cell.is-cost').boundingBox(), phoneCell = await page.locator('.session-row .session-cost').first().boundingBox();
assert.ok(Math.abs(phoneHead.x - phoneCell.x) < 2, 'lines up on a phone');
await page.locator('#sessions-body').screenshot({ path: `${output}/sessions-cost-phone.png` });
assert.deepEqual(errors, []);
await browser.close();
console.log(`Cost browser check passed. Screenshots in ${output}`);
