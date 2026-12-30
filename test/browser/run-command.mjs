// Run on a chat's shell block: output under it, a warning first when it matters,
// a masked password, Stop, and nothing before a click. The commands are faked.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-run-command';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture(supported) {
  const at = new Date().toISOString(), F = '```';
  const reply = `Run the tests:\n\n${F}bash\nnpm test\n${F}\n\nThen install it:\n\n${F}bash\nsudo apt install ./noai.deb\n${F}\n\n${F}js\nrun();\n${F}\n\n${F}bash\ngit clone <repo-url>\n${F}`;
  const chat = (id, title, messages) => ({ id, title, harness: 'claude', projectPath: '/home/me/app', messages, updatedAt: at, createdAt: at });
  window.calls = [];
  window.__TAURI__ = { event: { listen: async (name, handler) => { if (name === 'noai:chat-command') window.push = payload => handler({ payload }); return () => {}; }, emitTo: async () => {} }, core: { invoke: async (command, args) => {
    if (/chat_command$/.test(command)) window.calls.push([command, args]);
    switch (command) {
      case 'can_run_chat_commands': return supported;
      case 'get_tour': return { seen: true };
      case 'load_workspace': return { conversations: [
        chat('c1', 'Release', [{ id: 'u1', role: 'user', content: `${F}bash\nls\n${F}`, createdAt: at }, { id: 'a1', role: 'assistant', content: reply, parts: [{ kind: 'text', text: reply }], status: 'complete', createdAt: at }]),
        chat('c2', 'Other chat', [{ id: 'u2', role: 'user', content: 'Hi', createdAt: at }]),
      ], activeConversationId: 'c1', preferences: {} };
      case 'runtime_status': return { platform: 'linux', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true }] };
      case 'list_local_sessions': return { sessions: [] };
      case 'get_activity_metrics': return { records: [] };
      default: return [];
    }
  } } };
}
const errors = [];
async function open(supported) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(fixture, supported);
  await page.goto(url);
  await page.locator('#app:not([inert])').waitFor({ timeout: 15000 });
  await page.locator('[data-view="chat"]').first().evaluate(n => n.click());
  await page.locator('.message.role-assistant .code-block').first().waitFor();
  return page;
}
const without = await open(false);
assert.equal(await without.locator('.code-run').count(), 0, 'no Run where it isn’t supported');
await without.close();

const page = await open(true);
const blocks = page.locator('.message.role-assistant .code-block');
const calls = () => page.evaluate(() => window.calls);
const push = update => page.evaluate(([index, value]) => window.push({ id: window.calls.filter(call => call[0] === 'run_chat_command').at(index)[1].id, ...value }), [-1, update]);
await page.locator('.code-run').first().waitFor();
assert.equal(await page.locator('.code-run').count(), 3, 'shell blocks of a reply only');
assert.deepEqual(await calls(), [], 'nothing runs by itself');

