const original = document.getElementById('original');
const updated = document.getElementById('updated');
const mode = document.getElementById('mode');
const result = document.getElementById('result');
const count = document.getElementById('count');
const selectResult = document.getElementById('selectResult');

function items(field) {
  return new Set(field.value.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean));
}

function refresh() {
  const before = items(original);
  const after = items(updated);
  const removed = mode.value === 'removed';
  const source = removed ? before : after;
  const other = removed ? after : before;
  const matches = [...source].filter(item => other.has(item) === (mode.value === 'shared'));
  result.value = matches.join('\n');
  count.textContent = matches.length + (matches.length === 1 ? ' item' : ' items');
  selectResult.disabled = matches.length === 0;
}

original.addEventListener('input', refresh);
updated.addEventListener('input', refresh);
mode.addEventListener('change', refresh);
selectResult.addEventListener('click', () => {
  result.focus();
  result.select();
});
refresh();
