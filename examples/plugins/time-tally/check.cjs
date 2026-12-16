const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const manifest = JSON.parse(read("plugin.json"));
assert.deepEqual(manifest.permissions, []);
const html = read(manifest.pages[0].entry);
assert.match(html, /for="entries"/);
assert.match(html, /src="page.js"/);
let update;
const elements = {
  entries: { value: "", addEventListener(event, listener) {
    assert.equal(event, "input");
    update = listener;
  } },
  total: {}
};
for (const id of Object.keys(elements)) assert.ok(html.includes(`id="${id}"`));
vm.runInNewContext(read("page.js"), { document: { getElementById: id => elements[id] } });
assert.match(elements.total.textContent, /Enter a duration/);
function enter(value) {
  elements.entries.value = value;
  update();
  return elements.total.textContent;
}
assert.equal(enter("1:30\r\n\n 45 \n0:02"), "Total · 2 h 17 min (2.28 decimal hours)");
assert.match(enter("15\n1:60"), /^Check line 2/);
assert.equal(enter("59\n0:01"), "Total · 1 h 0 min (1.00 decimal hours)");
assert.equal(enter("0"), "Total · 0 h 0 min (0.00 decimal hours)");
assert.match(enter(""), /Enter a duration/);
console.log("Time Tally workflow passed");
