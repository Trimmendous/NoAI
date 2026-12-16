# List Compare

Paste an original list and an updated list, one item per line. Choose added, removed or shared items. Removed items follow the original order. Added and shared items follow the updated order. Select the result with the button, then press Cmd+C or Ctrl+C to copy.

Comparison happens offline in the page. Pasted lists last only while the page is open. The plugin requests no permissions.

## Manual installation

Copy the entire `list-compare` folder to `~/.noai/plugins/list-compare`. Enable List Compare in Settings › Plugins, then open it from the sidebar.

## Local check

Run `node check.cjs` from this folder. The check exercises the page handlers for editing both lists, switching all three views, selecting results and clearing input.
