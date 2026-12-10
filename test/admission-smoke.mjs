// Exercise admission through the daemon socket with a controllable agent.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sendRequest } from '../bin/noai';

const root = await mkdtemp(path.join(tmpdir(), 'admit-'));
const data = path.join(root, 'data');
const bin = path.join(root, 'bin');
await mkdir(bin);
await mkdir(data);
await writeFile(path.join(data, 'admission-pools.json'), JSON.stringify([
  { name: 'Restart fixture', harnesses: ['codex'], model: 'spaced', spacingSeconds: 60 },
  { name: 'Fixture model', harnesses: ['codex'], model: 'fixture', concurrency: 1 },
]));
await writeFile(path.join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('app-server')) {
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {id, method} = JSON.parse(line);
    if (id == null) return;
    const result = method === 'account/rateLimits/read'
      ? {accountId:fs.readFileSync(process.env.NOAI_FIXTURE_ACCOUNT, 'utf8')} : {};
    console.log(JSON.stringify({id,result}));
  });
} else if (process.argv.includes('exec')) {
  let input = '';
  process.stdin.on('data', chunk => input += chunk);
  process.stdin.on('end', () => {
    fs.appendFileSync('started', input.trim() + '\\n');
    if (input.trim() === 'first') setInterval(() => {}, 1000);
    else console.log(JSON.stringify({type:'turn.completed',usage:{}}));
  });
}
`, { mode: 0o755 });

// A legacy exhausted window must neither hold a local chat nor count its usage.
const settings = path.join(root, '.noai', 'simulated-limits.json');
await mkdir(path.dirname(settings));
const legacy = JSON.stringify({ agents: { ollama: {
  limits: { enabled: true, windows: [{ seconds: 3600, tokens: 1 }] },
  windows: [{ startedAt: Math.floor(Date.now() / 1000), used: 100 }],
} } });
await writeFile(settings, legacy);
await writeFile(path.join(bin, 'ollama'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
await writeFile(path.join(bin, 'curl'), `#!/usr/bin/env node
if (!process.argv.at(-1).endsWith('/api/chat')) process.exit(1);
let body = '';
process.stdin.on('data', chunk => body += chunk);
process.stdin.on('end', () => {
  require('node:fs').writeFileSync('local-request.json', body);
  console.log(JSON.stringify({model:'qwen:fixture', message:{content:'ok'}, done:true, eval_count:2}));
});
`, { mode: 0o755 });

const account = path.join(root, 'account');
await writeFile(account, 'original');
const socket = path.join(data, 'control.sock');
let logs = '';
function launchDaemon() {
  const daemon = spawn(path.resolve('src-tauri/target/debug/noai'), ['--daemon'], {
    env: { ...process.env, HOME: root, NOAI_FIXTURE_ACCOUNT: account, OLLAMA_HOST: '127.0.0.1:1', NOAI_DATA_DIR: data, PATH: bin + path.delimiter + process.env.PATH },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  daemon.stderr.on('data', chunk => logs += chunk);
  return { daemon, stopped: once(daemon, 'exit') };
}
let instance = launchDaemon();
async function call(request) {
  const result = await sendRequest(socket, request);
  assert.ok(result.ok, result.error);
  return result.data;
}
async function until(check) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error('Timed out waiting for fixture. ' + logs);
}
function start(id, model = 'fixture', autoResume = false) {
  return call({ command: 'start_run', request: {
    runId: id, conversationId: id, prompt: id, projectPath: root,
    model, harness: 'codex', autoResume,
  } });
}
try {
  await until(() => call({ command: 'ping' }).then(() => true, () => false));
  await call({ command: 'start_run', request: {
    runId: 'local', conversationId: 'local', prompt: 'fixture', projectPath: root,
    model: 'qwen:fixture', harness: 'ollama', autoResume: false,
  } });
  await until(async () => (await call({ command: 'active_runs' })).length === 0);
  const local = JSON.parse(await readFile(path.join(root, 'local-request.json'), 'utf8'));
  assert.equal(local.model, 'qwen:fixture');
  assert.equal(local.options, undefined);
  assert.equal(await readFile(settings, 'utf8'), legacy);
  await start('first');
  await until(() => readFile(path.join(root, 'started'), 'utf8').then(s => s.includes('first'), () => false));
  await start('cancel-me');
  await start('account-changed', 'fixture', true);
  await start('next');
  await until(async () => (await call({command:'active_runs'})).filter(run => run.queueReason?.includes('Fixture model')).length === 3);
  await writeFile(account, 'replacement');
  await call({ command: 'cancel_run', run_id: 'cancel-me' });
  await call({ command: 'cancel_run', run_id: 'first' });
  await until(async () => (await call({ command: 'active_runs' })).length === 0);
  assert.deepEqual((await readFile(path.join(root, 'started'), 'utf8')).trim().split('\n'), ['first', 'next']);
  assert.match(await readFile(path.join(data, 'daemon-events.jsonl'), 'utf8'), /Account identity changed or could not be verified while queued/);
  await start('before-restart', 'spaced');
  await until(async () => (await call({ command: 'active_runs' })).length === 0);
  instance.daemon.kill();
  await instance.stopped;
  instance = launchDaemon();
  await until(() => call({ command: 'ping' }).then(() => true, () => false));
  await start('after-restart', 'spaced');
  await until(async () => (await call({command:'active_runs'})).some(run => run.queueReason?.includes('Restart fixture launch spacing')));
  await call({command:'cancel_run', run_id:'after-restart'});
  await until(async () => (await call({ command: 'active_runs' })).length === 0);
  assert.deepEqual((await readFile(path.join(root, 'started'), 'utf8')).trim().split('\n'), ['first', 'next', 'before-restart']);
  console.log('Restart preserved model spacing.');
  console.log('Admission smoke passed: waiting reason, queued cancellation and released capacity.');
} finally {
  instance.daemon.kill();
  await instance.stopped;
  await rm(root, {recursive:true, force:true});
}
