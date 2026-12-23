// Docking a popped-out chat: a click on the window's Dock handle brings it
// back as a tab in the focused pane, not a split. Dropping it on the tab bar
// does the same; only a pane's edge splits. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-dock';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const chat = (id, title, minutes) => ({ id, title, harness: 'claude', projectPath: '/tmp/app', messages: [{ id: `${id}-m`, role: 'user', content: `hi from ${title}` }], updatedAt: at(minutes), createdAt: at(minutes) });
  window.handlers = {}; window.calls = [];
  window.__TAURI__ = { event: { listen: async (name, handler) => { window.handlers[name] = handler; return () => {}; }, emitTo: async () => {} }, core: { invoke: async (command, args) => {
    window.calls.push(command);
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return { conversations: [chat('c1', 'One', 1), chat('c2', 'Two', 2)], activeConversationId: 'c1' };
      case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true }] };
      case 'list_local_sessions': return { sessions: [] };
      case 'get_activity_metrics': return { records: [] };
      case 'open_chat_window': case 'close_chat_window': case 'focus_chat_window': return null;
      default: return [];
    }
  } } };
  window.chatAction = payload => window.handlers['noai:chat-window-action']({ payload });
}
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('[data-view="chat"]').first().evaluate(n => n.click());
const row = title => page.locator('.chat-tree-row', { hasText: title }).first();
const tabs = () => page.locator('.chat-tab').allInnerTexts().then(list => list.map(text => text.trim()).filter(Boolean));
const panes = () => page.locator('.chat-pane').count();

// Pop Two out into its own window.
await row('Two').click();
await page.locator('.chat-pane.is-focused .pane-tool[aria-label="Open in new window"], .chat-pane.is-focused .pane-tool[title="Open in new window"]').first().click();
await page.waitForFunction(() => window.calls.includes('open_chat_window'));
await row('One').click();
await page.waitForFunction(() => document.querySelector('.chat-pane.is-focused .pane-title')?.textContent === 'One');

// Click Dock in that window: Two is back as the focused tab, in the one pane.
await page.evaluate(() => window.chatAction({ id: 'c2', action: 'ready' }));
await page.evaluate(() => window.chatAction({ id: 'c2', action: 'dock' }));
await page.waitForFunction(() => document.querySelector('.chat-pane.is-focused .pane-title')?.textContent === 'Two');
assert.equal(await panes(), 1, 'docking does not split the screen');
assert.ok((await tabs()).some(text => text.includes('Two')), 'Two has a tab');
assert.ok(await page.evaluate(() => window.calls.includes('close_chat_window')), 'its window closes');
assert.match(await page.locator('#messages').innerText(), /hi from Two/);
await page.screenshot({ path: `${output}/docked-as-tab.png` });

// Dropping a chat on the tab bar shows it as a tab too; a pane's edge still splits.
const drop = (selector, id, x = 0.5) => page.evaluate(([selector, id, x]) => {
  const target = document.querySelector(selector), rect = target.getBoundingClientRect();
  const data = new DataTransfer(); data.setData('text/plain', `noai-chat:${id}`);
  const at = { bubbles: true, cancelable: true, dataTransfer: data, clientX: rect.left + rect.width * x, clientY: rect.top + rect.height / 2 };
  target.dispatchEvent(new DragEvent('dragover', at));
  target.dispatchEvent(new DragEvent('drop', at));
}, [selector, id, x]);
await drop('#chat-tabs', 'c1');
await page.waitForFunction(() => document.querySelector('.chat-pane.is-focused .pane-title')?.textContent === 'One');
assert.equal(await panes(), 1, 'a drop on the tabs is a tab');
await drop('.chat-pane', 'c2', 0.95);
await page.waitForFunction(() => document.querySelectorAll('.chat-pane').length === 2);

assert.deepEqual(errors, []);
await browser.close();
console.log(`Dock browser check passed. Screenshots in ${output}`);
