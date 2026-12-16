# Build standalone Noai plugins

Each run builds and checks one optional plugin for an everyday workflow.

## Runs at a glance

| Run | Date | What was done |
| --- | --- | --- |
| #9 | 2026-12-12 22:32 | Built List Compare to show what was added, removed or kept between two lists. Checked all three views. |
| #10 | 2026-12-13 04:32 | Built Date Span to count days between two dates. Checked that it counts leap days and can include the last day of a trip. |
| #13 | 2026-12-13 22:19 | Built Time Tally to add timesheet entries and show the total in hours and minutes or decimal hours. Checked that correcting a mistyped entry updates the total. |
| #14 | 2026-12-14 04:19 | Built Markdown Quote to prepare quoted replies and remove quote markers from pasted excerpts. Checked that a round trip preserves paragraphs and indentation. |
| #15 | 2026-12-14 10:19 | Built Word Budget to show how many words a draft has room for or how many to cut. Checked that changing the draft or its limit updates the result. |
| #16 | 2026-12-14 16:19 | Built Percent Change to compare two amounts. Checked increases, decreases and what happens when the starting amount is zero. |
| #18 | 2026-12-15 04:19 | Built Markdown Table to turn pasted spreadsheet rows into a table for notes. Checked that empty cells stay in place and uneven rows are flagged. |
| #19 | 2026-12-15 10:19 | Built Agenda Clock to turn meeting topics and their lengths into a timed agenda. Checked that changing the start time shifts the schedule and that meetings can cross midnight. |
| #20 | 2026-12-15 16:19 | Built Bill Split to divide a shared bill and show who owes an extra cent. Checked even splits and bills with pennies left over. |

## Run details

### Run #9 · 2026-12-12 22:32

- Added List Compare in `examples/plugins/list-compare` for comparing pasted lists offline.
- The page includes keyboard-accessible controls and a button to select results for copying.
- Added manual installation instructions in `README.md`. The plugin requests no permissions.
- The local workflow check in `check.cjs` passed for all three views, repeated entries, blank lines and result selection. JavaScript syntax also passed.

### Run #10 · 2026-12-13 04:32

- Added Date Span in `examples/plugins/date-span` for planning trips, deadlines and reporting periods.
- The page works offline, accepts keyboard input and requests no permissions.
- Added manual installation instructions in `README.md`.
- The local workflow check in `check.cjs` passed for leap days, same-day ranges, missing dates, reversed dates and counting the end date.

### Run #13 · 2026-12-13 22:19

- Added Time Tally in `examples/plugins/time-tally` for adding durations offline.
- The keyboard-accessible page flags the first invalid line and recalculates as you edit.
- Added manual installation instructions in `README.md`.
- The local workflow check in `check.cjs` passed for mixed durations, rounding, corrections, zero and empty input.

### Run #14 · 2026-12-14 04:19

- Added Markdown Quote in `examples/plugins/markdown-quote` to add or remove one quote level.
- The offline page has labeled keyboard controls and a button to select the result for copying.
- Included manual installation instructions in `README.md`.
- The local workflow check in `check.cjs` passed for nested quotes, blank paragraphs, indentation, trailing newlines and result selection. The page script also passed its syntax check.

### Run #15 · 2026-12-14 10:19

- Added Word Budget in `examples/plugins/word-budget` for checking drafts against a word limit offline.
- Included labeled keyboard controls and manual installation steps in `README.md`.
- The local check in `check.cjs` passed for drafts under, at and over the limit, blank drafts and invalid limits.
- Chrome exited before opening the page, so browser keyboard navigation was not verified.

### Run #16 · 2026-12-14 16:19

- Added Percent Change in `examples/plugins/percent-change` to compare prices, spending or other nonnegative amounts.
- The offline page updates as you type and requests no permissions.
- Included manual installation instructions in `README.md`.
- The local workflow check passed for increases, decreases, equal amounts, zero, missing input and negative input.

### Run #18 · 2026-12-15 04:19

- Added Markdown Table in `examples/plugins/markdown-table` for turning spreadsheet rows into Markdown offline.
- Included keyboard-accessible controls and manual installation steps in `README.md`.
- The local check in `check.cjs` passed for conversion, empty cells, embedded pipes, result selection and correcting uneven rows.

### Run #19 · 2026-12-15 10:19

- Added Agenda Clock in `examples/plugins/agenda-clock` to show when each meeting item starts and ends.
- Included keyboard controls for editing and selecting the agenda, plus manual installation instructions in `README.md`.
- The offline check in `check.cjs` passed for rescheduling, crossing midnight, selecting the result and correcting an invalid duration.

### Run #20 · 2026-12-15 16:19

- Added Bill Split in `examples/plugins/bill-split` to divide a dollar total among a group offline.
- Included labeled keyboard inputs and manual installation steps in `README.md`.
- The local check in `check.cjs` passed for even splits, leftover cents, invalid entries and corrections.
- Chrome exited before opening the page, so the workflow was verified with in-memory controls.
