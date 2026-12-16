const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const manifest = JSON.parse(read('plugin.json'));
assert.equal(manifest.id, path.basename(__dirname));
assert.deepEqual(manifest.permissions, []);
const html = read(manifest.pages[0].entry);
const fields = new Map();
for (const [, id] of html.matchAll(/ id="([^"]+)"/g)) {
  fields.set(id, {
    value: '', addEventListener(event, fn) { this[event] = fn; },
    focus() { this.focused = true; }, select() { this.selected = true; }
  });
}
const get = id => fields.get(id);
get('mode').value = 'added';
assert.ok(html.includes('src="compare.js"'));
vm.runInNewContext(read('compare.js'), { document: { getElementById: get } });
assert.equal(get('count').textContent, '0 items');
assert.ok(get('selectResult').disabled);
get('original').value = ' Tea\r\nCoffee\rMilk';
get('original').input();
get('updated').value = 'Milk\ntea\n\n Juice \nJuice\nTea';
get('updated').input();
assert.equal(get('result').value, 'tea\nJuice');
assert.equal(get('count').textContent, '2 items');
assert.equal(get('selectResult').disabled, false);
get('selectResult').click();
assert.ok(get('result').focused && get('result').selected);
for (const [mode, expected] of [['removed', 'Coffee'], ['shared', 'Milk\nTea']]) {
  get('mode').value = mode;
  get('mode').change();
  assert.equal(get('result').value, expected);
}
get('updated').value = '';
get('updated').input();
assert.equal(get('result').value, '');
assert.ok(get('selectResult').disabled);
console.log('List Compare workflow passed.');
