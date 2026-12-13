# Build Noai Prompt Library plugin

This job builds and checks a local library for saving reusable prompts and filling them in for any chat.

## Runs at a glance

| Run | Date | What was done |
| --- | --- | --- |
| #1 | 2026-12-10 22:19 | Built the library and checked that saved prompts can be found, filled in and selected for copying. Added installation instructions. |
| #2 | 2026-12-11 04:19 | Fixed an outdated copy message that stayed visible after editing a field. Checked both clipboard copying and manual selection. |
| #3 | 2026-12-11 10:19 | Fixed a delayed copy response that could interrupt someone editing a prompt or say the new text had been copied. |
| #4 | 2026-12-11 16:19 | Prompts with the same title now show a preview so you can tell them apart. Checked that searching finds and opens the intended prompt. |
| #5 | 2026-12-11 22:19 | Fixed a case where saving from a page left open could erase prompts saved from another page. Checked that both prompts survive reopening. |
| #6 | 2026-12-12 04:19 | Added a retry button so people can reopen their saved prompts after a temporary loading problem without leaving the page. |
| #8 | 2026-12-12 16:19 | Search now waits for saved prompts to load, so a loading problem can no longer make the library appear empty when someone searches. |

## Run details

### Run #1 · 2026-12-10 22:19

- Created the plugin page and permission-free manifest in this folder.
- Added search across titles and prompt text, with one field for each distinct placeholder.
- Verified saving, reopening, filling and manual copy selection with the local fixture.
- Documented manual installation and the repeatable check in README.md. Live installation was outside this run’s scope.

### Run #2 · 2026-12-11 04:19

- Updated library.js so changing a field clears the previous copy or selection message.
- Expanded fixture.cjs to check that copying again uses the revised text and blank fields keep their markers.
- Updated README.md to describe both copy checks. The local fixture and JavaScript syntax check passed.

### Run #3 · 2026-12-11 10:19

- Updated library.js so a late clipboard response leaves the current field and its message alone after an edit.
- Added checks in fixture.cjs for a delayed copy that succeeds and one that is denied.
- The local flow checks and JavaScript syntax check passed.

### Run #4 · 2026-12-11 16:19

- Updated library.js and library.css to show a one-line preview under repeated titles.
- Extended fixture.cjs to save two prompts with the same title, reopen the library and find one by its text.
- The local fixture and JavaScript syntax checks passed. The live app was untouched.

### Run #5 · 2026-12-11 22:19

- Updated library.js to read the latest saved prompts before adding one.
- Updated fixture.cjs to save from two pages opened before either save and check both entries after reopening.
- The main flow, both copy paths and JavaScript syntax checks passed.
- Saves that reach storage at exactly the same time can still conflict because the SDK offers separate read and write operations.

### Run #6 · 2026-12-12 04:19

- Added a retry button in page.html and library.js for times when saved prompts cannot load.
- Checked that saving stays disabled until the library loads and that a successful retry shows the saved prompts and focuses search.
- The local fixture and JavaScript syntax checks passed. The live app was untouched.

### Run #8 · 2026-12-12 16:19

- Updated page.html and library.js so search becomes available once saved prompts load, including after a retry.
- Extended fixture.cjs to check search before and after recovery. Saving, reopening, filling fields and both copy paths passed.
- Verified JavaScript syntax, the manifest’s empty permission list and its page entry. The live app was untouched.
