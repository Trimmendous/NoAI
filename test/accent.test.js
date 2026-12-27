import test from 'node:test';
import assert from 'node:assert/strict';
import { accentInk, accentTokens, contrast, normalizeHex, parseColour, toHex } from '../src/js/core/theme.js';
import { hsvToRgb, rgbToHsv } from '../src/js/components/accent-picker.js';
import { normalizeWorkspace } from '../src/js/core/state.js';

const themes = {
  light: { surface: parseColour('#ffffff'), canvas: parseColour('#f5f5f7'), dark: false },
  dark: { surface: parseColour('#1c1c1e'), canvas: parseColour('#111112'), dark: true },
};

test('every accent colour gets readable text, on it and as links', () => {
  for (const [name, theme] of Object.entries(themes)) {
    for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) {
      const hex = toHex([r, g, b]), tokens = accentTokens(hex, theme);
      const c = key => parseColour(tokens[key]);
      for (const fill of ['--accent', '--accent-hover']) assert.ok(contrast(c(fill), c('--accent-ink')) >= 4.5, `${name} ${hex} ${fill}`);
      for (const back of [theme.surface, theme.canvas, c('--accent-soft'), c('--surface-selected')]) assert.ok(contrast(c('--accent-text'), back) >= 4.5, `${name} ${hex} text`);
    }
  }
});

test('the picked colour is used as it is unless it would vanish', () => {
  assert.equal(accentTokens('#ffe600', themes.light)['--accent'], '#ffe600');
  assert.equal(accentTokens('#ff2d55', themes.dark)['--accent'], '#ff2d55');
  assert.notEqual(accentTokens('#ffffff', themes.light)['--accent'], '#ffffff');
  assert.notEqual(accentTokens('#111111', themes.dark)['--accent'], '#111111');
  assert.equal(accentInk(parseColour('#ffe600')), '#141414');
  assert.equal(accentInk(parseColour('#1b2a6b')), '#ffffff');
});

test('hex codes are accepted however they are typed', () => {
  assert.deepEqual(['#F80', 'f80', ' FF8800 ', '#ff8800'].map(normalizeHex), Array(4).fill('#ff8800'));
  assert.deepEqual(['', '#12', 'red', '#ggg'].map(normalizeHex), Array(4).fill(''));
  for (const hex of ['#ff8800', '#123456', '#7f7f7f', '#000000', '#00ffd5']) { const { h, s, v } = rgbToHsv(parseColour(hex)); assert.equal(toHex(hsvToRgb(h, s, v)), hex); }
});

test('a custom accent is saved, and a broken one falls back to blue', () => {
  const read = preferences => { const { palette, customAccent } = normalizeWorkspace({ preferences }).preferences; return { palette, customAccent }; };
  assert.deepEqual(read({ palette: 'custom', customAccent: '#ff8800', paletteVersion: 2 }), { palette: 'custom', customAccent: '#ff8800' });
  assert.deepEqual(read({ palette: 'sage', customAccent: '#ff8800', paletteVersion: 2 }), { palette: 'sage', customAccent: '#ff8800' });
  assert.deepEqual(read({ palette: 'custom', customAccent: 'url(x)', paletteVersion: 2 }), { palette: 'blue', customAccent: undefined });
});
