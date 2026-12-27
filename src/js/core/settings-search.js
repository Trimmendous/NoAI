// Settings search: which settings match what you typed, best first.
// Entries are { title, crumb, keywords, text, option? }; the page builds them
// from its own markup (components/settings-search.js), so nothing is listed twice.

/** Lower case, without accents, and with one spelling of "colour". */
export function normalize(text) {
  return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/colour/g, 'color').replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Every word typed must start a word of the setting. Lower is better; -1 is no match. */
function score(entry, query, words) {
  const starts = text => { const list = normalize(text).split(' '); return word => list.some(item => item.startsWith(word)); };
  const title = normalize(entry.title);
  const inTitle = starts(entry.title), named = starts(`${entry.title} ${entry.crumb} ${entry.keywords}`), anywhere = starts(entry.text);
  const base = title === query ? 0 : title.startsWith(query) ? 1 : words.every(inTitle) ? 2 : words.every(named) ? 3 : -1;
  if (base >= 0) return base + (entry.option ? .5 : 0);
  // A choice such as one theme only counts by its name.
  return !entry.option && words.every(word => named(word) || anywhere(word)) ? 4 : -1;
}

export function searchSettings(entries, text, limit = 30) {
  const query = normalize(text);
  if (!query) return [];
  const words = query.split(' ');
  return entries.map((entry, index) => ({ entry, index, rank: score(entry, query, words) }))
    .filter(item => item.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit).map(item => item.entry);
}
