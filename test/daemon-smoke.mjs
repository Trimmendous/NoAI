// Cross-platform IPC round trip. No user data, credentials or real agent runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultSocketPath, sendRequest } from '../bin/noai';

const root = await mkdtemp(join(tmpdir(), 'noai-ipc-'));
const env = { ...process.env, NOAI_DATA_DIR: root, HOME: root, USERPROFILE: root };
const binary = resolve('src-tauri/target/debug', process.platform === 'win32' ? 'noai.exe' : 'noai');
const daemon = spawn(binary, ['--daemon'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
const stopped = once(daemon, 'exit');
const request = command => sendRequest(defaultSocketPath(env), command);
try {
  let ping;
  for (let i = 0; i < 100 && daemon.exitCode === null; i++) {
    try { ping = await request({ command: 'ping' }); break; }
    catch { await delay(100); }
  }
  assert.equal(ping?.data?.pid, daemon.pid, 'private daemon did not start');
  assert.deepEqual(await request({ command: 'list' }), { ok: true, data: [] });
  const created = await request({ command: 'create', input: {
    title: 'IPC smoke', prompt: 'Check connectivity', harness: 'codex',
    projectPath: root, startAt: Math.floor(Date.now() / 1000) + 3600, autoResume: false,
  } });
  assert.ok(created.ok, created.error);
  assert.equal((await request({ command: 'list' })).data[0].id, created.data.id);
  assert.ok((await request({ command: 'shutdown' })).ok);
  const timer = setTimeout(() => daemon.kill(), 5000);
  try { assert.equal((await stopped)[0], 0); } finally { clearTimeout(timer); }
  console.log('Daemon IPC smoke passed.');
} finally {
  if (daemon.exitCode === null) daemon.kill();
  await stopped;
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
