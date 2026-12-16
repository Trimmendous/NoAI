const total = document.querySelector("#total");
const people = document.querySelector("#people");
const shares = document.querySelector("#shares");

function dollars(cents) {
  return "$" + (cents / 100n) + "." + String(cents % 100n).padStart(2, "0");
}

function group(count, cents) {
  return count === 1n ? "1 person pays " + dollars(cents) :
    count + " people pay " + dollars(cents) + " each";
}

function update() {
  const amount = total.value.trim();
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(amount)) {
    shares.textContent = "Enter a dollar amount with up to two decimal places.";
    return;
  }
  const count = people.value.trim();
  if (!/^\d+$/.test(count) || BigInt(count) === 0n) {
    shares.textContent = "Enter a whole number of people, at least 1.";
    return;
  }
  const [whole, fraction = ""] = amount.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  const size = BigInt(count);
  const base = cents / size;
  const extra = cents % size;
  const amounts = [group(size - extra, base)];
  if (extra) amounts.push(group(extra, base + 1n));
  shares.textContent = amounts.join(" and ") + ".";
}

total.addEventListener("input", update);
people.addEventListener("input", update);
update();
