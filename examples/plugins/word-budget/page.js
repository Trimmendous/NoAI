const draft = document.getElementById('draft');
const limit = document.getElementById('limit');
const statusLine = document.getElementById('status');

function words(n) {
  return n === 1 ? '1 word' : n + ' words';
}

function update() {
  const count = (draft.value.match(/\S+/gu) || []).length;
  const target = limit.valueAsNumber;
  let advice;
  if (!Number.isSafeInteger(target) || target < 1) {
    advice = 'Enter a positive whole-number limit.';
  } else if (count === target) {
    advice = 'Exactly at the limit.';
  } else if (count < target) {
    advice = words(target - count) + ' left.';
  } else {
    advice = 'Cut ' + words(count - target) + '.';
  }
  statusLine.textContent = words(count) + '. ' + advice;
}

draft.addEventListener('input', update);
limit.addEventListener('input', update);
update();
