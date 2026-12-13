'use strict';

const el = id => document.getElementById(id);
let statusRevision = 0;
function status(message) {
  statusRevision++;
  el('status').textContent = message;
}
const key = 'templates';
const placeholder = /\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/g;
let templates = [];

function showTemplate(template) {
  const fields = new Map();
  function preview() {
    el('output').value = template.body.replace(placeholder, (token, name) => fields.get(name).value || token);
  }

  el('fields').replaceChildren();
  for (const match of template.body.matchAll(placeholder)) {
    const name = match[1];
    if (fields.has(name)) continue;
    const label = document.createElement('label');
    const input = document.createElement('textarea');
    input.rows = 2;
    label.textContent = name;
    label.append(input);
    fields.set(name, input);
    input.addEventListener('input', () => {
      preview();
      status('');
    });
    el('fields').append(label);
  }
  el('chosen').textContent = template.title;
  el('prepare').hidden = false;
  preview();
  (fields.values().next().value || el('output')).focus();
}

function renderList() {
  const query = el('search').value.trim().toLowerCase();
  const results = el('results');
  results.replaceChildren();
  const seenTitles = new Set();
  const duplicateTitles = new Set();
  for (const { title } of templates) {
    if (seenTitles.has(title)) duplicateTitles.add(title);
    seenTitles.add(title);
  }
  for (const template of templates) {
    if (![template.title, template.body].some(text => text.toLowerCase().includes(query))) continue;
    const button = document.createElement('button');
    button.className = 'secondary';
    button.textContent = template.title;
    if (duplicateTitles.has(template.title)) {
      const snippet = document.createElement('small');
      snippet.textContent = template.body;
      button.append(snippet);
    }
    button.onclick = () => { status(''); showTemplate(template); };
    results.append(button);
  }
  if (!results.childElementCount) results.textContent = templates.length ? 'No matching prompts.' : 'No saved prompts yet.';
}

el('search').oninput = renderList;
el('create').onsubmit = async event => {
  event.preventDefault();
  if (el('save').disabled) return;
  const template = { title: el('title').value.trim(), body: el('body').value };
  if (!template.title || !template.body.trim()) {
    status('Enter a title and template.');
    return;
  }
  el('save').disabled = true;
  el('title').readOnly = el('body').readOnly = true;
  try {
    const next = [template, ...await readTemplates()];
    await noai.storage.set(key, next);
    templates = next;
    el('create').reset();
    el('search').value = '';
    renderList();
    showTemplate(template);
    status('Prompt saved.');
  } catch (error) {
    status('Could not save the prompt. ' + error.message);
  } finally {
    el('save').disabled = false;
    el('title').readOnly = el('body').readOnly = false;
  }
};

el('copy').onclick = async () => {
  const output = el('output');
  const revision = ++statusRevision;
  try {
    await navigator.clipboard.writeText(output.value);
    if (revision === statusRevision) status('Copied.');
  } catch {
    if (revision !== statusRevision) return;
    output.focus();
    output.select();
    status('Text selected. Use your device’s Copy command.');
  }
};

async function readTemplates() {
  const saved = await noai.storage.get(key);
  if (saved === null) return [];
  if (!(Array.isArray(saved) && saved.every(item =>
    item && typeof item.title === 'string' && typeof item.body === 'string'))) {
    throw new Error('Unexpected storage format.');
  }
  return saved;
}

async function load() {
  el('retry').disabled = true;
  try {
    templates = await readTemplates();
    renderList();
    el('search').disabled = false;
    el('save').disabled = false;
    if (!el('retry').hidden) {
      el('search').focus();
      status('Prompts loaded.');
    }
    el('retry').hidden = true;
  } catch (error) {
    el('retry').hidden = false;
    el('retry').disabled = false;
    status('Could not load saved prompts. ' + error.message);
  }
}
el('retry').onclick = load;
load();
