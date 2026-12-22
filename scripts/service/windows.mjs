// User-scoped startup registration. Never run a shell or request elevation.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { win32 as path } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const key = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;
const value = 'dev.noai.daemon';

export async function manageWindowsService(command, binary, env, request, run = spawnSync) {
  const reg = (operation, ...args) => {
    const result = run(path.join(env.SystemRoot, 'System32', 'reg.exe'),
      [operation, key, '/v', value, ...args], { encoding: 'utf8', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status && operation !== 'query') throw new Error(result.stderr || 'Cannot change Windows startup settings.');
    return result.status === 0 ? result.stdout : '';
  };
  if (command === 'install') {
    if (!path.isAbsolute(binary) || !/\.exe$/i.test(binary) || /["\r\n]/.test(binary) || !fs.statSync(binary).isFile()) {
      throw new Error('Choose an absolute path to noai.exe.');
    }
    const entry = `"${binary}" --daemon`;
    if (entry.length > 260) throw new Error('Choose a shorter path for Windows startup.');
    reg('add', '/t', 'REG_SZ', '/d', entry, '/f');
    return 'Noai will start at Windows sign-in. Use noai service start to start it now.';
  }
  const registered = reg('query');
  const installed = /REG_SZ\s+"([^"]+\.exe)" --daemon\s*$/i.exec(registered)?.[1];
  const running = async () => {
    try { return (await request({ command: 'ping' })).data?.daemon === true; }
    catch (error) {
      if (error.code === 'ENOENT' || error.message.startsWith('Cannot connect to Noai')) return false;
      throw error;
    }
  };
  const active = await running();
  if (command === 'status') return `Noai is ${active ? 'running' : 'stopped'}. Start at sign-in is ${installed ? 'enabled' : 'disabled'}.`;
  if (command === 'start') {
    if (!installed) throw new Error('Run noai service install first.');
    if (active) return 'Noai is already running.';
    const child = spawn(installed, ['--daemon'], { env, detached: true, windowsHide: true, stdio: 'ignore' });
    await once(child, 'spawn');
    child.unref();
    for (let attempt = 0; attempt < 50; attempt++) {
      await delay(100);
      if (await running()) return 'Noai started.';
    }
    throw new Error('Noai did not answer after launch.');
  }
  if (!['stop', 'uninstall'].includes(command)) throw new Error('Unknown service command.');
  if (active) {
    const result = await request({ command: 'shutdown' });
    if (!result.ok) throw new Error(result.error || 'Cannot stop Noai.');
  }
  if (command === 'uninstall' && registered) reg('delete', '/f');
  return command === 'uninstall' ? 'Noai startup removed.' : 'Noai stopped.';
}
