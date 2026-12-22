import test from 'node:test';
import assert from 'node:assert/strict';
import { manageWindowsService } from '../scripts/service/windows.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The test never registers an actual startup entry.
test('Windows registration quotes the binary and refuses to stop active work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'noai service '));
  try {
    const binary = join(root, 'noai.exe');
    writeFileSync(binary, '');
    let entry = '', active = true;
    const reg = (exe, [op, key, , name, ...args]) => {
      assert.ok(exe.endsWith('reg.exe'));
      assert.ok(key.startsWith('HKCU\\'));
      assert.equal(name, 'dev.noai.daemon');
      if (op === 'add') entry = args[args.indexOf('/d') + 1];
      if (op === 'delete') entry = '';
      return { status: 0, stdout: 'REG_SZ    ' + entry };
    };
    const ipc = async ({command}) => command === 'ping'
      ? {data:{daemon:true}} : {ok:!active,error:'active work'};
    const manage = command => manageWindowsService(command, binary, { SystemRoot: 'C:/Windows' }, ipc, reg);
    await manage('install');
    assert.equal(entry, '"' + binary + '" --daemon');
    assert.match(await manage('status'), /enabled/);
    await assert.rejects(manage('uninstall'), /active work/);
    assert.ok(entry);
    active = false;
    await manage('uninstall');
    assert.equal(entry, '');
  } finally { rmSync(root, {recursive:true,force:true}); }
});
