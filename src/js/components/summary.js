import { element } from './dom.js';
import { renderMarkdown } from './markdown.js';

// A rendered SUMMARY.md / README.md card for a job run or session. It fills in
// when the file has been read, and stays hidden when the folder has neither.

let reader = null, opener = null;
/**
 * `read(dirs)` resolves to { name, path, text, modified } or null.
 * `open(dirs, title)` shows the whole file in its own window (desktop app only).
 */
export function setSummaryReader(read, open = null) { reader = read; opener = open; }

const cache = new Map();

/** The folders to look in for a run: its own worktree first, then its project. */
export function runFolders(task, run) {
  return [run?.worktree?.workdir, run?.projectPath, task?.projectPath].filter(Boolean);
}

export function summaryCard(dirs, { refresh = false } = {}) {
  const card = element('details', 'run-summary');
  card.hidden = true;
  card.open = true;
  const key = JSON.stringify(dirs);
  if (!reader || !dirs.length) return card;
  // A found summary is reused for half a minute; a miss is never remembered, so a
  // job page opened before its run wrote SUMMARY.md finds it next time.
  const cached = cache.get(key);
  if (refresh || !cached || Date.now() - cached.at > 30000) {
    const entry = { at: Date.now(), promise: reader(dirs).catch(() => null) };
    cache.set(key, entry);
    void entry.promise.then(summary => { if (!summary?.text?.trim() && cache.get(key) === entry) cache.delete(key); });
  }
  void cache.get(key).promise.then(summary => {
    if (!summary?.text?.trim()) return;
    const head = element('summary', 'run-summary-head');
    const when = summary.modified ? new Date(summary.modified * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
    head.append(element('strong', '', summary.name), element('span', '', [summary.path.replace(/[\\/][^\\/]+$/, ''), when && `edited ${when}`].filter(Boolean).join(' · ')));
    card.title = summary.path;
    // Only the beginning shows here; Read more opens the whole file.
    const body = renderMarkdown(summary.text, 'run-summary-body');
    const more = element('button', 'secondary-button is-compact run-summary-more', 'Read more');
    more.type = 'button';
    more.hidden = true;
    more.addEventListener('click', () => {
      if (opener) void opener(dirs, `${summary.name} · ${summary.path.replace(/[\\/][^\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1) || ''}`);
      else { body.classList.add('is-expanded'); more.hidden = true; }
    });
    card.append(head, body, more);
    card.hidden = false;
    // Measured once shown: a short file needs no button and no fade.
    requestAnimationFrame(() => {
      const clipped = body.scrollHeight > body.clientHeight + 2;
      body.classList.toggle('is-clipped', clipped);
      more.hidden = !clipped;
    });
  });
  return card;
}
