# Bill Split

Enter a total in dollars and the number of people sharing it. If the bill cannot divide evenly, the result shows how many people pay one extra cent. Both fields are keyboard accessible. Entries stay in the open page and clear when it closes.

## Manual installation

Copy this folder to `~/.noai/plugins/bill-split/`. In Noai, enable **Bill Split** under **Settings › Plugins**, then open it from the sidebar. It works offline and requests no permissions.

## Local check

Run `node check.cjs` from this folder. The check reads the manifest and page, then exercises the page’s input handlers with in-memory controls.
