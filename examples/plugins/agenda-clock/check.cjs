const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const manifest = JSON.parse(read('plugin.json'));
assert.deepEqual(manifest.permissions, []);
const html = read(manifest.pages[0].entry);
const controls = {};
for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
  controls[id] = {
    value: '',
    addEventListener(event, action) { this[event] = action; },
    focus() { this.focused = true; },
    select() { this.selected = true; }
  };
}
const {start, items, agenda, select, status} = controls;
start.value = '23:50';
vm.runInNewContext(read('page.js'), {document: {getElementById: id => controls[id]}});
assert.equal(select.disabled, true);
items.value = '15 Opening\n\n5 Questions';
items.input();
assert.equal(agenda.value, '23:50–00:05 (day 2)  Opening\n00:05 (day 2)–00:10 (day 2)  Questions');
assert.equal(select.disabled, false);
select.click();
assert.ok(agenda.focused && agenda.selected);
items.value += '\n0 Break';
items.input();
assert.match(status.textContent, /line 4/);
assert.equal(agenda.value, '');
assert.equal(select.disabled, true);
items.value = '20 Review';
items.input();
start.value = '10:45';
start.input();
assert.equal(agenda.value, '10:45–11:05  Review');
start.value = '';
start.input();
assert.equal(agenda.value, '');
assert.equal(select.disabled, true);
console.log('Agenda Clock workflow passed.');
