"use strict";

function tally(text) {
  let minutes = 0n;
  const lines = text.split(/\r\n|\r|\n/);
  let count = 0;
  for (const [index, line] of lines.entries()) {
    const entry = line.trim();
    if (!entry) continue;
    const match = /^(\d{1,9})(?::([0-5]\d))?$/.exec(entry);
    if (!match) return `Check line ${index + 1}. Use up to nine digits for minutes or hours, with 00–59 after a colon.`;
    const amount = BigInt(match[1]);
    minutes += match[2] === undefined ? amount : amount * 60n + BigInt(match[2]);
    count++;
  }
  if (!count) return "Enter a duration to see the total.";
  const hundredths = (minutes * 100n + 30n) / 60n;
  const fraction = String(hundredths % 100n).padStart(2, "0");
  return `Total · ${minutes / 60n} h ${minutes % 60n} min (${hundredths / 100n}.${fraction} decimal hours)`;
}

const entries = document.getElementById("entries");
const total = document.getElementById("total");
function update() {
  total.textContent = tally(entries.value);
}
entries.addEventListener("input", update);
update();
