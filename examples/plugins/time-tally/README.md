# Time Tally

Paste one duration per line to add up a timesheet. For example, 1:30 and 45 on separate lines total 2 h 15 min (2.25 decimal hours). Decimal hours are rounded to two places after adding all entries. Blank lines are ignored. A malformed entry shows its line number so you can correct it.

Tab to Time entries and type or paste. Results update as you edit. Entries stay in the page for the current visit. The plugin works offline and requests no permissions.

## Manual installation

Copy the entire `time-tally` folder into `~/.noai/plugins/`. In Noai, open Settings › Plugins, enable Time Tally, then open its sidebar page.

## Local check

From this folder, run `node check.cjs`. This exercises the page's input handler with mixed entries, a correction, zero and clearing the field. It requires only Node.js.
