# Percent Change

Enter an original and a new amount to see the size and direction of the change. Percentages use the original amount as the baseline. Both amounts must be nonnegative. Results use up to six significant digits. Inputs stay in the page until it closes or reloads. The plugin works offline and requests no permissions.

## Manual installation

Copy the whole `percent-change` folder into `~/.noai/plugins/`. Enable Percent Change in Settings › Plugins and open it from the sidebar. Tab between the amount fields. Results update as you type.

## Local check

From the checkout root, run `node examples/plugins/percent-change/check.cjs`. The check loads the manifest and runs the page script with simulated input events.
