// Run from the plugin directory with node fixture.cjs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor() { this.children = []; this.value = ''; }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; this.textContent = ''; }
  get childElementCount() { return this.children.length; }
  addEventListener(name, handler) { this['on' + name] = handler; }
  focus() { this.focused = true; }
  select() { this.selected = true; }
  reset() {}
}

const html = fs.readFileSync('page.html', 'utf8');
const source = fs.readFileSync('library.js', 'utf8');
const store = new Map();
async function open(navigator = {}, get = k => structuredClone(store.get(k) ?? null)) {
  const nodes = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  const document = { getElementById: id => nodes[id], createElement: () => new Element() };
  nodes.retry.hidden = true;
  for (const id of ['save', 'search']) {
    nodes[id].disabled = new RegExp('<[^>]+id="' + id + '"[^>]*\\bdisabled\\b').test(html);
  }
  const storage = { get, set: (k,v) => store.set(k, structuredClone(v)) };
  await vm.runInNewContext(source, { document, noai: { storage }, navigator });
  return nodes;
}
(async () => {
  let failRead = true;
  const recovering = await open({}, () => {
    if (failRead) throw new Error('Storage unavailable');
    return [{ title: 'Saved earlier', body: 'Existing text' }];
  });
  assert.ok(recovering.save.disabled && recovering.search.disabled);
  assert.equal(recovering.retry.hidden, false);
  assert.match(recovering.status.textContent, /Storage unavailable/);
  failRead = false;
  await recovering.retry.onclick();
  assert.ok(recovering.retry.hidden && recovering.search.focused);
  assert.equal(recovering.save.disabled, false);
  assert.equal(recovering.search.disabled, false);
  assert.equal(recovering.results.children[0].textContent, 'Saved earlier');
  const earlierPage = await open();
  let ui = await open();
  ui.title.value = 'Review';
  ui.body.value = 'Review {{topic}}. Explain {{topic}} to {{audience}}.';
  await ui.create.onsubmit({ preventDefault() {} });
  assert.equal(ui.status.textContent, 'Prompt saved.');
  ui = await open();
  ui.search.value = 'EXPLAIN';
  ui.search.oninput();
  assert.equal(ui.results.children[0].textContent, 'Review');
  ui.results.children[0].onclick();
  const inputs = ui.fields.children.map(label => label.children[0]);
  assert.equal(inputs.length, 2);
  inputs[0].value = '$&';
  inputs[1].value = 'new readers';
  inputs[1].oninput();
  assert.equal(ui.output.value, 'Review $&. Explain $& to new readers.');
  await ui.copy.onclick();
  assert.ok(ui.output.selected && ui.output.focused);
  inputs[0].value = 'revised topic';
  inputs[0].oninput();
  assert.equal(ui.status.textContent, '');
  assert.match(ui.output.value, /Review revised topic/);
  ui.search.value = 'absent';
  ui.search.oninput();
  assert.equal(ui.results.textContent, 'No matching prompts.');
  assert.match(store.get('templates')[0].body, /{{topic}}/);
  let copied;
  ui = await open({ clipboard: { writeText: async text => { copied = text; } } });
  ui.results.children[0].onclick();
  await ui.copy.onclick();
  assert.equal(copied, store.get('templates')[0].body);
  assert.equal(ui.status.textContent, 'Copied.');
  const topic = ui.fields.children[0].children[0];
  topic.value = 'rain';
  topic.oninput();
  assert.equal(ui.status.textContent, '');
  await ui.copy.onclick();
  assert.equal(copied, 'Review rain. Explain rain to {{audience}}.');
  for (const denied of [false, true]) {
    let finishCopy;
    ui = await open({ clipboard: { writeText: () => new Promise((resolve, reject) => {
      finishCopy = denied ? reject : resolve;
    }) } });
    ui.results.children[0].onclick();
    const pendingCopy = ui.copy.onclick();
    const field = ui.fields.children[0].children[0];
    field.value = 'changed during copy';
    field.oninput();
    finishCopy();
    await pendingCopy;
    assert.equal(ui.status.textContent, '');
    assert.ok(!ui.output.selected);
    assert.ok(!ui.output.focused);
  }
  ui = earlierPage;
  ui.title.value = 'Review';
  ui.body.value = 'Review a draft.';
  await ui.create.onsubmit({ preventDefault() {} });
  ui = await open();
  const matches = ui.results.children;
  assert.equal(matches.length, 2);
  assert.equal(matches[0].children[0].textContent, 'Review a draft.');
  assert.equal(matches[1].children[0].textContent, 'Review {{topic}}. Explain {{topic}} to {{audience}}.');
  ui.search.value = 'DRAFT';
  ui.search.oninput();
  assert.equal(ui.results.children.length, 1);
  ui.results.children[0].onclick();
  assert.equal(ui.output.value, 'Review a draft.');
  console.log('Passed save, reopen, search, fill, preview, clipboard copy and manual selection.');
})().catch(error => { console.error(error); process.exitCode = 1; });
