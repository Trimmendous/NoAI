import test from 'node:test';
import assert from 'node:assert/strict';
import { parseColour, contrast, readableStatus } from '../src/js/core/theme.js';

test('colours parse from hex and rgb(a)', () => {
  assert.deepEqual(parseColour('#fff'), [255, 255, 255, 1]);
  assert.deepEqual(parseColour('#30d158'), [48, 209, 88, 1]);
  assert.deepEqual(parseColour('rgba(62, 18, 20, 0.84)'), [62, 18, 20, 0.84]);
  assert.deepEqual(parseColour('rgb(1 2 3 / 50%)'), [1, 2, 3, 0.5]);
  assert.equal(parseColour('var(--accent)'), null);
});

test('status colours already readable on a flag theme are left alone', () => {
  // China: deep red panels, the app's own dark status colours.
  const fixed = readableStatus({ '--success': '#30d158', '--error': '#ff6961', '--warning': '#ff9f0a', '--info': '#64b5ff' },
    { surface: parseColour('rgba(62, 18, 20, 0.84)'), canvas: parseColour('rgba(52, 6, 8, 0.5)'), dark: true });
  assert.deepEqual(fixed, {});
});

test('a status colour that would blend into tinted panels is lifted until it reads', () => {
  const surface = parseColour('#5a1a1a'), canvas = parseColour('#3a0a0a');
  const fixed = readableStatus({ '--error': '#c0392b', '--success': '#1e7d3a' }, { surface, canvas, dark: true });
  for (const value of Object.values(fixed)) assert.ok(contrast(parseColour(value), surface) >= 4.5, value);
  assert.deepEqual(Object.keys(fixed).sort(), ['--error', '--success']);
  // Lightened, not recoloured: the red stays the reddest channel.
  const [r, g, b] = parseColour(fixed['--error']);
  assert.ok(r > g && r > b);
  // Light themes darken instead.
  const light = readableStatus({ '--warning': '#ffcc00' }, { surface: parseColour('#fff8e0'), dark: false });
  assert.ok(contrast(parseColour(light['--warning']), parseColour('#fff8e0')) >= 4.5);
});
