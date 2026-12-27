const validThemes = new Set(['system', 'light', 'dark', 'matrix']);
const validPalettes = new Set(['graphite', 'sage', 'blue', 'purple', 'amber']);
const ACCENT_KEY = 'noai.accent';
const HEX = /^#[0-9a-f]{6}$/;
const APPEARANCE_KEY = 'noai.appearance';
const PLUGIN_THEMES_KEY = 'noai.pluginThemes';
export const PLUGIN_THEME = /^plugin:[a-z0-9-]{1,40}:[a-z0-9-]{1,40}$/;
const SAFE_VAR = /^--[a-z0-9-]{1,40}$/, SAFE_VALUE = /^[#a-zA-Z0-9(),.%\s/-]{1,80}$/;

/**
 * Themes from enabled plugins: { 'plugin:<plugin>:<theme>': { name, base, colors } }.
 * Kept in storage so the first paint (theme-init.js) already uses them.
 */
export function setPluginThemes(themes) {
  const clean = {};
  for (const [key, theme] of Object.entries(themes || {})) {
    if (!PLUGIN_THEME.test(key) || !theme || typeof theme !== 'object') continue;
    const colors = Object.fromEntries(Object.entries(theme.colors || {}).filter(([name, value]) => SAFE_VAR.test(name) && typeof value === 'string' && SAFE_VALUE.test(value) && !/url\s*\(/i.test(value)));
    // A background picture must be a file from the plugin itself (host resolves the URL).
    const background = typeof theme.backgroundUrl === 'string' && SAFE_BACKGROUND.test(theme.backgroundUrl) ? theme.backgroundUrl : '';
    const opacity = Number(theme.backgroundOpacity);
    clean[key] = { name: String(theme.name || key).slice(0, 40), subtitle: typeof theme.subtitle === 'string' ? theme.subtitle.slice(0, 40) : '', base: theme.base === 'light' ? 'light' : 'dark', colors, background, backgroundOpacity: Number.isFinite(opacity) ? Math.min(.6, Math.max(.05, opacity)) : .3 };
  }
  try { globalThis.localStorage?.setItem(PLUGIN_THEMES_KEY, JSON.stringify(clean)); } catch { /* not kept */ }
  return clean;
}
export function pluginThemes() {
  try { return JSON.parse(globalThis.localStorage?.getItem(PLUGIN_THEMES_KEY) || '{}') || {}; } catch { return {}; }
}
let appliedVars = [];
let statusVars = [], statusKey = '';

// ---- Status colours a theme can't spoil ----------------------------------
// Green, red, amber and blue mean success, problems, waiting and running in
// every theme. A plugin theme (a red or green flag, say) tints the panels, so
// each status colour keeps its hue but is lightened or darkened until it reads
// on them.
const STATUS_COLOURS = ['--success', '--error', '--warning', '--info'];

/** "#rgb", "#rrggbb", "rgb()" or "rgba()" → [r, g, b, a]; null otherwise. */
export function parseColour(value) {
  const text = String(value || '').trim();
  let match = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (match) {
    const hex = match[1].length === 3 ? [...match[1]].map(c => c + c).join('') : match[1];
    return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).concat(1);
  }
  match = text.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i);
  if (!match) return null;
  const alpha = match[4] === undefined ? 1 : match[4].endsWith('%') ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
  return [+match[1], +match[2], +match[3], Math.max(0, Math.min(1, alpha))];
}
const over = (top, bottom) => top.slice(0, 3).map((v, i) => v * top[3] + bottom[i] * (1 - top[3])).concat(1);
export const toHex = rgb => `#${rgb.slice(0, 3).map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
function luminance(rgb) {
  const [r, g, b] = rgb.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Status colours readable on a theme's panels. `colours` maps each status
 * variable to its colour; `surface` and `canvas` are the theme's (often
 * see-through) panel and page colours. Returns only the ones that changed.
 */
export function readableStatus(colours, { surface, canvas, dark }) {
  const base = dark ? [0, 0, 0, 1] : [255, 255, 255, 1];
  const page = canvas ? over(canvas, base) : base;
  const panel = surface ? over(surface, page) : page;
  const target = dark ? [255, 255, 255, 1] : [0, 0, 0, 1];
  const out = {};
  for (const [name, value] of Object.entries(colours)) {
    const start = parseColour(value);
    if (!start) continue;
    let colour = over(start, panel);
    let steps = 0;
    // 4.5:1 on panels and on the page behind them, as for body text.
    while ((contrast(colour, panel) < 4.5 || contrast(colour, page) < 4.5) && steps < 14) {
      colour = colour.slice(0, 3).map((v, i) => v + (target[i] - v) * 0.1).concat(1);
      steps += 1;
    }
    if (steps) out[name] = toHex(colour);
  }
  return out;
}

function guardStatus(root, dark) {
  const style = globalThis.getComputedStyle?.(root);
  if (!style) return;
  const read = name => style.getPropertyValue(name).trim();
  const fixed = readableStatus(Object.fromEntries(STATUS_COLOURS.map(name => [name, read(name)])), {
    surface: parseColour(read('--surface')), canvas: parseColour(read('--canvas')), dark,
  });
  // Selected text and buttons use the accent with --accent-ink on it: keep that pair readable too.
  const accent = parseColour(read('--accent')), ink = parseColour(read('--accent-ink'));
  if (accent && ink && contrast(accent, ink) < 4.5) fixed['--accent-ink'] = accentInk(accent);
  for (const [name, value] of Object.entries(fixed)) { root.style.setProperty(name, value); statusVars.push(name); }
}

/** Near-black or white, whichever reads better on `accent`; pure black for the few mid tones where near-black falls short of 4.5:1. */
export function accentInk(accent) {
  const dark = contrast(accent, [20, 20, 20, 1]), light = contrast(accent, [255, 255, 255, 1]);
  if (Math.max(dark, light) < 4.5) return '#000000';
  return dark >= light ? '#141414' : '#ffffff';
}

// ---- Your own accent colour ------------------------------------------------
const ACCENT_VARS = ['--accent', '--accent-ink', '--accent-hover', '--accent-text', '--accent-soft', '--surface-selected', '--focus'];
const blend = (from, to, share) => from.slice(0, 3).map((v, i) => v + (to[i] - v) * share).concat(1);
const BLACK = [0, 0, 0, 1], WHITE = [255, 255, 255, 1];

/** "#f80", "F80", "ff8800" or "#FF8800" → "#ff8800"; empty when it isn't a colour. */
export function normalizeHex(value) {
  const colour = parseColour(`#${String(value || '').trim().replace(/^#/, '')}`);
  return colour ? toHex(colour) : '';
}

