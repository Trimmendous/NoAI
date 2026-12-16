const original = document.getElementById('original');
const current = document.getElementById('current');
const result = document.getElementById('result');
const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });

function comparison() {
  if (!original.validity.valid || !current.validity.valid) return 'Use nonnegative numbers for both amounts.';
  if (!original.value || !current.value) return 'Enter both amounts.';
  const start = original.valueAsNumber;
  const difference = current.valueAsNumber - start;
  if (difference === 0) return 'No change.';
  const direction = difference > 0 ? 'Increase' : 'Decrease';
  const amount = Math.abs(difference);
  const change = direction + ' of ' + format.format(amount);
  if (start === 0) return change + '. Percentage change is undefined from zero.';
  const percent = amount / start * 100;
  if (!Number.isFinite(percent)) return change + '. Percentage exceeds the calculation range.';
  return change + ' (' + format.format(percent) + '%).';
}

function update() {
  result.textContent = comparison();
}
original.addEventListener('input', update);
current.addEventListener('input', update);
update();
