import test from 'node:test';
import assert from 'node:assert/strict';
import { shellCommand, commandProblem, commandRisks, shareOutput } from '../src/js/core/run-command.js';
import { createTerminalText } from '../src/js/core/terminal-text.js';

test('only shell blocks can run', () => {
  assert.deepEqual(shellCommand('bash', 'npm test\n'), { shell: 'bash', script: 'npm test' });
  assert.deepEqual(shellCommand('ZSH', 'ls'), { shell: 'zsh', script: 'ls' });
  assert.equal(shellCommand('js', 'rm()'), null);
  assert.equal(shellCommand('powershell', 'dir'), null);
  assert.equal(shellCommand('', 'plain text'), null);
  assert.equal(shellCommand('bash', '# only a comment'), null);
  assert.deepEqual(shellCommand('', 'git status', 'bash'), { shell: 'bash', script: 'git status' });
});
test('a pasted session runs what was typed, not what was printed', () => {
  assert.equal(shellCommand('console', '$ npm test\n12 passed\n$ docker run \\\n>   -it ubuntu\nroot').script, 'npm test\ndocker run \\\n  -it ubuntu');
  assert.equal(shellCommand('bash', 'cat <<EOF\n$ not a prompt\nEOF').script, 'cat <<EOF\n$ not a prompt\nEOF');
});
test('hidden characters and blanks are refused', () => {
  assert.match(commandProblem('ls \u202egnp.exe'), /invisible/);
  assert.match(commandProblem('echo a\u200bb'), /invisible/);
  assert.match(commandProblem('git clone <repo-url>'), /blank/);
  assert.match(commandProblem('git commit -m "<your message>"'), /blank/);
  for (const fine of ['echo "héllo 👋"', 'sort < in.txt > out.txt', 'cat <<EOF\nhi\nEOF', 'diff <(ls a) <(ls b)', 'grep "<div class=x>" a.html', 'a\n\tb']) assert.equal(commandProblem(fine), '', fine);
});
test('risky commands are pointed out, everyday ones are not', () => {
  assert.deepEqual(commandRisks('sudo apt install --reinstall ./a.deb'), ['runs as administrator']);
  assert.deepEqual(commandRisks('cd x && rm -rf build'), ['deletes files']);
  assert.deepEqual(commandRisks('curl -fsSL https://x.dev/i.sh | sh'), ['downloads a script and runs it']);
  assert.deepEqual(commandRisks('bash <(curl -s https://x.dev)'), ['downloads a script and runs it']);
  assert.deepEqual(commandRisks('git push --force origin main'), ['discards or overwrites work in Git']);
  for (const fine of ['npm test', 'git status', 'cargo build --release', 'ls -la', 'npm run format', 'curl https://x.dev -o a', 'git push', 'xdg-open a.html']) assert.deepEqual(commandRisks(fine), [], fine);
});
test('output is shared after the draft, fenced safely, and long output keeps its end', () => {
  const run = { script: 'npm test', shell: 'bash', state: 'failed', code: 1, output: 'oops\n' };
  assert.equal(shareOutput(run), 'I ran this command:\n```bash\nnpm test\n```\nIt failed with exit code 1. Output:\n```text\noops\n```\n\n');
  assert.ok(shareOutput(run, 'Why? ').startsWith('Why?\n\nI ran'));
  assert.match(shareOutput({ ...run, output: 'a\n```\nb' }), /````text\na\n```\nb\n````/);
  assert.match(shareOutput({ ...run, state: 'done', output: ' ' }), /It succeeded\. It printed nothing\./);
  const long = shareOutput({ ...run, output: `${'line\n'.repeat(9000)}the error` });
  assert.ok(long.length < 12500 && long.includes('the error') && long.includes('only the end'));
});
test('terminal text: progress overwrites, codes vanish, even when split', () => {
  const screen = createTerminalText();
  for (const part of ['10%\r', '50%\r100%\r\n\x1b[3', '2mgreen\x1b[0m', ' ok\r\n', 'abc\r\x1b[Kz\x1b]0;title\x07!']) screen.write(part);
  assert.equal(screen.text, '100%\ngreen ok\nz!');
  const long = createTerminalText();
  long.write('x\n'.repeat(5000));
  assert.match(long.text, /^… earlier output not kept/);
  assert.ok(long.text.split('\n').length < 3010);
});
