// Page controls for long lists and tables: first |‹, previous, "a–b of n",
// next, last ›|. The same look as the Jobs page's pager (`.run-pager`).
import { element } from './dom.js';

/** The rows on page `page` (clamped), and which page that is. */
export function pageOf(items, page, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(0, page | 0), pages - 1);
  return { items: items.slice(current * size, (current + 1) * size), page: current, pages, from: current * size + 1, to: Math.min(items.length, (current + 1) * size), total: items.length };
}

/** A pager nav; `go(page)` is called with the page to show. Nothing when one page is enough. */
export function pager({ label, page, pages, from, to, total, noun = '', go }) {
  if (pages <= 1) return null;
  const nav = element('nav', 'run-pager');
  nav.setAttribute('aria-label', label);
  const make = (text, target, name, path) => {
    const node = element('button', `secondary-button is-compact${path ? ' pager-edge' : ''}`, text);
    node.type = 'button';
    node.disabled = target < 0 || target >= pages || target === page;
    if (name) { node.setAttribute('aria-label', name); node.title = name; }
    if (path) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      for (const d of path) { const line = document.createElementNS('http://www.w3.org/2000/svg', 'path'); line.setAttribute('d', d); svg.append(line); }
      node.append(svg);
    }
    node.addEventListener('click', () => go(target));
    return node;
  };
  const where = element('span', 'run-pager-label', `${from}–${to} of ${total.toLocaleString()}${noun ? ` ${noun}` : ''}`);
  where.setAttribute('aria-live', 'polite');
  nav.append(make('', 0, 'First page', ['M7 6v12', 'M17 6l-6 6 6 6']), make('‹ Previous', page - 1), where, make('Next ›', page + 1), make('', pages - 1, 'Last page', ['M17 6v12', 'M7 6l6 6-6 6']));
  return nav;
}
