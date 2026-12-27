import { spawn } from 'node:child_process';
import { once } from 'node:events';

const server = spawn(process.execPath, ['scripts/dev.mjs'], {
  env: { ...process.env, NOAI_PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const stopped = once(server, 'exit');
try {
  let output = '';
  const url = await Promise.race([
    (async () => {
      for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
        output += chunk;
        const ready = output.match(/Noai preview: (http:\/\/127\.0\.0\.1:\d+)/);
        if (ready) return ready[1];
      }
      throw new Error('Preview server did not report its address');
    })(),
    stopped.then(([code]) => { throw new Error(`Preview server exited with code ${code}`); }),
  ]);
  const env = { ...process.env, NOAI_TEST_URL: url, NOAI_PREVIEW: url };
  const results = await Promise.all(['test/browser.mjs', 'test/browser/jobs.mjs', 'test/browser/tour.mjs', 'test/browser/dangerous.mjs', 'test/browser/limits.mjs', 'test/browser/queue.mjs', 'test/browser/session-switch.mjs', 'test/browser/dashboard-pages.mjs', 'test/browser/chat-select.mjs', 'test/browser/slash.mjs', 'test/browser/off-hours.mjs', 'test/browser/cost.mjs', 'test/browser/chat-window.mjs', 'test/browser/dock.mjs', 'test/browser/usage-models.mjs', 'test/browser/settings-search.mjs', 'test/browser/job-inbox.mjs', 'test/browser/chat-bubbles.mjs', 'test/browser/accent-picker.mjs', 'test/browser/run-command.mjs'].map(
    script => once(spawn(process.execPath, [script], { env, stdio: 'inherit' }), 'exit'),
  ));
  if (results.some(([code]) => code !== 0)) process.exitCode = 1;
} finally {
  server.kill();
  await stopped;
}
