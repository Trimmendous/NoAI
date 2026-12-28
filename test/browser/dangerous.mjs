// Bypassing permissions mid-reply: switching it on approves what the agent is
// asking and everything after; off makes it ask again. There is no Continue
// button: a message carries on. All IPC is synthetic.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-dangerous';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = new Date().toISOString();
  window.calls = []; window.listeners = {};
  window.__TAURI__ = {
    event: { listen: async (name, cb) => { (window.listeners[name] ||= []).push(cb); return () => {}; }, emitTo: async () => {} },
    core: { invoke: async (command, args) => {
      window.calls.push({ command, args });
      switch (command) {
        case 'get_tour': return { seen: true };
        case 'load_workspace': return { conversations: [{ id: 'c1', title: 'Fix the login bug', harness: 'claude', projectPath: '/tmp', resumeId: 'sess-1', messages: [{ id: 'm0', role: 'user', content: 'hi' }, { id: 'm1', role: 'assistant', content: 'hello', status: 'done' }], updatedAt: now, createdAt: now }], activeConversationId: 'c1', preferences: { askApprovals: true } };
        case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true, approvals: true, permissions: [{ id: 'provider-default', label: 'Existing CLI settings' }] }] };
        case 'ensure_project': return '/tmp';
        case 'list_local_sessions': return { sessions: [] };
        case 'get_activity_metrics': return { records: [] };
        case 'start_run': case 'respond_approval': case 'save_workspace': return null;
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
assert.equal(await page.locator('.composer').getByRole('button', { name: 'Continue' }).count(), 0);
assert.equal(await page.locator('#stop-button').isHidden(), true, 'Stop only shows while running');
await page.locator('#prompt-input').fill('Carry on');
await page.locator('#send-button').click();
const start = await page.waitForFunction(() => window.calls.find(c => c.command === 'start_run')?.args);
const run = await start.jsonValue();
const request = run.request || run;
assert.equal(request.prompt, 'Carry on');
assert.equal(request.resumeId, 'sess-1');
assert.equal(request.interactive, true);
assert.equal(await page.locator('#stop-button').isVisible(), true);
// The agent asks; then you switch to bypassing permissions mid-reply.
const emit = event => page.evaluate(event => window.listeners['noai:run'].forEach(cb => cb({ payload: event })), event);
await emit({ runId: request.runId, conversationId: 'c1', eventId: 1, type: 'approval', approval: { requestId: 7, title: 'Run rm -rf build', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }, { id: 'deny', label: 'Deny', kind: 'reject_once' }] } });
await page.getByText('Run rm -rf build').first().waitFor();
await page.screenshot({ path: `${output}/dangerous-1-asking.png` });
await page.locator('#chat-bypass-permissions').check();
await page.waitForFunction(() => window.calls.some(c => c.command === 'respond_approval'));
const answer = await page.evaluate(() => window.calls.find(c => c.command === 'respond_approval').args);
assert.deepEqual([answer.requestId, answer.optionId], [7, 'allow']);
// Later questions in the same reply are approved straight away.
await emit({ runId: request.runId, conversationId: 'c1', eventId: 2, type: 'approval', approval: { requestId: 8, title: 'Edit config.ts', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }, { id: 'deny', label: 'Deny', kind: 'reject_once' }] } });
await page.waitForFunction(() => window.calls.filter(c => c.command === 'respond_approval').length === 2);
await page.screenshot({ path: `${output}/dangerous-2-on.png` });
// The box is square and centred on its text.
const box = await page.locator('.composer .permission-control').evaluate(node => { const [a, b] = [node.querySelector('input'), node.querySelector('span')].map(item => item.getBoundingClientRect()); return { width: a.width, height: a.height, off: a.top + a.height / 2 - (b.top + b.height / 2) }; });
assert.deepEqual([box.width, box.height], [18, 18]);
assert.ok(Math.abs(box.off) < 1, `checkbox is ${box.off}px off centre`);
// Off again: the next question waits for you.
await page.locator('#chat-bypass-permissions').uncheck();
await emit({ runId: request.runId, conversationId: 'c1', eventId: 3, type: 'approval', approval: { requestId: 9, title: 'Push to main', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }, { id: 'deny', label: 'Deny', kind: 'reject_once' }] } });
await page.getByText('Push to main').first().waitFor();
await page.waitForTimeout(300);
assert.equal(await page.evaluate(() => window.calls.filter(c => c.command === 'respond_approval').length), 2);
await page.screenshot({ path: `${output}/dangerous-3-off.png` });
// The agent and model menus are greyed out while the reply runs, and come back when it ends.
const menus = () => page.locator('.composer .select-wrap').evaluateAll(nodes => nodes.map(n => [n.querySelector('select').disabled, getComputedStyle(n).opacity, n.title]));
assert.deepEqual(await menus(), [[true, '0.45', 'You can change the agent when this reply ends'], [true, '0.45', 'You can change the model when this reply ends']]);
await emit({ runId: request.runId, conversationId: 'c1', eventId: 4, type: 'done' });
await page.waitForFunction(() => !document.querySelector('#model-select').disabled);
assert.deepEqual(await menus(), [[false, '1', ''], [false, '1', '']]);
assert.deepEqual(errors, []);
console.log(`Bypass-mode browser check passed. Screenshots in ${output}`);
await browser.close();
