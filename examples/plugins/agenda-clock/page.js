const start = document.getElementById('start');
const items = document.getElementById('items');
const agenda = document.getElementById('agenda');
const select = document.getElementById('select');
const statusLine = document.getElementById('status');

function clock(minutes) {
  const day = Math.floor(minutes / 1440);
  const hour = String(Math.floor(minutes / 60) % 24).padStart(2, '0');
  const minute = String(minutes % 60).padStart(2, '0');
  return hour + ':' + minute + (day ? ' (day ' + (day + 1) + ')' : '');
}

function update() {
  agenda.value = '';
  select.disabled = true;
  if (!start.value) {
    statusLine.textContent = 'Choose a start time.';
    return;
  }
  const [hour, minute] = start.value.split(':').map(Number);
  let cursor = hour * 60 + minute;
  const rows = [];
  for (const [index, line] of items.value.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const match = /^(\d+)\s+(.+)$/.exec(line.trim());
    const duration = Number(match?.[1]);
    if (!match || duration < 1 || !Number.isSafeInteger(cursor + duration)) {
      statusLine.textContent = 'Check line ' + (index + 1) + '. Enter a positive whole number of minutes followed by an item name.';
      return;
    }
    const end = cursor + duration;
    rows.push(clock(cursor) + '–' + clock(end) + '  ' + match[2]);
    cursor = end;
  }
  agenda.value = rows.join('\n');
  select.disabled = !rows.length;
  statusLine.textContent = rows.length ? 'Meeting ends at ' + clock(cursor) + '.' : 'Enter an agenda item to begin.';
}

start.addEventListener('input', update);
items.addEventListener('input', update);
select.addEventListener('click', () => {
  agenda.focus();
  agenda.select();
});
update();
