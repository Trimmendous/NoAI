const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const manifest = require('./plugin.json');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const html = read(manifest.pages[0].entry);
assert.deepEqual(manifest.permissions, []);
assert.match(html, /<label for="draft">/);
assert.match(html, /<label for="limit">/);
assert.match(html, /<script defer src="page.js">/);

const controls = {};
for (const id of ['limit', 'draft', 'status']) {
  const tag = html.match(new RegExp('<[^>]+ id="' + id + '"[^>]*>'))[0];
  controls[id] = new EventTarget();
  controls[id].value = tag.match(/value="([^"]*)"/)?.[1] || '';
}
Object.defineProperty(controls.limit, 'valueAsNumber', {
  get() { return this.value === '' ? NaN : Number(this.value); }
});
vm.runInNewContext(read('page.js'), { document: { getElementById: id => controls[id] } });
function input(id, value) {
  controls[id].value = value;
  controls[id].dispatchEvent(new Event('input'));
}
function expect(message) {
  assert.equal(controls.status.textContent, message);
}
expect('0 words. 250 words left.');
input('limit', '3');
input('draft', 'One-two\tthree\n  four');
expect('3 words. Exactly at the limit.');
input('limit', '2');
expect('3 words. Cut 1 word.');
for (const invalid of ['', '0', '-2', '2.5']) {
  input('limit', invalid);
  expect('3 words. Enter a positive whole-number limit.');
}
input('limit', '4');
expect('3 words. 1 word left.');
input('draft', '  \n');
expect('0 words. 4 words left.');
console.log('Word Budget workflow passed');
