const start = document.querySelector('#start');
const end = document.querySelector('#end');
const inclusive = document.querySelector('#inclusive');
const result = document.querySelector('output');

function update() {
  // Date inputs expose UTC midnight regardless of the local daylight-saving offset.
  const first = start.valueAsNumber;
  const last = end.valueAsNumber;
  if (!Number.isFinite(first) || !Number.isFinite(last)) {
    result.textContent = 'Choose a start date and an end date.';
  } else if (last < first) {
    result.textContent = 'Choose an end date on or after the start date.';
  } else {
    const days = (last - first) / 86400000 + Number(inclusive.checked);
    result.textContent = days === 1 ? '1 day' : days + ' days';
  }
}

for (const control of [start, end, inclusive]) control.addEventListener('input', update);
update();
