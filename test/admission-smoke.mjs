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
  { name: 'Storage fixture', harnesses: ['codex'], model: 'storage', spacingSeconds: 10 },
  { name: 'Restart fixture', harnesses: ['codex'], model: 'spaced', spacingSeconds: 60 },
  { name: 'Fixture model', harnesses: ['codex'], model: 'fixture', concurrency: 1 },
]));
await writeFile(path.join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('app-server')) {
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {id, method} = JSON.parse(line);
    if (id == null) return;
    let primary = {usedPercent:85};
    if (method === 'account/rateLimits/read' && fs.existsSync(process.env.NOAI_FIXTURE_RESET)) {
      const reset = Number(fs.readFileSync(process.env.NOAI_FIXTURE_RESET, 'utf8'));
      if (reset) primary = {usedPercent:100, resetsAt:reset};
      else fs.writeFileSync(process.env.NOAI_FIXTURE_RESET, String(Math.floor(Date.now()/1000) + 3600));
    }
    const result = method === 'account/rateLimits/read'
      ? {accountId:fs.readFileSync(process.env.NOAI_FIXTURE_ACCOUNT, 'utf8'),rateLimits:{primary}} : {};
    console.log(JSON.stringify({id,result}));
  });
} else if (process.argv.includes('exec')) {
  let input = '';
  process.stdin.on('data', chunk => input += chunk);
  process.stdin.on('end', () => {
    fs.appendFileSync('started', (input.includes('fairness job marker') ? 'job' : input.trim()) + '\\n');
    if (['first', 'fair-blocker', 'reset-blocker'].includes(input.trim())) setInterval(() => {}, 1000);
    else if (input.trim() === 'model-limit') {
      console.log(JSON.stringify({type:'turn.failed',error:{message:'You have exhausted your quota on this model. Retry after 180 seconds'}}));
      process.exitCode = 1;
    } else if (input.trim() === 'timed-limit') {
      console.log(JSON.stringify({type:'turn.failed',error:{message:'Usage limit reached. Retry after 120 seconds'}}));
      process.exitCode = 1;
    } else if (input.trim() === 'survivor') {
      const timer = setInterval(() => {
        if (fs.existsSync('release-survivor')) clearInterval(timer);
      }, 50);
      setTimeout(() => process.exit(1), 30000).unref();
    } else console.log(JSON.stringify({type:'turn.completed',usage:{}}));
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
const models = path.join(root, 'models');
const manifestDir = path.join(models, 'manifests', 'registry.ollama.ai', 'library', 'qwen');
await mkdir(manifestDir, { recursive: true });
await writeFile(path.join(manifestDir, 'fixture'), '{}');
await writeFile(path.join(bin, 'ollama'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
await writeFile(path.join(bin, 'curl'), `#!/usr/bin/env node
if (!process.argv.at(-1).endsWith('/api/chat')) process.exit(1);
let body = '';
process.stdin.on('data', chunk => body += chunk);
process.stdin.on('end', () => {
  if (JSON.parse(body).messages.at(-1).content === 'capacity fixture') {
    console.log(JSON.stringify({error:'server busy, please try again.  maximum pending requests exceeded'}));
    process.exitCode = 22;
    return;
  }
  require('node:fs').writeFileSync('local-request.json', body);
  console.log(JSON.stringify({model:'qwen:fixture', message:{content:'ok'}, done:true, done_reason:'length', eval_count:2}));
});
`, { mode: 0o755 });

const account = path.join(root, 'account');
await writeFile(account, 'original');
const socket = path.join(data, 'control.sock');
let logs = '';
function launchDaemon() {
  const daemon = spawn(path.resolve('src-tauri/target/debug/noai'), ['--daemon'], {
    env: { ...process.env, HOME: root, NOAI_FIXTURE_ACCOUNT: account, NOAI_FIXTURE_RESET: path.join(root, 'reset'), OLLAMA_MODELS: models, OLLAMA_HOST: '127.0.0.1:1', NOAI_DATA_DIR: data, PATH: bin + path.delimiter + process.env.PATH },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  daemon.stderr.on('data', chunk => logs += chunk);
  return { daemon, stopped: once(daemon, 'exit') };
}
let instance = launchDaemon();
async function call(request) {
  let result = await sendRequest(socket, request);
  // The daemon rejected the read before dispatch. Retrying this specific
  // response cannot duplicate a mutation, unlike a lost response.
  if (!result.ok && result.error?.startsWith('Cannot read request: Resource temporarily unavailable')) {
    result = await sendRequest(socket, request);
  }
  assert.ok(result.ok, result.error);
  return result.data;
}
async function until(check) {
  const deadline = Date.now() + 20000;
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
  await call({ command: 'start_run', request: {
    runId: 'discovered', conversationId: 'discovered', prompt: 'discover the default', projectPath: root,
    harness: 'ollama', autoResume: true,
  } });
  await until(async () => (await call({ command: 'active_runs' })).length === 0);
  const discovered = JSON.parse(await readFile(path.join(root, 'local-request.json'), 'utf8'));
  assert.equal(discovered.messages.at(-1).content, 'discover the default');
  assert.equal(discovered.model, 'qwen:fixture');
  assert.equal(discovered.options, undefined);
  const events = (await readFile(path.join(data, 'daemon-events.jsonl'), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line).payload).filter(event => event.runId === 'discovered');
  assert.ok(events.some(event => event.type === 'notice' && event.outputTruncated === true && event.text.includes('length limit')));
  assert.ok(events.some(event => event.type === 'done'));
  assert.ok(!events.some(event => ['error', 'waiting'].includes(event.type)));
  assert.equal(await readFile(settings, 'utf8'), legacy);
  await call({ command: 'start_run', request: {
    runId: 'local-busy', conversationId: 'local-busy', prompt: 'capacity fixture', projectPath: root,
    model: 'qwen:fixture', harness: 'ollama', autoResume: true,
  } });
  await until(async () => {
    const history = (await readFile(path.join(data, 'daemon-events.jsonl'), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line).payload).filter(event => event.runId === 'local-busy');
    if (!history.some(event => event.type === 'error')) return false;
    assert.match(history.find(event => event.type === 'error').text, /request queue is full/);
    assert.ok(!history.some(event => ['session', 'waiting', 'usage'].includes(event.type)));
    return true;
  });
  assert.equal((await call({ command: 'get_rate_gates' })).ollama.light, 'go');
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
  await start('after-restart', 'spaced');
  await until(async () => (await call({command:'active_runs'})).some(run => run.runId === 'after-restart' && run.queueReason));
  instance.daemon.kill();
  await instance.stopped;
  instance = launchDaemon();
  await until(() => call({ command: 'ping' }).then(() => true, () => false));
  await until(async () => (await call({command:'active_runs'})).some(run => run.queueReason?.includes('Restart fixture launch spacing')));
  const spacingWait = (await call({ command: 'active_runs' })).find(run => run.runId === 'after-restart');
  assert.equal(spacingWait.model, 'spaced');
  assert.equal(spacingWait.harness, 'codex');
  assert.match(spacingWait.queueReason, /Eligible at \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  await until(async () => (await readFile(path.join(data, 'daemon-events.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line).payload)
    .some(event => event.runId === 'after-restart' && event.type === 'queued' && event.text === spacingWait.queueReason));
  await call({command:'cancel_run', run_id:'after-restart'});
  await until(async () => (await call({ command: 'active_runs' })).length === 0);
  assert.deepEqual((await readFile(path.join(root, 'started'), 'utf8')).trim().split('\n'), ['first', 'next', 'before-restart']);
  await start('fair-blocker');
  await until(() => readFile(path.join(root, 'started'), 'utf8').then(s => s.includes('fair-blocker')));
  await call({ command: 'create', input: {
    title: 'Fairness fixture', prompt: 'fairness job marker', projectPath: root,
    harness: 'codex', model: 'fixture', startAt: Math.floor(Date.now() / 1000),
  } });
  await until(async () => (await call({ command: 'active_runs' })).some(run => run.queueReason?.includes('Fixture model')));
  await call({ command: 'set_automation', input: { reservePercent: 20 } });
  await until(async () => (await call({ command: 'active_runs' })).some(run => run.queueReason?.includes('Held by your usage budget')));
  await call({ command: 'set_automation', input: { reservePercent: null } });
  await until(async () => (await call({ command: 'active_runs' })).some(run => run.queueReason?.includes('Fixture model')));
  for (const id of ['chat-a', 'chat-b', 'chat-c', 'chat-d']) await start(id);
  await call({ command: 'cancel_run', run_id: 'fair-blocker' });
  await until(async () => (await call({ command: 'active_runs' })).length === 0);
  const order = (await readFile(path.join(root, 'started'), 'utf8')).trim().split('\n');
  assert.deepEqual(order.slice(-6), ['fair-blocker', 'chat-a', 'chat-b', 'job', 'chat-c', 'chat-d']);
  await start('reset-blocker');
  await until(async () => (await readFile(path.join(root, 'started'), 'utf8')).trim().endsWith('reset-blocker'));
  await writeFile(path.join(root, 'reset'), '0');
  const resetJob = await call({ command: 'create', input: {
    title: 'New reset while queued', prompt: 'must wait for reset', projectPath: root,
    harness: 'codex', model: 'fixture', autoResume: false, startAt: Math.floor(Date.now() / 1000),
  } });
  const waitingForReset = async () => (await call({command:'active_runs'}))
    .some(run => run.queueReason?.includes('a usage limit is used up'));
  await until(waitingForReset);
  await call({command:'set_automation', input:{reservePercent:10}});
  await call({command:'cancel_run', run_id:'reset-blocker'});
  await until(async () => (await call({command:'active_runs'})).length === 1);
  const [{ runId: heldRunId }] = await call({command:'active_runs'});
  instance.daemon.kill();
  await instance.stopped;
  instance = launchDaemon();
  await until(() => call({command:'ping'}).then(() => true, () => false));
  await until(waitingForReset);
  const [restored] = await call({command:'active_runs'});
  assert.equal(restored.runId, heldRunId);
  assert.equal(restored.model, 'fixture');
  assert.equal(restored.harness, 'codex');
  assert.ok(await waitingForReset());
  assert.ok(!(await readFile(path.join(root, 'started'), 'utf8')).includes('must wait for reset'));
  // The earlier 85% budget reading leaves room under a 10% reserve, but the
  // provider now reports exhaustion. This first launch has no capacity wait.
  const fresh = await call({command:'create', input:{
    title:'Reset before first launch', prompt:'first launch must wait', projectPath:root,
    harness:'codex', model:'fixture', autoResume:false, startAt:Math.floor(Date.now()/1000),
  }});
  const reset = Number(await readFile(path.join(root, 'reset'), 'utf8'));
  await until(async () => (await call({command:'list'})).some(job =>
    job.id === fresh.id && job.status === 'scheduled' && job.nextRunAt === reset + 60
    && job.lastResult?.includes('a usage limit is used up')));
  assert.ok(!(await readFile(path.join(root, 'started'), 'utf8')).includes('first launch must wait'));
  // The persisted first launch becomes eligible on the next startup.
  await call({command:'cancel', id:fresh.id});
  instance.daemon.kill();
  await instance.stopped;
  await rm(path.join(root, 'reset'));
  instance = launchDaemon();
  await until(() => call({command:'ping'}).then(() => true, () => false));
  await until(async () => (await call({command:'list'})).some(job =>
    job.id === resetJob.id && job.status === 'completed' && job.lastRunId === heldRunId));
  const completedOutput = await readFile(path.join(root, 'started'), 'utf8');
  assert.equal(completedOutput.split('must wait for reset').length - 1, 1);
  const journal = path.join(data, 'admission-launches.json');
  await rm(journal);
  await mkdir(journal);
  await start('storage-wait', 'storage');
  await until(async () => (await call({ command: 'active_runs' })).some(run =>
    run.runId === 'storage-wait' && run.queueReason?.includes('Cannot save launch spacing')));
  await start('independent', 'fixture');
  const launches = async () => (await readFile(path.join(root, 'started'), 'utf8')).trim().split('\n');
  await until(async () => (await launches()).includes('independent'));
  assert.ok(!(await launches()).includes('storage-wait'));
  await rm(journal, { recursive: true });
  await until(async () => (await launches()).includes('storage-wait'));
  assert.equal((await launches()).filter(id => id === 'storage-wait').length, 1);
  assert.ok(JSON.parse(await readFile(journal, 'utf8'))['Storage fixture']);
  await start('survivor');
  await until(async () => (await launches()).includes('survivor'));
  await start('after-survivor');
  await until(async () => (await call({command:'active_runs'})).some(run =>
    run.runId === 'after-survivor' && run.queueReason?.includes('Waiting for capacity')));
  instance.daemon.kill('SIGKILL');
  await instance.stopped;
  instance = launchDaemon();
  await until(() => call({command:'ping'}).then(() => true, () => false));
  await until(async () => (await call({command:'active_runs'})).some(run =>
    run.runId === 'after-survivor' && run.queueReason?.includes('Waiting for capacity in Fixture model')));
  assert.ok(!(await launches()).includes('after-survivor'));
  await writeFile(path.join(root, 'release-survivor'), '');
  await until(async () => (await launches()).includes('after-survivor'));
  await start('model-limit');
  await until(async () => (await launches()).includes('model-limit')
    && !(await call({command:'active_runs'})).some(run => run.runId === 'model-limit'));
  assert.equal((await call({command:'get_rate_gates'})).codex.light, 'go');
  for (const model of ['fixture', 'other']) {
    await call({command:'create', input:{
      title:'Model cooldown ' + model, prompt:'scope fixture ' + model, projectPath:root,
      harness:'codex', model, autoResume:false, startAt:Math.floor(Date.now()/1000),
    }});
  }
  await until(async () => (await call({command:'list'})).some(job =>
    job.title === 'Model cooldown fixture' && JSON.stringify(job).includes('quota on this model')));
  await until(async () => (await launches()).some(line => line.includes('scope fixture other')));
  assert.ok(!(await launches()).some(line => line.includes('scope fixture fixture')));
  await start('timed-limit');
  const codexGate = async () => (await call({command:'get_rate_gates'})).codex;
  await until(async () => (await codexGate()).light === 'wait');
  const deadline = (await codexGate()).until;
  await start('successful-chat');
  await until(async () => (await launches()).includes('successful-chat')
    && !(await call({command:'active_runs'})).some(run => run.runId === 'successful-chat'));
  assert.equal((await codexGate()).until, deadline);
  console.log('Restart preserved model spacing and the surviving agent’s concurrency slot.');
  console.log('Admission smoke passed: waiting reason, queued cancellation and released capacity.');
} finally {
  instance.daemon.kill();
  await instance.stopped;
  await rm(root, {recursive:true, force:true});
}
