# Word Budget

Set a word limit and paste or type a draft to see how many words remain or need cutting. The counter splits on whitespace, so a hyphenated expression counts as one word. The draft stays in the page until you close or reload it. The plugin works offline and requests no permissions.

## Manual installation

Copy the entire `word-budget` folder into `~/.noai/plugins/`, then enable Word Budget in Settings › Plugins and open it from the sidebar.

## Local check

From the repository root, run `node examples/plugins/word-budget/check.cjs`. This dependency-free check exercises the page script with simulated edits to the draft and word limit.
