// Chat tree: ⌘-click and Shift-click pick several chats; the bar moves them to
// a group or deletes them; dragging one drags them all. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-chat-select';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const chat = (id, title, minutes) => ({ id, title, harness: 'claude', projectPath: '/tmp/app', messages: [{ id: `${id}-m`, role: 'user', content: 'hi' }], updatedAt: at(minutes), createdAt: at(minutes) });
  window.__TAURI__ = { event: { listen: async () => () => {}, emitTo: async () => {} }, core: { invoke: async command => {
    switch (command) {
      case 'get_tour': return { seen: true };
      case 'load_workspace': return { conversations: [chat('c1', 'One', 1), chat('c2', 'Two', 2), chat('c3', 'Three', 3), chat('c4', 'Four', 4), chat('c5', 'Five', 5)], activeConversationId: 'c1', preferences: { chatGroups: [{ id: 'g1', name: 'Later' }] } };
      case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true }] };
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
const row = title => page.locator('.chat-tree-row', { hasText: title }).first();
const bar = page.locator('.chat-tree-selection');
const inGroup = () => page.locator('.chat-tree-project.is-group .chat-tree-title').allInnerTexts();
await row('Two').waitFor();
// ⌘-click adds to the open chat, as in Finder; Shift-click picks a range.
await row('Two').click({ modifiers: ['Meta'] });
assert.match(await bar.innerText(), /2 selected/);
await row('Four').click({ modifiers: ['Shift'] });
assert.match(await bar.innerText(), /3 selected/);
assert.equal(await page.locator('.chat-tree-row.is-selected').count(), 3);
await page.screenshot({ path: `${output}/select-1-three.png` });
// Move them all to the group from the bar.
await bar.getByRole('button', { name: 'Move or pin the selected chats' }).click();
await page.locator('.chat-tree-menu').getByRole('menuitem', { name: 'Later' }).click();
await page.waitForFunction(() => document.querySelectorAll('.chat-tree-project.is-group .chat-tree-title').length === 3);
assert.deepEqual((await inGroup()).sort(), ['Four', 'Three', 'Two']);
// Esc clears the selection; a plain click opens a chat and clears it too.
await page.keyboard.press('Escape');
await bar.waitFor({ state: 'hidden' });
// Drag two selected chats onto Pinned (via ⋯ › Pin first so the section exists).
await row('Five').click();
await row('One').click({ modifiers: ['Meta'] });
assert.match(await bar.innerText(), /2 selected/);
await row('One').dragTo(page.locator('.chat-tree-project.is-group'));
await page.waitForFunction(() => document.querySelectorAll('.chat-tree-project.is-group .chat-tree-title').length === 5);
// Delete several with one confirmation.
await row('Two').click();
await row('Three').click({ modifiers: ['Meta'] });
await bar.getByRole('button', { name: /Delete 2 selected chats/ }).click();
await page.locator('#confirm-dialog[open]').waitFor();
assert.match(await page.locator('#confirm-title').innerText(), /Delete 2 chats\?/);
await page.locator('#confirm-ok').click();
await page.waitForFunction(() => document.querySelectorAll('.chat-tree-row').length === 3);
assert.equal(await row('Two').count(), 0);
await bar.waitFor({ state: 'hidden' });
await page.screenshot({ path: `${output}/select-2-after.png` });
assert.deepEqual(errors, []);
console.log(`Chat selection browser check passed. Screenshots in ${output}`);
await browser.close();
