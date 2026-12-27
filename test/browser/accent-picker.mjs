// Settings › Accent colour › Custom: pick any colour by dragging, by keyboard or
// by hex code; text on it and links stay readable; it survives a reload; themes
// with their own accent keep it. Synthetic IPC.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-accent-picker';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = new Date().toISOString();
  const chat = { id: 'c1', title: 'Colours', harness: 'claude', projectPath: '/tmp/app', createdAt: now, updatedAt: now, messages: [
    { id: 'u1', role: 'user', content: 'Can you read this?', createdAt: now }, { id: 'a1', role: 'assistant', content: 'Yes, and [this link](https://example.com) too.', status: 'complete', createdAt: now }] };
  window.__TAURI__ = { event: { listen: async () => () => {}, emitTo: async () => {} }, core: { invoke: async (command, args) => {
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return JSON.parse(localStorage.getItem('test.workspace') || 'null') || { conversations: [chat], activeConversationId: 'c1', preferences: { theme: 'light', palette: 'blue', paletteVersion: 2 } };
      case 'save_workspace': localStorage.setItem('test.workspace', JSON.stringify(args.workspace || args.state || Object.values(args)[0])); return null;
      case 'runtime_status': return { platform: 'linux', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true }] };
      case 'list_local_sessions': return { sessions: [] };
      case 'get_activity_metrics': return { records: [] };
      default: return [];
    }
  } } };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
const open = async view => { await page.locator('#app:not([inert])').waitFor({ timeout: 15000 }); await page.locator(`[data-view="${view}"]`).first().evaluate(n => n.click()); };
const token = name => page.evaluate(key => getComputedStyle(document.documentElement).getPropertyValue(key).trim(), name);
const ratio = (a, b) => page.evaluate(([x, y]) => {
  const lum = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
  const [hi, lo] = [lum(x), lum(y)].sort((m, n) => n - m); return (hi + .05) / (lo + .05);
}, [a, b]);

// Click what a person sees: the swatch or preview, not its hidden radio button.
const choose = async (name, value) => { const label = page.locator('#view-settings label', { has: page.locator(`input[name="${name}"][value="${value}"]`) }); await label.click(); assert.equal(await label.locator('input').isChecked(), true, `${name} ${value}`); };

await page.goto(url);
await open('settings');
const picker = page.locator('#accent-picker'), field = picker.getByRole('slider', { name: 'Saturation and brightness' }), hex = picker.getByLabel('Hex code');
assert.equal(await picker.isVisible(), false, 'the ready-made palette comes first');
await choose('palette', 'custom');
await picker.waitFor();
assert.equal(await token('--accent'), '#007aff', 'starts from the colour in use');

// By hex code: bright yellow gets black text, and links a darker shade.
await hex.fill('#ffe600');
assert.equal(await token('--accent'), '#ffe600');
assert.equal(await token('--accent-ink'), '#141414');
assert.ok(await ratio(await token('--accent-text'), '#ffffff') >= 4.5);
assert.match(await picker.locator('.accent-picker-note').innerText(), /^Black text reads best on this colour \(\d+\.\d:1\)\. Links use a darker shade/);
await page.locator('#accent-picker').scrollIntoViewIfNeeded();
await page.waitForTimeout(400); await page.screenshot({ path: `${output}/settings-yellow.png` });
await hex.fill('nope'); await hex.press('Enter');
assert.equal(await hex.getAttribute('aria-invalid'), 'true');
assert.equal(await token('--accent'), '#ffe600', 'a typo changes nothing');
await hex.fill('#1b2a6b'); await hex.press('Tab');
assert.equal(await token('--accent-ink'), '#ffffff');

// By dragging: the app follows while the button is down, then it's saved.
const box = await field.boundingBox();
await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.down();
await page.mouse.move(box.x + box.width * .5, box.y + box.height * .25, { steps: 5 });
const during = await token('--accent');
assert.notEqual(during, '#1b2a6b');
await page.mouse.move(box.x + box.width + 60, box.y - 40, { steps: 5 }); await page.mouse.up();
const dragged = await token('--accent');
assert.notEqual(dragged, during);
assert.equal(await hex.inputValue(), dragged);
// By keyboard.
await field.focus(); await page.keyboard.press('Shift+ArrowLeft');
assert.notEqual(await token('--accent'), dragged);
await picker.getByRole('slider', { name: 'Hue' }).fill('330');
const pink = await token('--accent');
await page.waitForTimeout(400); await page.screenshot({ path: `${output}/settings-drag.png` });

// Still there after a reload, from the first paint on.
await page.waitForTimeout(900);
await page.reload({ waitUntil: 'commit' });
await page.waitForFunction(() => document.documentElement.dataset.palette);
assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent')), pink);
await open('settings');
await picker.waitFor();
assert.equal(await hex.inputValue(), pink);

// Dark mode works the readable shades out again; Matrix keeps its own green.
await hex.fill('#2b1a6b');
const theme = value => choose('theme', value);
await theme('dark');
assert.equal(await token('--accent'), '#2b1a6b');
assert.ok(await ratio(await token('--accent-text'), '#1c1c1e') >= 4.5);
await page.waitForTimeout(400); await page.screenshot({ path: `${output}/settings-dark.png` });
await theme('matrix');
assert.equal(await token('--accent'), '#00e65c');
assert.match(await page.locator('#accent-note').innerText(), /its own accent colour/);
await theme('light');
assert.equal(await token('--accent'), '#2b1a6b');

// Your chat bubble and links follow it.
await hex.fill('#ffe600');
await open('chat');
const bubble = await page.locator('.message.role-user .message-content').evaluate(n => { const s = getComputedStyle(n); return [s.backgroundColor, s.color]; });
assert.deepEqual(bubble, ['rgb(255, 230, 0)', 'rgb(20, 20, 20)']);
await page.waitForTimeout(400); await page.screenshot({ path: `${output}/chat-yellow.png` });
// A ready-made colour removes every trace; Custom remembers yours.
await open('settings');
await choose('palette', 'sage');
assert.equal(await token('--accent'), '#3e7350');
assert.equal(await token('--accent-text'), '#3e7350');
assert.equal(await picker.isVisible(), false);
await choose('palette', 'custom');
assert.equal(await token('--accent'), '#ffe600');
await page.setViewportSize({ width: 390, height: 844 });
await picker.scrollIntoViewIfNeeded();
assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
await page.waitForTimeout(400); await page.screenshot({ path: `${output}/narrow.png` });
assert.deepEqual(errors, []);
console.log(`Accent picker browser check passed. Screenshots in ${output}`);
await browser.close();
