import { element } from './dom.js';
import { contrast, normalizeHex, parseColour, toHex } from '../core/theme.js';

// Settings › Accent colour › Custom: any colour, from a colour field and hue
// bar or by typing its hex code. The app follows live while you drag; the
// choice is saved when you let go. Text colours on it are worked out by
// core/theme.js and reported here.

/** Hue 0–360, saturation and brightness 0–1 → [r, g, b]. */
export function hsvToRgb(h, s, v) {
  const part = n => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return [part(5), part(3), part(1)];
}
export function rgbToHsv([r, g, b]) {
  const max = Math.max(r, g, b), range = max - Math.min(r, g, b);
  const h = !range ? 0 : max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return { h: h * 60, s: max ? range / max : 0, v: max / 255 };
}

const clamp = value => Math.max(0, Math.min(1, value));

export function initAccentPicker({ container, swatch, preview, save }) {
  let hsv = { h: 211, s: 1, v: 1 }, hex = '', dragging = false;

  const field = element('div', 'accent-field'), thumb = element('span', 'accent-field-thumb');
  field.tabIndex = 0;
  field.setAttribute('role', 'slider');
  field.setAttribute('aria-label', 'Saturation and brightness');
  field.setAttribute('aria-valuemin', '0'); field.setAttribute('aria-valuemax', '100');
  field.append(thumb);
  const hue = element('input', 'accent-hue');
  Object.assign(hue, { type: 'range', min: '0', max: '359', step: '1' });
  hue.setAttribute('aria-label', 'Hue');
  const controls = element('div', 'accent-picker-controls');
  controls.append(field, hue);

  const label = element('label', 'accent-hex', 'Hex code'), code = element('input');
  Object.assign(code, { type: 'text', maxLength: 7, spellcheck: false, autocomplete: 'off' });
  label.append(code);
  const sample = element('div', 'accent-sample');
  sample.setAttribute('aria-hidden', 'true');
  sample.append(element('span', 'accent-sample-bubble', 'Your message'), element('span', 'accent-sample-link', 'A link'));
  const note = element('p', 'accent-picker-note');
  const side = element('div', 'accent-picker-side');
  side.append(label, sample, note);
  container.append(controls, side);

  function draw() {
    container.style.setProperty('--picker-hue', toHex(hsvToRgb(hsv.h, 1, 1)));
    container.style.setProperty('--picker-pick', hex);
    thumb.style.left = `${hsv.s * 100}%`;
    thumb.style.top = `${(1 - hsv.v) * 100}%`;
    field.setAttribute('aria-valuenow', String(Math.round(hsv.s * 100)));
    field.setAttribute('aria-valuetext', `Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`);
    hue.value = String(Math.round(hsv.h) % 360);
    if (document.activeElement !== code) { code.value = hex; code.removeAttribute('aria-invalid'); }
    swatch.style.setProperty('--accent-choice', hex);
  }
  /** What the app actually did with the colour, read back from the page. */
  function describe() {
    const style = getComputedStyle(document.documentElement);
    const [accent, ink, text] = ['--accent', '--accent-ink', '--accent-text'].map(name => parseColour(style.getPropertyValue(name)));
    if (!accent || !ink) { note.textContent = ''; return; }
    const parts = [`${ink[0] > 128 ? 'White' : 'Black'} text reads best on this colour (${contrast(accent, ink).toFixed(1)}:1).`];
    if (toHex(accent) !== hex) parts.push('It’s nudged slightly so it doesn’t vanish into the page.');
    if (text && toHex(text) !== toHex(accent)) parts.push(`Links use a ${contrast(text, [0, 0, 0]) < contrast(accent, [0, 0, 0]) ? 'darker' : 'lighter'} shade so they stay readable.`);
    note.textContent = parts.join(' ');
  }
  function pick(next, done) {
    hsv = { ...hsv, ...next };
    hex = toHex(hsvToRgb(hsv.h, hsv.s, hsv.v));
    draw();
    if (done) save(hex); else preview(hex);
    describe();
  }

  const at = event => { const box = field.getBoundingClientRect(); return { s: clamp((event.clientX - box.left) / box.width), v: clamp(1 - (event.clientY - box.top) / box.height) }; };
  field.addEventListener('pointerdown', event => { if (event.button) return; dragging = true; field.setPointerCapture(event.pointerId); pick(at(event)); });
  field.addEventListener('pointermove', event => { if (dragging) pick(at(event)); });
  const release = () => { if (dragging) { dragging = false; save(hex); } };
  field.addEventListener('pointerup', release);
  field.addEventListener('pointercancel', release);
  field.addEventListener('keydown', event => {
    const by = event.shiftKey ? .1 : .01;
    const move = { ArrowLeft: { s: -by }, ArrowRight: { s: by }, ArrowDown: { v: -by }, ArrowUp: { v: by } }[event.key];
    if (!move) return;
    event.preventDefault();
    pick({ s: clamp(hsv.s + (move.s || 0)), v: clamp(hsv.v + (move.v || 0)) }, true);
  });
  hue.addEventListener('input', () => { dragging = true; pick({ h: Number(hue.value) }); });
  hue.addEventListener('change', () => { dragging = false; pick({ h: Number(hue.value) }, true); });
  code.addEventListener('input', () => {
    const typed = normalizeHex(code.value);
    // "#abc" may be the start of "#abcdef": three digits wait for Enter or leaving the box.
    if (typed && code.value.trim().replace('#', '').length === 6) { code.removeAttribute('aria-invalid'); set(typed); save(typed); describe(); }
  });
  const finish = () => {
    const typed = normalizeHex(code.value);
    if (!typed) { code.setAttribute('aria-invalid', 'true'); note.textContent = 'Type a hex code such as #ff8800.'; return; }
    code.removeAttribute('aria-invalid');
    code.value = typed;
    if (typed !== hex) { set(typed); save(typed); }
    describe();
  };
  code.addEventListener('change', finish);
  code.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); finish(); } });

  function set(value) {
    hex = value;
    const next = rgbToHsv(parseColour(value));
    // Greys and black have no hue (or saturation) of their own: keep the last one, so the controls don't jump.
    hsv = { h: next.s && next.v ? next.h : hsv.h, s: next.v ? next.s : hsv.s, v: next.v };
    draw();
  }

  let shown = '';
  return {
    render(preferences) {
      const custom = preferences.palette === 'custom';
      container.hidden = !custom;
      if (preferences.customAccent && preferences.customAccent !== hex && !dragging) set(preferences.customAccent);
      const look = custom ? `${preferences.customAccent}|${preferences.theme}|${document.documentElement.dataset.theme}` : '';
      if (look !== shown) { shown = look; if (custom) describe(); }
    },
  };
}
