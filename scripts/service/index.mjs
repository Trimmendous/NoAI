// `noai service` entry point: picks the OS service manager for this platform.
//   Linux  → systemd user service (systemd.mjs)
//   macOS  → launchd LaunchAgent  (launchd.mjs)
//   Windows → per-user startup
import { manageWindowsService } from './windows.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { manageSystemdService } from './systemd.mjs';
import { manageLaunchdService } from './launchd.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export function defaultBinary() {
  for (const mode of ['debug', 'release']) {
    const candidate = path.join(repoRoot, 'src-tauri', 'target', mode, process.platform === 'win32' ? 'noai.exe' : 'noai');
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('No Noai binary found. Build it with cargo, or pass service install --binary /absolute/path/to/noai');
}

const MANAGERS = { linux: manageSystemdService, darwin: manageLaunchdService };

export function manageService(command, binaryOption, env = process.env, home = os.homedir(), platform = process.platform, request) {
  const manage = platform === 'win32' ? manageWindowsService : MANAGERS[platform];
  if (!manage) throw new Error(`Noai background services are supported on Windows, Linux (systemd) and macOS (launchd); ${platform} is not supported yet`);
  const binary = command === 'install' ? path.resolve(binaryOption || defaultBinary()) : binaryOption;
  if (platform === 'win32') return manage(command, binary, env, request);
  return manage(command, binary, env, home);
}
