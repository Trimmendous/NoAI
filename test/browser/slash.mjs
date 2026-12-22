// Composer "/" menu: the agent's own commands (as get_agent_commands reports
// them), filtered as you type, filled in with Tab/Enter, closed with Esc; a
// list reported during a chat replaces it. Also: selected text stays readable
// in every theme. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-slash-menu';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = new Date().toISOString();
  window.calls = []; window.listeners = {};
  window.__TAURI__ = { event: { listen: async (name, cb) => { (window.listeners[name] ||= []).push(cb); return () => {}; }, emitTo: async () => {} }, core: { invoke: async (command, args) => {
    window.calls.push({ command, args });
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return { conversations: [{ id: 'c1', title: 'Chat', harness: 'claude', projectPath: '/tmp/app', messages: [{ id: 'u', role: 'user', content: 'Select this text in the bubble' }, { id: 'a', role: 'assistant', content: 'And select this reply text too.', status: 'complete' }], updatedAt: now, createdAt: now }], activeConversationId: 'c1', preferences: {} };
      case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true, approvals: true }] };
      case 'get_agent_commands': return { askingOnly: false, commands: [
        { name: 'compact', description: 'Free up context by summarizing the conversation so far', hint: '<optional instructions>' },
        { name: 'clear', description: 'Start a new session with empty context', aliases: ['reset', 'new'] },
        { name: 'context', description: 'Show context usage' },
        { name: 'my-skill', description: 'A custom skill from this project' },
      ] };
      case 'list_local_sessions': return { sessions: [] };
      case 'get_activity_metrics': return { records: [] };
      default: return [];
    }
  } } };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('[data-view="chat"]').first().evaluate(n => n.click());
const input = page.locator('#prompt-input');
const menu = page.locator('#slash-menu');
await input.click();
await input.pressSequentially('/');
await menu.locator('.slash-menu-item').first().waitFor();
assert.equal(await menu.locator('.slash-menu-item').count(), 4);
const asked = await page.evaluate(() => window.calls.find(c => c.command === 'get_agent_commands').args);
assert.deepEqual(asked, { harness: 'claude', project: '/tmp/app' });
await input.pressSequentially('co');
assert.deepEqual(await menu.locator('.slash-menu-name').allInnerTexts(), ['/compact <optional instructions>', '/context']);
await page.screenshot({ path: `${output}/slash-1-menu.png` });
await input.press('ArrowDown');
await input.press('Tab');
assert.equal(await input.inputValue(), '/context ');
assert.equal(await menu.isHidden(), true);
// Enter on a highlighted, partly typed command fills it in rather than sending.
await input.fill('');
await input.pressSequentially('/res');
assert.deepEqual(await menu.locator('.slash-menu-name').allInnerTexts(), ['/clear']);
await input.press('Enter');
assert.equal(await input.inputValue(), '/clear ');
assert.equal(await page.evaluate(() => window.calls.some(c => c.command === 'start_run')), false);
// Esc closes it, and it stays closed for that text.
await input.fill('');
await input.pressSequentially('/c');
await menu.locator('.slash-menu-item').first().waitFor();
await input.press('Escape');
assert.equal(await menu.isHidden(), true);
// Text in the middle of a message never opens it.
await input.fill('please /comp');
assert.equal(await menu.isHidden(), true);
// A list the agent reports during a chat replaces it (no fixed list in Noai).
await page.evaluate(() => window.listeners['noai:run']?.forEach(cb => cb({ payload: { runId: 'r', conversationId: 'c1', type: 'commands', eventId: 1, text: JSON.stringify([{ name: 'deploy', description: 'Project command' }]) } })));
await input.fill('');
await input.pressSequentially('/');
await menu.locator('.slash-menu-item').first().waitFor();
assert.deepEqual(await menu.locator('.slash-menu-name').allInnerTexts(), ['/deploy']);
await input.fill('');

// Selected text: readable on the page and inside your own (accent) bubble, in every theme.
const ratio = await page.evaluate(() => {
  const parse = value => { const nums = value.match(/[\d.]+/g).slice(0, 3).map(Number); return value.startsWith('color(') ? nums.map(v => v * 255) : nums; };
  const lum = rgb => { const [r, g, b] = rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const pair = node => { const style = getComputedStyle(node, '::selection'); return contrast(parse(style.color), parse(style.backgroundColor)); };
  const results = {};
  for (const theme of ['light', 'dark', 'matrix']) for (const palette of ['blue', 'sage', 'amber', 'purple', 'graphite']) {
    document.documentElement.dataset.theme = theme === 'matrix' ? 'dark' : theme;
    if (theme === 'matrix') document.documentElement.dataset.skin = 'matrix'; else delete document.documentElement.dataset.skin;
    document.documentElement.dataset.palette = palette;
    results[`${theme}/${palette}`] = [pair(document.querySelector('.message.role-assistant .message-content') || document.body), pair(document.querySelector('.message.role-user .message-content'))].map(v => +v.toFixed(2));
  }
  return results;
});
for (const [name, [page_, bubble]] of Object.entries(ratio)) {
  assert.ok(page_ >= 4.5, `${name} selection on the page: ${page_}`);
  assert.ok(bubble >= 4.5, `${name} selection in your bubble: ${bubble}`);
}
await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; delete document.documentElement.dataset.skin; document.documentElement.dataset.palette = 'blue'; const range = document.createRange(); range.selectNodeContents(document.querySelector('.message.role-assistant .message-content')); getSelection().removeAllRanges(); getSelection().addRange(range); });
await page.screenshot({ path: `${output}/selection-dark.png` });
assert.deepEqual(errors, []);
console.log(`Slash menu browser check passed. Screenshots in ${output}`);
await browser.close();
