# Markdown Table

Paste a rectangular range of tab-separated text to make a Markdown table with the first row as its header. Empty cells are kept, outer cell whitespace is trimmed, and embedded pipes are encoded. Use single-line cells. Select the table and press Command+C or Ctrl+C to copy. Drafts stay in the page until it closes. The plugin works offline and requests no permissions.

## Manual installation

Copy this folder to `~/.noai/plugins/markdown-table/` with `plugin.json` directly inside. Enable Markdown Table in Settings › Plugins and open its sidebar page.

## Local check

From this folder run `node check.cjs`. It exercises the page handlers with simulated controls and requires no installation.
