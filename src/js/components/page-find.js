import { element } from './dom.js';

const BLOCK = 'p, li, div, section, article, pre, td, th, dt, dd, h1, h2, h3, h4, h5, h6, button, summary, blockquote';
const OMIT = '[hidden], [inert], [aria-hidden="true"], .sr-only, script, style, textarea, select, [contenteditable="true"]';

function matchingRanges(root, query) {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ranges = [];
  let block = null, text = '', nodes = [];

  function findInBlock() {
    let startIndex = 0, endIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      while (nodes[startIndex + 1]?.offset <= match.index) startIndex += 1;
      endIndex = Math.max(startIndex, endIndex);
      while (nodes[endIndex + 1]?.offset < end) endIndex += 1;
      const startNode = nodes[startIndex], endNode = nodes[endIndex];
      const range = document.createRange();
      range.setStart(startNode.node, match.index - startNode.offset);
      range.setEnd(endNode.node, end - endNode.offset);
      ranges.push(range);
    }
  }

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!node.length || !parent || parent.closest(OMIT) || !parent.getClientRects().length ||
        getComputedStyle(parent).visibility !== 'visible') continue;
    if (parent.closest('details:not([open])') && !parent.closest('summary')) continue;
    const group = parent.closest(BLOCK);
    if (group !== block) {
      findInBlock();
      block = group;
      text = '';
      nodes = [];
    }
    nodes.push({ node, offset: text.length });
    text += node.data;
  }
  findInBlock();
  return ranges;
}

export function initPageFind(root) {
  if (!root) return;
  const bar = element('div', 'page-find');
  bar.hidden = true;
  bar.setAttribute('role', 'search');
  bar.setAttribute('aria-label', 'Find on page');
  const input = element('input', 'text-field');
  input.type = 'search';
  input.placeholder = 'Find on page';
  input.setAttribute('aria-label', 'Find on page');
  const status = element('span', 'page-find-status');
  status.setAttribute('role', 'status');

  function button(label, symbol, action) {
    const node = element('button', 'secondary-button page-find-button', symbol);
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.title = label;
    node.addEventListener('click', action);
    return node;
  }

  const previous = button('Previous match', '↑', () => move(-1));
  const next = button('Next match', '↓', () => move(1));
  const closeButton = button('Close Find', '×', close);
  bar.append(input, status, previous, next, closeButton);
  document.body.append(bar);

  const highlights = typeof Highlight === 'function' ? globalThis.CSS?.highlights : null;
  let matches = [], index = 0, priorFocus, pending = 0, fallbackRange;

  function clear() {
    highlights?.delete('noai-find');
    highlights?.delete('noai-find-current');
    const selection = window.getSelection();
    if (selection?.rangeCount && selection.getRangeAt(0) === fallbackRange) selection.removeAllRanges();
    fallbackRange = null;
  }

  function paint(scroll = false) {
    const match = matches[index];
    status.textContent = match ? `${index + 1} of ${matches.length}` : input.value.trim() ? 'No matches' : '';
    previous.disabled = next.disabled = !match;
    if (highlights) {
      highlights.delete('noai-find-current');
      if (match) highlights.set('noai-find-current', new Highlight(match));
    } else if (match && scroll && document.activeElement !== input) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(match);
      fallbackRange = match;
    }
    if (match && scroll) match.startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  function refresh(reset = false) {
    const old = matches[index];
    clear();
    matches = matchingRanges(root, input.value.trim());
    const preserved = reset || !old ? -1 : matches.findIndex(range =>
      range.startContainer === old.startContainer && range.startOffset === old.startOffset);
    index = preserved < 0 ? Math.min(reset ? 0 : index, Math.max(0, matches.length - 1)) : preserved;
    if (highlights && matches.length) highlights.set('noai-find', new Highlight(...matches));
    paint(reset);
  }

  function move(delta) {
    if (!matches.length) return;
    index = (index + delta + matches.length) % matches.length;
    paint(true);
  }

  const observer = new MutationObserver(() => {
    if (!pending) pending = requestAnimationFrame(() => { pending = 0; refresh(); });
  });

  function open() {
    if (bar.hidden) {
      priorFocus = document.activeElement;
      bar.hidden = false;
      observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'open', 'inert', 'aria-hidden'] });
      refresh();
    }
    input.focus();
    input.select();
  }

  function close() {
    observer.disconnect();
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    bar.hidden = true;
    clear();
    matches = [];
    priorFocus?.focus({ preventScroll: true });
  }

  window.addEventListener('noai:find-page', () => {
    if (!document.querySelector('dialog[open]')) open();
  });
  input.addEventListener('input', () => refresh(true));
  bar.addEventListener('keydown', event => {
    if (event.target === input && event.key === 'Enter') {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    }
  });
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f' &&
        !document.querySelector('dialog[open]')) {
      event.preventDefault();
      event.stopPropagation();
      open();
    } else if (!bar.hidden && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }, { capture: true });
}