/**
 * Every accent token from one colour. Fills use the colour as picked, nudged
 * only when it would vanish into the page (white on white). Text on a fill is
 * black or white, whichever contrasts more. Links and labels, which sit on the
 * page itself, step darker or lighter until they reach 4.5:1.
 */
export function accentTokens(hex, { surface, canvas, dark }) {
  const base = dark ? BLACK : WHITE, away = dark ? WHITE : BLACK;
  const page = canvas ? over(canvas, base) : base;
  const panel = surface ? over(surface, page) : page;
  let fill = parseColour(hex);
  const visible = back => contrast(fill, back) >= 1.25 || Math.hypot(...[0, 1, 2].map(i => fill[i] - back[i])) >= 60;
  for (let step = 0; step < 30 && !(visible(panel) && visible(page)); step += 1) fill = blend(fill, away, .04);
  const ink = accentInk(fill);
  const soft = blend(panel, fill, dark ? .2 : .12), selected = blend(panel, fill, dark ? .26 : .15);
  let text = fill;
  for (let step = 0; step < 60 && [panel, page, soft, selected].some(back => contrast(text, back) < 4.6); step += 1) text = blend(text, away, .06);
  return {
    '--accent': toHex(fill), '--accent-ink': ink,
    // Away from its text colour, so hovering never costs contrast.
    '--accent-hover': toHex(blend(fill, ink === '#ffffff' ? BLACK : WHITE, .14)),
    '--accent-text': toHex(text), '--accent-soft': toHex(soft), '--surface-selected': toHex(selected),
    '--focus': `rgba(${text.slice(0, 3).map(Math.round).join(', ')}, 0.5)`,
  };
}

/** Matrix and most plugin themes bring their own accent; yours waits for the others. */
export function themeOwnsAccent(theme) {
  return theme === 'matrix' || Boolean(PLUGIN_THEME.test(theme || '') && pluginThemes()[theme]?.colors?.['--accent']);
}

