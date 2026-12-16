const source = document.getElementById('source');
const result = document.getElementById('result');
const select = document.getElementById('select');
const statusLine = document.getElementById('status');

function update() {
  result.value = '';
  select.disabled = true;
  if (!source.value.trim()) {
    statusLine.textContent = '';
    return;
  }
  const rows = source.value.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n').map(line => line.split('\t'));
  const width = rows[0].length;
  const mismatch = rows.findIndex(row => row.length !== width);
  if (mismatch !== -1) {
    statusLine.textContent = `Row ${mismatch + 1} has ${rows[mismatch].length} cells. The header has ${width}.`;
    return;
  }
  const lines = rows.map(row => '| ' + row.map(cell => cell.trim()
    .replace(/\\/g, '&#92;').replace(/\|/g, '&#124;')).join(' | ') + ' |');
  lines.splice(1, 0, '| ' + Array(width).fill('---').join(' | ') + ' |');
  result.value = lines.join('\n');
  statusLine.textContent = `Table ready. Data rows: ${rows.length - 1}. Columns: ${width}.`;
  select.disabled = false;
}

source.addEventListener('input', update);
select.addEventListener('click', () => {
  result.focus();
  result.select();
});
update();
