// A chat popped out into its own window has the main composer's controls:
// bypass permissions, model, Continue and the queue. The window only asks;
// the main window acts (here, a fake that records each request).
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-chat-window';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  window.actions = [];
  window.__TAURI__ = {
    core: { invoke: async () => null },
    event: {
      listen: async (name, handler) => { if (name === 'noai:chat-window-sync') window.sync = chat => handler({ payload: { id: 'c1', chat } }); return () => {}; },
      emitTo: async (_target, _name, payload) => { window.actions.push(payload); },
    },
  };
}
const chat = extra => ({
  id: 'c1', title: 'Popped chat', harness: 'claude', agent: 'Claude Code', model: 'claude-sonnet-4-5', project: 'app',
  messages: [{ id: 'm1', role: 'user', content: 'Hi' }, { id: 'm2', role: 'assistant', content: 'Hello', status: 'done' }],
  running: false, queued: 0, resumeId: 's1', context: null, status: 'Enter to send',
  dangerous: false, bypassLabel: 'Dangerously bypass permissions for Claude Code', bypassDescription: 'Skips every permission prompt.',
  models: [{ id: 'claude-sonnet-4-5', label: 'Sonnet 4.5' }, { id: 'claude-opus-4-5', label: 'Opus 4.5' }], modelLocked: false,
  canContinue: true, queue: [], queuePaused: false, sendNowId: null, stopping: false, ...extra,
});
const page = await browser.newPage({ viewport: { width: 760, height: 700 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(fixture);
await page.goto(`${url}/chat-window.html?id=c1`);
await page.waitForFunction(() => typeof window.sync === 'function' && window.actions.some(a => a.action === 'ready'));
const last = () => page.evaluate(() => window.actions.at(-1));

// Idle: bypass, model and Continue are there and work.
await page.evaluate(c => window.sync(c), chat());
assert.equal(await page.locator('#chat-window-bypass-label').innerText(), 'Dangerously bypass permissions for Claude Code');
assert.equal(await page.locator('#chat-window-model').inputValue(), 'claude-sonnet-4-5');
assert.equal(await page.locator('#chat-window-continue').isVisible(), true);
await page.locator('#chat-window-bypass').check();
assert.deepEqual(await last(), { id: 'c1', action: 'dangerous', enabled: true });
await page.locator('#chat-window-model').selectOption('claude-opus-4-5');
assert.deepEqual(await last(), { id: 'c1', action: 'model', model: 'claude-opus-4-5' });
await page.locator('#chat-window-continue').click();
assert.deepEqual(await last(), { id: 'c1', action: 'continue' });

// Working with a queue: the model is locked, bypass still switches, and each queued message can be sent now or removed.
await page.evaluate(c => window.sync(c), chat({ running: true, dangerous: true, modelLocked: true, canContinue: false, queued: 2, queue: [{ id: 'q1', text: 'Next thing' }, { id: 'q2', text: 'After that' }] }));
assert.equal(await page.locator('#chat-window-model').isDisabled(), true);
assert.equal(await page.locator('#chat-window-model').inputValue(), 'claude-sonnet-4-5', 'shows the model the main window has');
assert.equal(await page.locator('#chat-window-bypass').isChecked(), true);
assert.equal(await page.locator('#chat-window-bypass').isDisabled(), false);
assert.equal(await page.locator('#chat-window-form').evaluate(n => n.classList.contains('is-dangerous')), true);
assert.equal(await page.locator('#chat-window-continue').isVisible(), false);
assert.match(await page.locator('#chat-window-queue').innerText(), /2 queued · sent in order/);
await page.screenshot({ path: `${output}/chat-window-running.png` });
await page.locator('.composer-queue-item', { hasText: 'Next thing' }).getByRole('button', { name: 'Stop & send' }).click();
assert.deepEqual(await last(), { id: 'c1', action: 'send-now', entryId: 'q1' });
await page.locator('.composer-queue-item', { hasText: 'After that' }).getByRole('button', { name: 'Remove from queue' }).click();
assert.deepEqual(await last(), { id: 'c1', action: 'unqueue', entryId: 'q2' });

// Stopped with a paused queue: Send next.
await page.evaluate(c => window.sync(c), chat({ queued: 1, queuePaused: true, queue: [{ id: 'q1', text: 'Next thing' }] }));
assert.match(await page.locator('#chat-window-queue').innerText(), /paused after the last run/);
await page.getByRole('button', { name: 'Send next' }).click();
assert.deepEqual(await last(), { id: 'c1', action: 'send-next' });
assert.deepEqual(errors, []);
await browser.close();
console.log(`Chat window browser check passed. Screenshots in ${output}`);