// An everyday command runs on one click, in the chat's folder.
const tests = blocks.nth(0);
await tests.getByRole('button', { name: 'Run', exact: true }).click();
const [[name, args]] = await calls();
assert.equal(name, 'run_chat_command');
assert.deepEqual([args.script, args.shell, args.folder], ['npm test', 'bash', '/home/me/app']);
await push({ kind: 'output', text: 'Testing 1/2\rTesting 2/2\r\n<b>12 passed</b>\r\n' });
await page.waitForFunction(() => /12 passed/.test(document.querySelector('.command-output')?.textContent || ''));
assert.equal(await tests.locator('.command-output').textContent(), 'Testing 2/2\n<b>12 passed</b>');
await tests.locator('.command-input input').fill('y');
await tests.locator('.command-input input').press('Enter');
assert.deepEqual((await calls()).at(-1), ['type_into_chat_command', { id: args.id, text: 'y' }]);
await push({ kind: 'exit', code: 0, stopped: false });
await tests.getByText(/^Finished in/).waitFor();
assert.equal(await tests.locator('.command-input').isVisible(), false);
// Its output goes into the message box after what's there, and isn't sent.
const box = page.locator('#prompt-input');
await box.fill('Is this right?');
await tests.getByRole('button', { name: 'Add to message' }).click();
assert.match(await box.inputValue(), /^Is this right\?\n\nI ran this command:\n```bash\nnpm test\n```\nIt succeeded\. Output:\n```text\nTesting 2\/2\n/);
assert.equal(await box.evaluate(n => document.activeElement === n), true);
assert.equal(await page.locator('.message.role-user').count(), 1, 'nothing was sent');
await page.screenshot({ path: `${output}/message.png` });
await box.fill('');
await tests.getByRole('button', { name: 'Hide output' }).click();
assert.equal(await tests.locator('.command-output').isVisible(), false);
await tests.getByRole('button', { name: 'Show output' }).click();

// sudo asks first; its password is masked and typed only into the command.
const install = blocks.nth(1);
await install.getByRole('button', { name: 'Run', exact: true }).click();
assert.match(await install.locator('.command-ask').innerText(), /runs as administrator/);
assert.equal((await calls()).filter(call => call[0] === 'run_chat_command').length, 1);
await page.screenshot({ path: `${output}/ask.png` });
await install.getByRole('button', { name: 'Run anyway' }).click();
await push({ kind: 'output', text: '[sudo] password for me: ' });
await push({ kind: 'secret', on: true });
const field = install.getByLabel('Password for this command');
await field.waitFor();
assert.equal(await field.getAttribute('type'), 'password');
assert.equal(await install.getByRole('button', { name: 'Add to message' }).isVisible(), false);
await field.fill('hunter2');
await page.screenshot({ path: `${output}/password.png` });
// The eye shows it and hides it again, without losing the text or your place in it.
await install.getByRole('button', { name: 'Show password' }).click();
assert.deepEqual(await field.evaluate(n => [n.type, n.value, document.activeElement === n]), ['text', 'hunter2', true]);
await page.screenshot({ path: `${output}/password-shown.png` });
await install.getByRole('button', { name: 'Hide password' }).click();
assert.equal(await field.getAttribute('type'), 'password');
await install.getByRole('button', { name: 'Show password' }).click();
await field.press('Enter');
assert.equal((await calls()).at(-1)[1].text, 'hunter2');
assert.equal(await field.inputValue(), '');
assert.equal(await field.getAttribute('type'), 'password', 'a second try starts hidden');
await push({ kind: 'secret', on: false });
await install.getByLabel('Reply to this command').waitFor();
assert.equal(await install.locator('.command-eye').isVisible(), false, 'no eye on an ordinary reply');

// Output keeps arriving while another chat is open.
await page.locator('#conversation-list, .chat-tree').first().getByText('Other chat').click();
await page.locator('.message.role-assistant').waitFor({ state: 'detached' });
await push({ kind: 'output', text: '\r\nUnpacking noai…\r\n' });
await page.locator('#conversation-list, .chat-tree').first().getByText('Release').click();
await install.getByText('Unpacking noai…').waitFor();
await install.getByRole('button', { name: 'Stop', exact: true }).click();
assert.equal((await calls()).at(-1)[0], 'stop_chat_command');
await push({ kind: 'exit', code: null, stopped: true });
await install.getByText('Stopped', { exact: true }).waitFor();
assert.equal((await page.evaluate(() => JSON.stringify({ ...localStorage }))).includes('hunter2'), false);

// A blank to fill in can't be run.
const blank = blocks.nth(3);
await blank.getByRole('button', { name: 'Run', exact: true }).click();
assert.match(await blank.locator('.command-ask').innerText(), /blank to fill in/);
assert.equal(await blank.getByRole('button', { name: 'Run anyway' }).count(), 0);

await page.screenshot({ path: `${output}/light.png` });
await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
await page.waitForTimeout(300);
await page.screenshot({ path: `${output}/dark.png` });
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(200);
assert.ok(await blocks.evaluateAll(list => list.every(n => n.scrollWidth <= n.clientWidth + 1)), 'fits a narrow window');
await page.screenshot({ path: `${output}/narrow.png` });
assert.deepEqual(errors, []);
console.log(`Run command browser check passed. Screenshots in ${output}`);
await browser.close();
