// The first-run tour: opens once, shows sample data on the real pages, can be
// skipped or paged through, saves that it was seen, and replays from Settings.
// All IPC is synthetic; nothing reaches the daemon.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.NOAI_CHROMIUM || undefined });
const output = process.env.NOAI_SCREENSHOTS || '/tmp/noai-tour';
await mkdir(output, { recursive: true });
const url = process.env.NOAI_PREVIEW || 'http://127.0.0.1:1420';

function fixture() {
  const now = Math.floor(Date.now() / 1000);
  window.tourCalls = [];
  window.realTasks = [{ id: 'mine', title: 'My real job', prompt: 'Real', harness: 'codex', projectPath: '/real', status: 'scheduled', nextRunAt: now + 3600, createdAt: now }];
  window.__TAURI__ = {
    event: { listen: async () => () => {} },
    core: { invoke: async (command, args) => {
      switch (command) {
        case 'get_tour': return JSON.parse(localStorage.getItem('fixture.tour') || '{"seen":false}');
        case 'set_tour': { window.tourCalls.push(args); const value = { seen: true, ...args }; localStorage.setItem('fixture.tour', JSON.stringify(value)); return value; }
        case 'load_workspace': return null;
        case 'runtime_status': return { platform: 'linux', harnesses: [{ id: 'codex', label: 'Codex', installed: true, permissions: [{ id: 'workspace-network', label: 'Project + network' }] }, { id: 'claude', label: 'Claude Code', installed: true, permissions: [{ id: 'provider-default', label: 'Existing CLI settings' }] }] };
        case 'list_scheduled_tasks': return structuredClone(window.realTasks);
        case 'list_local_sessions': return { sessions: [] };
        case 'get_activity_metrics': return { records: [] };
        default: if (/^(create|edit|cancel|retry|start_run|delete)/.test(command)) throw new Error(`Unexpected change: ${command}`); return [];
      }
    } },
  };
}

try {
  for (const [width, height, theme] of [[1280, 820, 'light'], [1280, 820, 'dark'], [390, 760, 'light']]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(fixture);
    await page.addInitScript(theme => localStorage.setItem('noai.appearance', JSON.stringify({ theme, v: 2 })), theme);
    await page.goto(url);
    const tour = page.locator('#tour');
    await tour.waitFor();
    assert.equal(await page.locator('.tour-counter').textContent(), '1 of 13');
    assert.equal(await page.locator('.tour-next').textContent(), 'Start tour');
    await page.screenshot({ path: `${output}/${theme}-${width}-01-welcome.png` });

    // Page through every step; each shows its page and (on desktop) an arrow at its target.
    const shots = [];
    for (let step = 2; step <= 13; step++) {
      await page.locator('.tour-next').click();
      await page.waitForFunction(n => document.querySelector('.tour-counter')?.textContent === `${n} of 13`, step);
      await page.waitForTimeout(900);
      const id = await tour.getAttribute('data-step');
      shots.push(id);
      await page.screenshot({ path: `${output}/${theme}-${width}-${String(step).padStart(2, '0')}-${id}.png` });
      if (width > 900 && !['done'].includes(id)) {
        assert.equal(await page.locator('.tour-arrow').isVisible(), true, `arrow on ${id}`);
        // The card never sits on top of what the arrow points at.
        const [card, spot] = await Promise.all([page.locator('.tour-card').boundingBox(), page.locator('.tour-spot').boundingBox()]);
        const overlap = !(card.x + card.width <= spot.x || spot.x + spot.width <= card.x || card.y + card.height <= spot.y || spot.y + spot.height <= card.y);
        if (overlap && !['jobs-list', 'sessions', 'accounts', 'dashboard-scroll'].includes(id)) assert.fail(`card covers the target on ${id}`);
      }
      if (id === 'jobs-list') assert.ok(await page.getByText('Nightly test run').first().isVisible(), 'sample jobs on the real Jobs page');
      if (id === 'jobs-list') assert.equal(await page.getByText('My real job').count(), 0, 'real jobs are hidden during the tour');
      if (id === 'sessions') assert.ok(await page.getByText('Fix the checkout rounding bug').first().isVisible(), 'sample sessions');
      if (['dashboard-scroll', 'jobs-list', 'sessions'].includes(id)) assert.equal(await page.locator('.tour-scroll').isVisible(), true, `scroll hint on ${id}`);
    }
    assert.equal(await page.locator('.tour-next').textContent(), 'Finish');
    // Dots jump between steps, and Back goes back.
    await page.locator('.tour-dot[data-step="6"]').click();
    await page.waitForFunction(() => document.querySelector('.tour-counter')?.textContent === '7 of 13');
    await page.locator('.tour-back').click();
    await page.waitForFunction(() => document.querySelector('.tour-counter')?.textContent === '6 of 13');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.tour-counter')?.textContent === '7 of 13');
    await page.locator('.tour-dot[data-step="12"]').click();
    await page.locator('.tour-next').click();
    await tour.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.tourCalls.at(-1)), { outcome: 'finished', step: 12 });
    // Real data is back once the tour ends.
    await page.locator('[data-view="jobs"]').first().evaluate(node => node.click());
    await page.getByText('My real job').first().waitFor();
    assert.equal(await page.getByText('Nightly test run').count(), 0);

    // Seen: a reload doesn't open it again.
    await page.reload();
    await page.locator('#app:not([inert])').waitFor();
    await page.waitForTimeout(900);
    assert.equal(await tour.count(), 0);

    // Replay from Settings, then Skip (and Escape) end it at once and save "skipped".
    await page.locator('[data-view="settings"]').first().evaluate(node => node.click());
    await page.locator('#tour-replay').click();
    await tour.waitFor();
    await page.locator('.tour-next').click();
    await page.locator('.tour-next').click();
    await page.locator('.tour-skip').click();
    await tour.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.tourCalls.at(-1)), { outcome: 'skipped', step: 2 });
    assert.equal(await page.locator('#view-settings').isVisible(), true, 'returns to where it was replayed from');
    await page.locator('#tour-replay').click();
    await tour.waitFor();
    await page.keyboard.press('Escape');
    await tour.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.tourCalls.at(-1).outcome), 'skipped');
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(`Tour browser check passed. Screenshots in ${output}`);
} finally {
  await browser.close();
}
