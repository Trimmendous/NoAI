# Date Span

Choose a start date and an end date to see the elapsed calendar days. Select **Include the end date** to count both dates, such as the first and last days of a trip. Weekends and holidays count. Dates stay in the open page and are discarded when it closes. The plugin works offline and requests no permissions.

## Manual installation

Copy this folder to `~/.noai/plugins/date-span/` with `plugin.json` directly inside. Enable **Date Span** in **Settings › Plugins**, then open its sidebar page.

## Local check

From this folder, run `node check.cjs`. The check exercises the page script with simulated date and checkbox inputs using Node's built-in modules.
