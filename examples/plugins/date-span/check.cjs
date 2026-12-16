const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const manifest = JSON.parse(read('plugin.json'));
assert.equal(manifest.id, path.basename(__dirname));
assert.deepEqual(manifest.permissions, []);
const html = read(manifest.pages[0].entry);
const controls = {};
for (const id of ['start', 'end', 'inclusive']) {
  assert.ok(html.includes('id="' + id + '"'));
  controls['#' + id] = {
    valueAsNumber: NaN, checked: false,
    addEventListener(event, listener) { this[event] = listener; }
  };
}
controls.output = {};
const document = { querySelector: selector => controls[selector] };
assert.ok(html.includes('src="page.js"'));
vm.runInNewContext(read('page.js'), { document });
function expect(message) { assert.equal(controls.output.textContent, message); }
function date(id, value) {
  controls[id].valueAsNumber = Date.parse(value);
  controls[id].input();
}
expect('Choose a start date and an end date.');
date('#start', '2024-02-28');
date('#end', '2024-03-01');
expect('2 days');
controls['#inclusive'].checked = true;
controls['#inclusive'].input();
expect('3 days');
date('#end', '2024-02-28');
expect('1 day');
controls['#inclusive'].checked = false;
controls['#inclusive'].input();
expect('0 days');
date('#end', '2024-02-27');
expect('Choose an end date on or after the start date.');
date('#end', '');
expect('Choose a start date and an end date.');
console.log('Date Span workflow passed.');
