const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const manifest = JSON.parse(read('plugin.json'));
assert.deepEqual(manifest.permissions, []);
const html = read(manifest.pages[0].entry);
assert.ok(html.includes('src="page.js"'));
const controls = {};
for (const id of ['original', 'current', 'result']) {
  assert.ok(html.includes('id="' + id + '"'));
  controls[id] = { value: '', validity: { valid: true }, addEventListener(type, fn) { this[type] = fn; } };
}
vm.runInNewContext(read('page.js'), { document: { getElementById: id => controls[id] } });
function enter(id, value) {
  Object.assign(controls[id], { value, valueAsNumber: Number(value), validity: { valid: Number(value) >= 0 } });
  controls[id].input();
}
const expect = value => assert.equal(controls.result.textContent, value);
expect('Enter both amounts.');
enter('original', '80');
enter('current', '100');
expect('Increase of 20 (25%).');
enter('current', '60');
expect('Decrease of 20 (25%).');
enter('current', '80');
expect('No change.');
enter('original', '0');
expect('Increase of 80. Percentage change is undefined from zero.');
enter('original', '-1');
expect('Use nonnegative numbers for both amounts.');
enter('original', '100');
enter('current', '0');
expect('Decrease of 100 (100%).');
enter('current', '');
expect('Enter both amounts.');
console.log('Percent Change workflow passed.');
