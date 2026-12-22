// After /clear the chat continues the new session: an older run's saved
// session (in the resume-jobs list) must not put the old one back. All IPC is synthetic.
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';
function fixture() {
  const now = new Date().toISOString();
  window.calls = [];
  const oldRun = { id: 'job-old', runId: 'r-old', conversationId: 'c1', harness: 'claude', status: 'needs_attention', reason: 'Stopped', events: [{ eventId: 1, type: 'session', resumeId: 'old-session' }, { eventId: 2, type: 'text', text: 'Earlier reply' }] };
  window.__TAURI__ = {
    event: { listen: async () => () => {}, emitTo: async () => {} },
    core: { invoke: async (command, args) => {
      window.calls.push({ command, args });
      switch (command) {
        case 'get_tour': return { seen: true };
        case 'load_workspace': return { conversations: [{ id: 'c1', title: 'Cleared chat', harness: 'claude', projectPath: '/tmp', resumeId: 'new-session', dangerouslyBypassPermissions: true, messages: [
          { id: 'u1', role: 'user', content: 'fix it' }, { id: 'a1', role: 'assistant', content: 'Earlier reply', status: 'complete', runId: 'r-old', lastEventId: 2 },
          { id: 'u2', role: 'user', content: '/clear' }, { id: 'a2', role: 'assistant', content: 'Conversation cleared. Your next message starts a fresh session.', status: 'complete', runId: 'r-clear', lastEventId: 3 },
        ], updatedAt: now, createdAt: now }], activeConversationId: 'c1', preferences: {} };
        case 'runtime_status': return { platform: 'macos', harnesses: [{ id: 'claude', label: 'Claude Code', installed: true, approvals: true }] };
        case 'get_resume_jobs': return [oldRun];
        case 'ensure_project': return '/tmp';
        case 'list_local_sessions': return { sessions: [] };
        case 'get_activity_metrics': return { records: [] };
        case 'start_run': case 'save_workspace': return null;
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
await page.waitForFunction(() => window.calls.filter(c => c.command === 'get_resume_jobs').length > 0);
await page.waitForTimeout(300);
await page.locator('#prompt-input').fill('next question');
await page.locator('#prompt-input').press('Enter');
const start = await page.waitForFunction(() => window.calls.find(c => c.command === 'start_run')?.args);
const request = (await start.jsonValue()).request;
assert.equal(request.resumeId, 'new-session');
assert.deepEqual(errors, []);
console.log('Session browser check passed: an older run doesn’t undo /clear.');
await browser.close();
