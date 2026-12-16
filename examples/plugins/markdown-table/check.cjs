const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const elements = {};
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const page = read(JSON.parse(read('plugin.json')).pages[0].entry);
for (const [, id] of page.matchAll(/\bid="([^"]+)"/g)) {
  elements[id] = {
    value: '',
    addEventListener(event, fn) { this[event] = fn; },
    focus() { this.focused = true; },
    select() { this.selected = true; }
  };
}
vm.runInNewContext(read('page.js'), { document: { getElementById: id => elements[id] } });
const { source, result, select, status } = elements;
function paste(text) {
  source.value = text;
  source.input();
}
assert.equal(select.disabled, true);
paste('Name\tNote\r\nPen\tA|B\r\nPad\t\r\n');
assert.equal(result.value, '| Name | Note |\n| --- | --- |\n| Pen | A&#124;B |\n| Pad |  |');
assert.equal(select.disabled, false);
select.click();
assert.ok(result.focused && result.selected);
paste('Name\tNote\nPen');
assert.match(status.textContent, /Row 2 has 1 cells/);
assert.equal(result.value, '');
assert.equal(select.disabled, true);
paste('Name\tNote\nPen\tfixed');
assert.match(result.value, /Pen \| fixed/);
paste('');
assert.equal(result.value, '');
console.log('Markdown Table workflow passed');
