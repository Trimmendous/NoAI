const source = document.getElementById('source');
const mode = document.getElementById('mode');
const result = document.getElementById('result');

function update() {
  const lines = source.value.split('\n');
  // Preserve the final newline without treating it as another paragraph.
  const trailingNewline = lines.at(-1) === '' && lines.length > 1;
  if (trailingNewline) lines.pop();
  const quoted = lines.map(line => {
    if (mode.value === 'remove') return line.replace(/^( {0,3})>[ \t]?/, '$1');
    return line ? '> ' + line : '>';
  });
  result.value = source.value ? quoted.join('\n') + (trailingNewline ? '\n' : '') : '';
}

source.addEventListener('input', update);
mode.addEventListener('change', update);
document.getElementById('select').addEventListener('click', () => {
  result.focus();
  result.select();
});
update();
