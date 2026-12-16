// Optional browser check: opening a session's conversation scrolls only the page
// area, never the window frame (which would hide the header and clip the sidebar).
// Run against scripts/dev.mjs: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/browser/session-scroll.mjs
// All IPC is synthetic.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const now = Math.floor(Date.now() / 1000);
    // Enough messages that the conversation starts below the fold.
    const messages = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Message ${i} `.repeat(30) }));
    window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (command) => { if (command === 'get_tour') return { seen: true };
      switch (command) {
        case 'load_workspace': return null;
        case 'runtime_status': return { platform: 'linux', harnesses: [] };
        case 'list_local_sessions': return { sessions: [{ id: 'fixture', sessionId: 'fixture', title: 'Fixture session', harness: 'codex', projectPath: '/fixture/project', startedAt: now - 1000, updatedAt: now, messageCount: messages.length }] };
        case 'get_local_session': return { messages, records: [] };
        default: return [];
      }
    } } };
  });
  await page.goto(process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420');
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(`${process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420'}/#session=fixture`);
    await page.locator('#app-splash').waitFor({ state: 'hidden' }).catch(() => {});
    await page.evaluate(() => document.querySelector('#app-splash .splash-skip, #app-splash button')?.click());
    await page.locator('[data-view="sessions"]').first().evaluate(node => node.click());
    await page.getByRole('button', { name: /Fixture session/ }).first().click();
    await page.locator('#session-open-conversation').click();
    await page.locator('#session-transcript').getByText('Message 0', { exact: false }).first().waitFor();
    const frame = await page.evaluate(() => ({
      shell: [document.querySelector('.app-shell').scrollTop, document.querySelector('.app-shell').scrollLeft],
      mainFrame: document.querySelector('.main-frame').scrollTop,
      window: [scrollX, scrollY],
      header: Math.round(document.querySelector('.topbar').getBoundingClientRect().top),
    }));
    assert.deepEqual(frame, { shell: [0, 0], mainFrame: 0, window: [0, 0], header: 0 }, `Frame moved at ${width}px`);
    assert.ok(await page.evaluate(() => document.querySelector('.main-content').scrollTop > 0), `The page area scrolls to the conversation at ${width}px`);
  }
  console.log('Session scroll check passed: opening a conversation keeps the header and frame in place.');
} finally {
  await browser.close();
}
