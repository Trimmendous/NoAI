const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const manifest = JSON.parse(read("plugin.json"));
assert.deepEqual(manifest.permissions, []);
const html = read(manifest.pages[0].entry);
assert.match(html, /src="page.js"/);
const controls = new Map();
for (const match of html.matchAll(/<(input|output) id="([^"]+)"([^>]*)>/g)) {
  const [, tag, id, attrs] = match;
  if (tag === "input") assert.ok(html.includes('label for="' + id + '"'));
  const control = new EventTarget();
  control.value = attrs.match(/value="([^"]*)"/)?.[1] ?? "";
  controls.set("#" + id, control);
}
vm.runInNewContext(read("page.js"), { document: { querySelector: id => controls.get(id) } });
function edit(id, value, expected) {
  const control = controls.get(id);
  control.value = value;
  control.dispatchEvent(new Event("input"));
  assert.equal(controls.get("#shares").textContent, expected);
}
edit("#total", "10", "2 people pay $5.00 each.");
edit("#people", "3", "2 people pay $3.33 each and 1 person pays $3.34.");
edit("#total", ".01", "2 people pay $0.00 each and 1 person pays $0.01.");
edit("#people", "0", "Enter a whole number of people, at least 1.");
edit("#people", "1", "1 person pays $0.01.");
edit("#total", "1.001", "Enter a dollar amount with up to two decimal places.");
edit("#total", "0.00", "1 person pays $0.00.");
console.log("Bill Split workflow check passed.");
