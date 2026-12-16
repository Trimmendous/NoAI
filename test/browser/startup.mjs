// Run against the local preview with PLAYWRIGHT_MODULE pointing to Playwright.
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'matrix']) {
    const page = await browser.newPage({ viewport: { width: theme === 'dark' ? 1280 : 390, height: 800 }, reducedMotion: 'reduce' });
    await page.addInitScript(theme => {
      const preferences = { theme, palette: 'purple', paletteVersion: 2 };
      localStorage.setItem('noai.appearance', JSON.stringify({ ...preferences, v: 2 }));
      const workspace = new Promise(resolve => {
        window.restoreWorkspace = () => resolve({ preferences });
      });
      const runtime = new Promise((resolve, reject) => {
        window.finishAgentScan = () => theme === 'matrix'
          ? reject(new Error('Agent scan unavailable'))
          : resolve({ platform: 'linux', harnesses: [] });
      });
      const now = Math.floor(Date.now() / 1000);
      const tasks = [
        { id: 'scheduled', title: 'Next review', status: 'scheduled' },
        { id: 'paused', title: 'Paused review', status: 'paused' },
      ].map(task => ({ ...task, prompt: 'Review', harness: 'codex', intervalSeconds: 3600, nextRunAt: now + 3600, createdAt: now }));
      window.__TAURI__ = {
        event: { listen: async () => () => {} },
        core: { invoke: async (command, args) => { if (command === 'get_tour') return { seen: true };
          switch (command) {
            case 'load_workspace': return workspace;
            case 'runtime_status': window.scanningAgents = true; return runtime;
            case 'list_scheduled_tasks': return structuredClone(tasks);
            case 'resume_scheduled_task': {
              const task = tasks.find(task => task.id === args.id);
              task.status = 'scheduled';
              return structuredClone(task);
            }
            case 'get_activity_metrics': return { records: [] };
            default: return [];
          }
        } },
      };
    }, theme);
    await page.goto(process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420');

    const splash = page.locator('#app-splash');
    const dashboard = page.locator('#home-dashboard');
    await splash.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(await page.locator('html').getAttribute('data-palette'), 'purple');
    if (theme === 'matrix') assert.equal(await page.locator('html').getAttribute('data-skin'), 'matrix');
    assert.equal(await splash.locator('.wordmark-cursor').evaluate(node => getComputedStyle(node).animationName), 'none');
    assert.equal(await page.locator('#app').getAttribute('inert'), '');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await page.evaluate(() => window.restoreWorkspace());
    await page.waitForFunction(() => window.scanningAgents);
    await splash.getByText('Detecting local agents…').waitFor();
    assert.equal(await splash.isVisible(), true);
    if (theme === 'matrix') {
      // Skip opens the app while detection is still running.
      await splash.getByRole('button', { name: 'Skip agent detection' }).click();
      await splash.waitFor({ state: 'hidden' });
      await page.evaluate(() => window.finishAgentScan());
      await page.getByText('Runtime unavailable', { exact: true }).waitFor({ state: 'attached' });
    } else {
      await page.evaluate(() => window.finishAgentScan());
      await splash.waitFor({ state: 'hidden' });
    }
    assert.equal(await page.locator('#app').getAttribute('inert'), null);
    await dashboard.waitFor();

    await page.locator('button[data-view="jobs"]').evaluate(button => button.click());
    const job = title => page.locator('.job-table-row').filter({ hasText: title });
    await job('Next review').waitFor();
    assert.equal(await job('Paused review').count(), 0);
    await page.locator('.job-filter.is-attention').click();
    assert.equal(await job('Paused review').count(), 0);
    await page.locator('.job-filter.is-paused').click();
    await job('Paused review').getByRole('button', { name: 'Resume', exact: true }).click();
    await job('Paused review').waitFor({ state: 'detached' });
    await page.locator('.job-filter.is-scheduled').click();
    await job('Paused review').waitFor();
    await page.close();
  }
  console.log('Startup screen, skip and paused jobs passed browser verification.');
} finally {
  await browser.close();
}
