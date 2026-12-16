import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, languageOf, guessLanguage } from '../src/js/core/highlight.js';

const typed = (code, lang) => tokenize(code, lang).filter(token => token.type !== 'plain').map(token => `${token.type}:${token.text}`);

test('shell: commands, flags, variables, strings, comments and keywords', () => {
  const tokens = typed('git log -3 --oneline | grep "$HOME" && echo hi # done', 'bash');
  for (const expected of ['function:git', 'attr:-3', 'attr:--oneline', 'operator:|', 'function:grep', 'string:"$HOME"', 'operator:&&', 'function:echo', 'comment:# done']) assert.ok(tokens.includes(expected), expected);
  assert.ok(typed('for f in *.json; do jq . "$f"; done', 'sh').includes('keyword:done'));
  assert.ok(typed('export NOAI_DIR=/tmp', 'zsh').includes('keyword:export'));
  assert.ok(typed('$ npm test', 'console').includes('meta:$ '), 'a pasted prompt is set apart');
  // No text is lost or changed.
  const code = 'a=1; echo "${a}" > out.txt 2>&1\nls -la';
  assert.equal(tokenize(code, 'bash').map(token => token.text).join(''), code);
});

test('other languages and guesses', () => {
  assert.ok(typed('const x = await load("a") // hi', 'ts').includes('keyword:const'));
  assert.ok(typed('const x = await load("a") // hi', 'ts').includes('function:load'));
  assert.ok(typed('{"a": 1, "b": true}', 'json').includes('attr:"a"'));
  assert.ok(typed('def run():\n    return None', 'py').includes('keyword:def'));
  assert.deepEqual(typed('- old\n+ new\n', 'diff'), ['removed:- old\n', 'added:+ new\n']);
  assert.equal(languageOf('Shell'), 'bash');
  assert.equal(guessLanguage('cargo test --release'), 'bash');
  assert.equal(guessLanguage('{"ok": true}'), 'json');
  assert.equal(guessLanguage('Just some words here'), '');
  const source = 'fn main() { println!("hi {}", 1); }';
  assert.equal(tokenize(source, 'rust').map(token => token.text).join(''), source);
});
