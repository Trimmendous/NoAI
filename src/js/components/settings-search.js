import { element } from './dom.js';
import { searchSettings } from '../core/settings-search.js';

// The search box above the Settings sections. What it finds comes from the
// page's own markup: sections, groups, rows and choices, plus any everyday
// words in `data-keywords`. Choosing a result opens its section, scrolls to the
// setting and highlights it. It never changes a setting.

const text = node => node?.textContent.replace(/\s+/g, ' ').trim() || '';

/** Every setting on the page, in page order. */
export function settingsIndex(view) {
  const entries = [];
  for (const section of view.querySelectorAll('.settings-section')) {
    const id = section.dataset.section;
    const nav = view.querySelector(`[data-settings-section="${id}"]`);
    const name = text(nav?.querySelector('strong')) || text(section.querySelector('.settings-section-title'));
    const add = (title, node, { crumb = name, option = false, body = text(node), keywords = '' } = {}) => {
      if (title) entries.push({ section: id, title, crumb, option, node, text: body, keywords: `${keywords} ${node.dataset.keywords || ''}` });
    };
    add(name, section, { crumb: 'Settings', body: `${text(nav?.querySelector('small'))} ${text(section.querySelector('.settings-section-lead'))}` });
    for (const node of section.querySelectorAll('.ui-group, .job-summary-log')) {
      if (node.matches('.job-summary-log')) { add(text(node.querySelector('strong')), node); continue; }
      const heading = text(node.querySelector(':scope > .ui-group-title'));
      const crumb = heading ? `${name} › ${heading}` : name;
      const rows = [...node.querySelectorAll('.ui-row')].map(row => ({ row, title: text(row.querySelector('.ui-row-title')) })).filter(item => item.title);
      const choices = [...node.querySelectorAll('[role="radiogroup"] label')];
      // A group is its own result unless one of its rows has the same name.
      if (!rows.some(item => item.title === heading)) add(heading, node, { body: rows.length || choices.length ? text(node.querySelector('.settings-note')) : text(node) });
      for (const { row, title } of rows) add(title, row, { crumb: title === heading ? name : crumb, keywords: title === heading ? node.dataset.keywords : '' });
      for (const choice of choices) add(text(choice.querySelector('.theme-choice-name, strong') || choice), choice, { crumb, option: true });
    }
  }
  return entries;
}

/**
 * `showSection(id)` opens a section; `prepare()` draws parts that only exist
 * once opened (plugins); `showChoice(node, title)` brings a paged-away choice into view.
 */
export function initSettingsSearch({ view, input, nav, results, status, showSection, prepare = () => {}, showChoice = () => {} }) {
  let found = [], selected = 0, flash = null;

  function reveal(entry) {
    showSection(entry.section);
    if (entry.option && entry.node.hidden) showChoice(entry.node, entry.title);
    // Opening a section can redraw it, and some rows wait for another switch.
    let node = entry.node.isConnected ? entry.node : settingsIndex(view).find(item => item.section === entry.section && item.title === entry.title)?.node;
    while (node && node !== view && !node.getClientRects().length) node = node.parentElement;
    if (!node || node === view) return;
    const whole = node.matches('.settings-section');
    node.scrollIntoView({ block: whole ? 'start' : 'center' });
    clearTimeout(flash);
    view.querySelector('.is-found')?.classList.remove('is-found');
    if (whole) return;
    const target = node.matches('.ui-group') ? node.querySelector(':scope > .ui-list') || node : node;
    target.classList.add('is-found');
    flash = setTimeout(() => target.classList.remove('is-found'), 2200);
    // Fields only: a held Enter must never press a button.
    const field = node.querySelector('input:checked[type="radio"], input:not([disabled]):not([type="search"]), textarea, select');
    if (field?.getClientRects().length) field.focus({ preventScroll: true });
  }

  function mark() {
    [...results.children].forEach((node, index) => {
      node.classList.toggle('is-active', index === selected);
      node.setAttribute('aria-selected', String(index === selected));
    });
    const node = results.children[selected];
    if (found.length) input.setAttribute('aria-activedescendant', node.id); else input.removeAttribute('aria-activedescendant');
    node?.scrollIntoView({ block: 'nearest' });
  }

  function draw() {
    const searching = !!input.value.trim();
    found = searchSettings(searching ? settingsIndex(view) : [], input.value);
    selected = 0;
    nav.hidden = searching;
    results.hidden = !found.length;
    input.setAttribute('aria-expanded', String(!!found.length));
    status.textContent = !searching ? '' : found.length ? `${found.length} result${found.length === 1 ? '' : 's'}` : `No settings match “${input.value.trim()}”.`;
    results.replaceChildren(...found.map((entry, index) => {
      const button = element('button', 'settings-nav-item');
      button.type = 'button';
      button.id = `settings-result-${index}`;
      button.tabIndex = -1;
      button.setAttribute('role', 'option');
      const tile = nav.querySelector(`[data-settings-section="${entry.section}"] .ui-tile`)?.cloneNode(true);
      const copy = element('span', 'settings-nav-copy');
      copy.append(element('strong', '', entry.title), element('small', '', entry.crumb));
      button.title = `${entry.crumb} › ${entry.title}`;
      button.append(...(tile ? [tile] : []), copy);
      button.addEventListener('click', () => { selected = index; mark(); reveal(entry); });
      return button;
    }));
    mark();
  }

  function clear() {
    if (!input.value) return;
    input.value = '';
    draw();
  }

  input.addEventListener('focus', () => prepare());
  input.addEventListener('input', draw);
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!found.length) return;
      event.preventDefault();
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length;
      mark();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (found[selected]) reveal(found[selected]);
    } else if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      clear();
    }
  });
  return { reveal, clear, index: () => { prepare(); return settingsIndex(view); } };
}
