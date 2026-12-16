const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const manifest = require('./plugin.json');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const html = read(manifest.pages[0].entry);
const elements = new Map();
for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
  elements.set(id, {
    value: '',
    addEventListener(type, handler) { this[type] = handler; },
    focus() { this.focused = true; },
    select() { this.selected = true; }
  });
}
const get = id => elements.get(id);
get('mode').value = 'add';
vm.runInNewContext(read('page.js'), { document: { getElementById: get } });
assert.equal(get('result').value, '');
const original = 'First\n\n> Nested\n    code\n';
get('source').value = original;
get('source').input();
assert.equal(get('result').value, '> First\n>\n> > Nested\n>     code\n');
get('source').value = get('result').value;
get('mode').value = 'remove';
get('mode').change();
assert.equal(get('result').value, original);
get('source').value = 'plain\n  > quoted\n>>nested\n    > code';
get('source').input();
assert.equal(get('result').value, 'plain\n  quoted\n>nested\n    > code');
get('select').click();
assert.ok(get('result').focused && get('result').selected);
console.log('Markdown Quote workflow passed.');
