// Queued messages stay on screen when you leave a chat and come back
// (the queue box used to skip redrawing an unchanged queue). All IPC is synthetic.
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = new Date().toISOString();
  const chat = (id, title, queue) => ({ id, title, harness: 'claude', projectPath: '/tmp', messages: [{ id: `${id}-m`, role: 'user', content: 'hi' }], queue, queuePaused: true, updatedAt: now, createdAt: now });
  window.__TAURI__ = {
    event: { listen: async () => () => {}, emitTo: async () => {} },
    core: { invoke: async command => {
      switch (command) {
        case 'get_tour': return { seen: true };
        case 'load_workspace': return { conversations: [chat('c1', 'Queued chat', [{ id: 'q1', text: 'Run the tests next' }]), chat('c2', 'Empty chat', [])], activeConversationId: 'c1', preferences: {} };
        case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true }] };
        case 'ensure_project': return '/tmp';
        case 'list_local_sessions': return { sessions: [] };
        case 'get_activity_metrics': return { records: [] };
        case 'save_workspace': return null;
        default: return [];
      }
    } },
  };
}
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(url);
await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
await page.locator('[data-view="chat"]').first().evaluate(n => n.click());
const queued = page.locator('#composer-queue .composer-queue-text');
await queued.filter({ hasText: 'Run the tests next' }).waitFor();
const open = title => page.locator('.chat-tree-row', { hasText: title }).first().click();
for (let round = 0; round < 2; round += 1) {
  await open('Empty chat');
  await page.locator('#composer-queue').waitFor({ state: 'hidden' });
  await open('Queued chat');
  await queued.filter({ hasText: 'Run the tests next' }).waitFor({ timeout: 3000 });
}
assert.equal(await queued.count(), 1);
assert.deepEqual(errors, []);
console.log('Queue browser check passed: queued messages survive switching chats.');
await browser.close();
