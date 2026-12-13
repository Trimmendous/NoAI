import { initPageFind } from './components/page-find.js';
// A SUMMARY.md / README.md opened from a run or session ("Read more"). The main
// window passes the folders it looked in; this window reads the file the same
// way (`read_summary`), so it can only ever show that summary.
import { renderMarkdown, setLinkHandler } from './components/markdown.js';
import { element } from './components/dom.js';
import { applyTheme } from './core/theme.js';
import { applyAccessibility } from './core/accessibility.js';
import { initMatrixRain } from './components/matrix-rain.js';
import { openWebLink, readSummary } from './services/bridge.js';

const $ = selector => document.querySelector(selector);
initPageFind($('.chat-window'));

applyTheme();
applyAccessibility();
initMatrixRain($('#matrix-rain'));
setLinkHandler(openWebLink);
addEventListener('storage', event => {
  if (event.key === 'noai.appearance') applyTheme();
  if (event.key === 'noai.accessibility') applyAccessibility();
});

function show(title, meta, body) {
  document.title = `${title} · Noai`;
  $('#summary-window-title').textContent = title;
  $('#summary-window-meta').textContent = meta;
  $('#summary-window-body').replaceChildren(body);
}

let dirs = [];
try { dirs = JSON.parse(new URLSearchParams(location.search).get('dirs') || '[]'); } catch { dirs = []; }
dirs = Array.isArray(dirs) ? dirs.filter(dir => typeof dir === 'string') : [];

const summary = dirs.length ? await readSummary(dirs).catch(() => null) : null;
if (!summary?.text?.trim()) {
  show('Nothing to show', '', element('p', 'ui-list-empty', 'This folder no longer has a SUMMARY.md or README.md.'));
} else {
  const when = summary.modified ? new Date(summary.modified * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const body = element('div');
  body.append(renderMarkdown(summary.text, 'summary-window-markdown'));
  if (summary.truncated) body.append(element('p', 'ui-footnote', 'This file is long, so only its beginning is shown. Open it in an editor to read the rest.'));
  show(summary.name, [summary.path, when && `edited ${when}`].filter(Boolean).join(' · '), body);
}