let accentKey;
function applyAccent(root, hex, dark, context) {
  const key = hex ? `${hex}|${dark}|${context}` : '';
  if (key === accentKey) return;
  accentKey = key;
  if (!hex) return;
  const style = globalThis.getComputedStyle?.(root);
  const read = name => parseColour(style?.getPropertyValue(name));
  const tokens = accentTokens(hex, { surface: read('--surface'), canvas: read('--canvas'), dark });
  for (const [name, value] of Object.entries(tokens)) root.style?.setProperty?.(name, value);
  // For the next first paint (theme-init.js), before any stylesheet has loaded.
  try { globalThis.localStorage?.setItem(ACCENT_KEY, JSON.stringify({ dark, tokens })); } catch { /* not kept */ }
}
const SAFE_BACKGROUND = /^(noaiplugin:\/\/localhost|http:\/\/noaiplugin\.localhost)\/[a-z0-9-]{1,40}\/[\w./-]{1,200}$/;

function storedAppearance() {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(APPEARANCE_KEY) ?? 'null');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    // Before version 2, grey was the default rather than a choice; move it to the new blue default.
    return value.v !== 2 && value.palette === 'graphite' ? { ...value, palette: 'blue' } : value;
  } catch {
    return {};
  }
}

export function applyTheme(preferences = {}) {
  const source = { ...storedAppearance(), ...preferences };
  const plugin = PLUGIN_THEME.test(source.theme || '') ? pluginThemes()[source.theme] : null;
  const theme = validThemes.has(source.theme) || plugin ? source.theme : 'system';
  const customAccent = HEX.test(source.customAccent || '') ? source.customAccent : '';
  const palette = validPalettes.has(source.palette) || (source.palette === 'custom' && customAccent) ? source.palette : 'blue';
  // Matrix is a dark theme with its own green look; every dark-mode rule still applies.
  const dark = plugin ? plugin.base === 'dark' : theme === 'dark' || theme === 'matrix' || (theme === 'system' && globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches);
  if (globalThis.document?.documentElement) {
    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    if (theme === 'matrix') root.dataset.skin = 'matrix';
    else if (plugin) root.dataset.skin = 'plugin';
    else delete root.dataset.skin;
    root.dataset.palette = palette;
    // Your own accent: cleared before a theme's colours go on, set again after them.
    const accent = palette === 'custom' && !themeOwnsAccent(theme) ? customAccent : '';
    const accentContext = plugin ? `${theme}|${JSON.stringify(plugin.colors)}` : '';
    if ((accent ? `${accent}|${dark}|${accentContext}` : '') !== accentKey) {
      for (const name of [...ACCENT_VARS, ...statusVars]) root.style?.removeProperty?.(name);
      statusVars = [];
      statusKey = null;
    }
    // A plugin theme sets its colours directly; switching away removes them.
    for (const name of appliedVars) root.style?.removeProperty?.(name);
    appliedVars = [];
    for (const [name, value] of Object.entries(plugin?.colors || {})) { root.style?.setProperty?.(name, value); appliedVars.push(name); }
    // Optional picture behind the app (e.g. a flag), shown faintly under see-through panels.
    if (plugin?.background && !plugin.background.includes('..')) {
      root.style?.setProperty?.('--theme-backdrop', `url("${plugin.background}")`);
      root.style?.setProperty?.('--theme-backdrop-opacity', String(plugin.backgroundOpacity ?? .3));
      appliedVars.push('--theme-backdrop', '--theme-backdrop-opacity');
      root.dataset.backdrop = 'on';
    } else delete root.dataset.backdrop;
    applyAccent(root, accent, dark, accentContext);
    // Re-checked when the theme or colour-vision mode changes.
    const key = plugin ? `${theme}|${dark}|${root.dataset.vision || ''}|${JSON.stringify(plugin.colors)}` : '';
    if (key !== statusKey) {
      for (const name of statusVars) root.style?.removeProperty?.(name);
      statusVars = [];
      statusKey = key;
      if (plugin) guardStatus(root, dark);
    }
    root.dataset.themePreference = theme;
  }
  try {
    globalThis.localStorage?.setItem(APPEARANCE_KEY, JSON.stringify({ theme, palette, ...(customAccent ? { customAccent } : {}), v: 2 }));
  } catch {
    // Browser preview storage may be disabled.
  }
  return { theme, palette, resolvedTheme: dark ? 'dark' : 'light' };
}

export function initTheme(preferences = {}, onChange) {
  let current = preferences;
  applyTheme(current);
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  const update = () => {
    const applied = applyTheme(current);
    if (typeof onChange === 'function') onChange(applied);
  };
  media?.addEventListener?.('change', update);
  return {
    update(preferencesNext) {
      current = preferencesNext ?? {};
      return applyTheme(current);
    },
    dispose() { media?.removeEventListener?.('change', update); },
  };
}
