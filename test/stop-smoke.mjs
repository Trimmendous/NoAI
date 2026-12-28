// Stop run and Force stop through the real service, with stand-in agents: one
// that wraps up when asked, one that ignores it and moved a command into a
// group of its own, and one whose leftover command holds its output open.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sendRequest } from '../bin/noai';

const root = await mkdtemp(path.join(tmpdir(), 'stop-'));
const data = path.join(root, 'data'), bin = path.join(root, 'bin'), socket = path.join(data, 'control.sock');
await mkdir(bin); await mkdir(data);
await writeFile(path.join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs'), { spawn } = require('node:child_process');
if (process.argv.includes('app-server')) {
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {id, method} = JSON.parse(line);
    if (id != null) console.log(JSON.stringify({id,result:method === 'account/rateLimits/read' ? {accountId:'fixture',rateLimits:{primary:{usedPercent:5}}} : {}}));
  });
} else if (process.argv.includes('exec')) {
  let input = '';
  process.stdin.on('data', chunk => input += chunk);
  process.stdin.on('end', () => {
    const kind = /agent-(\\w+)/.exec(input)[1];
    const say = text => console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
    process.on('SIGINT', () => {
      if (kind === 'stubborn') { fs.writeFileSync('ignored', ''); return; }
      say('Wrapping up.');
      setTimeout(() => process.exit(0), 200);
    });
    if (kind === 'stubborn') fs.writeFileSync('moved-pid', String(spawn('sleep', ['300'], {detached:true, stdio:'ignore'}).pid));
    if (kind === 'leftover') spawn('sh', ['-c', "trap '' INT; sleep 300"], {stdio:'inherit'});
    setInterval(() => {}, 1000);
    say('Started ' + kind);
    fs.writeFileSync('ready-' + kind, '');
  });
}
`, { mode: 0o755 });
let logs = '';
const daemon = spawn(path.resolve('src-tauri/target/debug/noai'), ['--daemon'], {
  env: { ...process.env, HOME: root, NOAI_DATA_DIR: data, PATH: bin + path.delimiter + process.env.PATH }, stdio: ['ignore', 'ignore', 'pipe'],
});
const stopped = once(daemon, 'exit');
daemon.stderr.on('data', chunk => logs += chunk);
const send = request => sendRequest(socket, request);
const call = async request => { const result = await send(request); assert.ok(result.ok, result.error); return result.data; };
async function until(what, check) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { if (await check()) return; await delay(50); }
  throw new Error(`Timed out waiting for ${what}. ${logs}`);
}
const task = async id => (await call({ command: 'list' })).find(item => item.id === id);
const lastRun = async id => (await call({ command: 'runs', id })).at(-1);
async function start(kind, every) {
  const folder = path.join(root, kind);
  await mkdir(folder);
  const job = await call({ command: 'create', input: { title: kind, prompt: `agent-${kind}`, harness: 'codex', model: null, projectPath: folder, startAt: Math.floor(Date.now() / 1000), intervalSeconds: every, autoResume: true, dangerouslyBypassPermissions: false } });
  return { id: job.id, folder, ready: () => until(`${kind} to start`, async () => existsSync(path.join(folder, `ready-${kind}`))) };
}
const finished = id => until('the run to stop', async () => (await lastRun(id)).status !== 'running');
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
try {
  await until('the service', () => call({ command: 'ping' }).then(() => true, () => false));
  const [polite, stubborn, leftover] = await Promise.all([start('polite', 3600), start('stubborn', null), start('leftover', null)]);
  await Promise.all([polite.ready(), stubborn.ready(), leftover.ready()]);

  // Asked: the agent wraps up, its last words are kept and the job stays scheduled.
  assert.equal((await call({ command: 'stop_run', id: polite.id })).status, 'running');
  await finished(polite.id);
  let run = await lastRun(polite.id);
  assert.equal(run.status, 'cancelled');
  assert.equal(run.stopRequest, 'asked');
  assert.match(run.result, /You stopped this run/);
  assert.ok(run.events.some(event => event.text === 'Wrapping up.'));
  const repeating = await task(polite.id);
  assert.equal(repeating.status, 'scheduled');
  assert.ok(repeating.nextRunAt > Date.now() / 1000);
  assert.match((await send({ command: 'stop_run', id: polite.id })).error, /no run in progress/);

  // Ignored: it carries on until it's forced, and nothing is left running.
  await call({ command: 'stop_run', id: stubborn.id });
  await until('the request to arrive', async () => existsSync(path.join(stubborn.folder, 'ignored')));
  await delay(500);
  run = await lastRun(stubborn.id);
  assert.equal(run.status, 'running');
  assert.equal(run.stopRequest, 'asked');
  const moved = Number(await readFile(path.join(stubborn.folder, 'moved-pid'), 'utf8'));
  assert.ok(alive(moved));
  await call({ command: 'stop_run', id: stubborn.id, force: true });
  await finished(stubborn.id);
  run = await lastRun(stubborn.id);
  assert.equal(run.status, 'cancelled');
  assert.match(run.result, /force stopped/);
  await until('its command to end', async () => !alive(moved));
  assert.equal((await task(stubborn.id)).status, 'cancelled');

  // The agent stops, but a command it left holds its output open.
  await call({ command: 'stop_run', id: leftover.id });
  await finished(leftover.id);
  assert.equal((await lastRun(leftover.id)).status, 'cancelled');
  await until('no active runs', async () => (await call({ command: 'active_runs' })).length === 0);
  console.log('Stop smoke passed: asked, ignored then forced, moved and leftover commands ended, repeating job kept.');
} finally {
  daemon.kill('SIGTERM');
  await stopped;
  await rm(root, { recursive: true, force: true });
}
