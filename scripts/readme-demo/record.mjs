// Records the README walkthrough (GIF + screenshots) from invented demo data.
//
//   NOAI_PORT=1438 node scripts/dev.mjs &
//   NOAI_PLAYWRIGHT=/abs/path/node_modules/playwright/index.mjs node scripts/readme-demo/record.mjs
//
// Needs Google Chrome and ffmpeg. Writes docs/images/*.png and docs/images/tour.gif.
import { readFile, mkdir, rm, readdir, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.NOAI_PLAYWRIGHT || 'playwright');
const here = fileURLToPath(new URL('.', import.meta.url));
const out = fileURLToPath(new URL('../../docs/images/', import.meta.url));
const tmp = '/tmp/noai-readme-video';
const url = process.env.NOAI_PREVIEW_URL || 'http://127.0.0.1:1438/';
const size = { width: 1440, height: 900 };
await mkdir(out, { recursive: true }); await rm(tmp, { recursive: true, force: true });

const fixture = await readFile(`${here}fixture.js`, 'utf8');
// A cursor you can see in the recording, with a ring on each click.
const cursor = `addEventListener('DOMContentLoaded', () => {
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;width:22px;height:22px;margin:-3px 0 0 -3px;pointer-events:none;transition:transform .08s';
  dot.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 2l7 19 2.6-7.4L20 11z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.body.append(dot);
  addEventListener('mousemove', e => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
  addEventListener('mousedown', e => {
    dot.style.transform = 'scale(.85)';
    const ring = document.createElement('div');
    ring.style.cssText = 'position:fixed;z-index:99998;pointer-events:none;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:3px solid rgba(80,160,255,.9);left:' + e.clientX + 'px;top:' + e.clientY + 'px;transition:transform .45s,opacity .45s';
    document.body.append(ring); requestAnimationFrame(() => { ring.style.transform = 'scale(1.8)'; ring.style.opacity = '0'; });
    setTimeout(() => ring.remove(), 500);
  }, true);
  addEventListener('mouseup', () => { dot.style.transform = ''; }, true);
});`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, recordVideo: { dir: tmp, size } });
const page = await context.newPage();
const errors = []; page.on('pageerror', error => errors.push(error.message));
await page.addInitScript(fixture);
await page.addInitScript(cursor);
const wait = ms => page.waitForTimeout(ms);
let mouse = { x: 720, y: 450 };
async function moveTo(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Not visible: ${locator}`);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y, { steps: Math.max(8, Math.round(Math.hypot(x - mouse.x, y - mouse.y) / 25)) });
  mouse = { x, y };
}
async function click(locator, pause = 900) { await moveTo(locator); await wait(150); await page.mouse.down(); await page.mouse.up(); await wait(pause); }
const nav = view => page.locator(`.primary-nav [data-view="${view}"]`).first();
const shot = name => page.screenshot({ path: `${out}${name}.png` });
const emit = (type, extra = {}) => page.evaluate(([type, extra]) => {
  const run = window.__demo.lastRun;
  window.__demo.emit('noai:run', { runId: run.runId, conversationId: run.conversationId, type, ...extra });
}, [type, extra]);

try {
  await page.goto(url);
  await page.mouse.move(mouse.x, mouse.y);
  await page.locator('#metrics-chart svg').waitFor();
  await wait(1200); await shot('dashboard');
  await page.mouse.wheel(0, 650); await wait(1400); await shot('dashboard-charts');
  await page.mouse.wheel(0, -650); await wait(500);

  await click(nav('models'), 2200); await shot('models-orbits');
  await click(nav('accounts'), 1800); await shot('accounts');

  // A chat: send, watch it work, then open its stats.
  await click(nav('chat'), 700);
  await click(page.locator('#prompt-input'), 200);
  await page.keyboard.type('Add rate limiting to the upload API', { delay: 35 });
  await wait(300);
  await click(page.locator('#send-button'), 600);
  await page.waitForFunction(() => window.__demo.lastRun);
  await emit('session', { resumeId: 'demo-chat' });
  await emit('activity', { text: 'Grep\nrouter.post("/upload"' }); await wait(900);
  await emit('activity', { text: 'Read\nsrc/routes/upload.ts' }); await wait(900);
  await emit('reasoning', { text: 'A token bucket per user keeps bursts friendly.' }); await wait(700);
  await emit('activity', { text: 'Edit\nsrc/routes/upload.ts' }); await wait(700);
  await emit('activity', { text: 'Bash\nnpm test -- upload' }); await wait(500);
  await shot('chat-working'); await wait(900);
  await emit('text', { text: 'Done. Uploads are now limited to **20 a minute per user**, with a `Retry-After` header when the limit is hit.\n\n- `src/middleware/rate-limit.ts`: token bucket, keyed by user\n- `src/routes/upload.ts`: uses it\n- 6 new tests; all 148 pass' });
  await emit('usage', { usage: { kind: 'tokens', scope: 'turn', inputTokens: 48200, outputTokens: 3100 } });
  await emit('done');
  await page.locator('#composer-stats:not([disabled])').waitFor({ timeout: 5000 });
  await wait(1200); await shot('chat-done');
  await click(page.locator('#composer-stats'), 2000); await shot('session-from-chat');
  await click(page.locator('#session-back'), 1400);

  await click(nav('jobs'), 1800); await shot('jobs');
  await click(nav('home'), 1500);
} finally {
  await context.close(); await browser.close();
}
if (errors.length) console.error('Page errors:', errors);

// Video → GIF (two-pass palette keeps it small and sharp).
const [video] = (await readdir(tmp)).filter(name => name.endsWith('.webm'));
await rename(`${tmp}/${video}`, `${tmp}/tour.webm`);
const filters = 'fps=12,scale=1100:-1:flags=lanczos';
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${tmp}/tour.webm`, '-vf', `${filters},palettegen=stats_mode=diff`, `${tmp}/palette.png`]);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${tmp}/tour.webm`, '-i', `${tmp}/palette.png`, '-lavfi', `${filters}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, `${out}tour.gif`]);
console.log(`Wrote ${out}tour.gif and screenshots`);
