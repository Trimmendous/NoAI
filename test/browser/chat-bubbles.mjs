// Agent replies in a chat are bubbles that mirror yours: filled, rounded, on the
// left, no wider than their text needs, readable in every theme. Synthetic IPC.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-chat-bubbles';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const rich = 'The save button now waits for the write to finish. See [the guide](https://example.com/guide) and `save.js`.\n\n```js\n// Wait for the file\nconst saved = await write(file, "notes");\n```\n\n| File | Change |\n| --- | --- |\n| save.js | Waits for the write |\n| save.test.js | New test |\n\n- Tests pass\n- Nothing else changed';
  const messages = [
    { id: 'u1', role: 'user', content: 'Are you there?', createdAt: at(9) },
    { id: 'a1', role: 'assistant', content: 'Yes.', parts: [{ kind: 'text', text: 'Yes.' }], status: 'complete', createdAt: at(8), model: 'claude-opus' },
    { id: 'u2', role: 'user', content: 'Fix the save button, please.', createdAt: at(7) },
    { id: 'a2', role: 'assistant', content: rich, status: 'complete', createdAt: at(6), model: 'claude-opus', parts: [{ kind: 'thinking', text: 'Look at save.js first.' }, { kind: 'tool', text: 'Bash\n{"command":"npm test"}' }, { kind: 'output', text: '12 passed' }, { kind: 'text', text: rich }] },
    { id: 'u3', role: 'user', content: 'Thanks', createdAt: at(5) },
    { id: 'a3', role: 'assistant', content: '', status: 'interrupted', createdAt: at(4), model: 'claude-opus' },
  ];
  window.__TAURI__ = { event: { listen: async () => () => {}, emitTo: async () => {} }, core: { invoke: async command => {
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return { conversations: [{ id: 'c1', title: 'Save button', harness: 'claude', projectPath: '/tmp/app', messages, updatedAt: at(4), createdAt: at(9) }], activeConversationId: 'c1', preferences: {} };
      case 'runtime_status': return { platform: 'linux', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true }] };
      case 'list_local_sessions': return { sessions: [] };
      case 'get_activity_metrics': return { records: [] };
      default: return [];
    }
  } } };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('[data-view="chat"]').first().evaluate(n => n.click());
const bubbles = page.locator('.message.role-assistant .message-content');
await bubbles.first().waitFor();

const measure = () => page.evaluate(() => {
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  // Paint the colours in order, back to front, and read what the eye sees.
  const paint = colours => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 1, 1); for (const c of colours) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); } return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const lum = rgb => { const [r, g, b] = rgb.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
  const layers = node => { const list = []; for (let n = node; n; n = n.parentElement) list.unshift(getComputedStyle(n).backgroundColor); return list; };
  const read = selector => { const node = document.querySelector(selector); const back = layers(node); return +ratio(paint([...back, getComputedStyle(node).color]), paint(back)).toFixed(2); };
  const [, second] = document.querySelectorAll('.message.role-assistant .message-content');
  second.id = 'rich';
  return {
    text: read('#rich li'), link: read('#rich .md-link'), step: read('#rich summary'), code: read('#rich .code-block code'), label: read('#rich .code-header'),
    edge: +ratio(paint(layers(second)), paint(layers(second.parentElement))).toFixed(2),
  };
});

const box = async locator => locator.evaluate(n => { const r = n.getBoundingClientRect(), m = n.closest('.message').getBoundingClientRect(), s = getComputedStyle(n); return { left: r.left - m.left, width: r.width, column: m.width, radius: s.borderTopLeftRadius, tail: s.borderBottomLeftRadius, inside: n.scrollWidth <= n.clientWidth + 1 }; });
const mine = await page.locator('.message.role-user .message-content').first().evaluate(n => { const s = getComputedStyle(n); return { radius: s.borderTopLeftRadius, tail: s.borderBottomRightRadius }; });
const short = await box(bubbles.nth(0)), rich = await box(bubbles.nth(1));
assert.equal(short.left, 0);
assert.ok(short.width < 120, `a one-word reply hugs its text (${short.width}px)`);
assert.ok(rich.width <= rich.column * .88 + 1 && rich.inside, 'a long reply stays inside its bubble');
assert.deepEqual({ radius: short.radius, tail: short.tail }, mine);
assert.equal(await bubbles.nth(2).isVisible(), false, 'an empty reply has no empty bubble');
assert.match(await page.locator('.message.role-assistant').nth(2).innerText(), /Interrupted/);

for (const [name, attributes] of Object.entries({ light: { theme: 'light', palette: 'blue' }, dark: { theme: 'dark', palette: 'blue' }, sage: { theme: 'light', palette: 'sage' }, amber: { theme: 'light', palette: 'amber' }, matrix: { theme: 'dark', palette: 'blue', skin: 'matrix' } })) {
  await page.evaluate(values => { const data = document.documentElement.dataset; delete data.skin; Object.assign(data, values); }, attributes);
  await page.waitForTimeout(350);
  const seen = await measure();
  console.log(name, JSON.stringify(seen));
  for (const key of ['text', 'link', 'step', 'code', 'label']) assert.ok(seen[key] >= 4.5, `${name}: ${key} contrast ${seen[key]}`);
  assert.ok(seen.edge >= 1.08, `${name}: the bubble stands out from the page (${seen.edge})`);
  await page.screenshot({ path: `${output}/${name}.png` });
}
await page.evaluate(() => { const data = document.documentElement.dataset; delete data.skin; data.theme = 'light'; });
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(300);
const narrow = await box(bubbles.nth(1));
assert.ok(narrow.width <= narrow.column + 1 && narrow.inside, 'fits a narrow window');
await page.screenshot({ path: `${output}/narrow.png` });
assert.deepEqual(errors, []);
console.log(`Chat bubble browser check passed. Screenshots in ${output}`);
await browser.close();
