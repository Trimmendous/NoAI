import { element } from './dom.js';
import { isNative, openWorkingDirectory } from '../services/bridge.js';

/**
 * "Working directory" with the full path (selectable, wraps), a Copy button
 * and, in the desktop app, Open folder. For a worktree run the path is the
 * run's own worktree and `note` names the project it was made from.
 */
export function workdirRow(path, note = '') {
  const node = element('div', 'workdir-row');
  node.append(element('span', 'workdir-label', 'Working directory'));
  if (!path) { node.append(element('span', 'workdir-path is-empty', 'Not reported')); return node; }
  const code = element('code', 'workdir-path', path);
  const actions = element('span', 'workdir-actions');
  const copy = element('button', 'secondary-button is-compact', 'Copy');
  copy.type = 'button';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(path); copy.textContent = 'Copied'; }
    catch { copy.textContent = 'Copy unavailable'; }
    setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  });
  actions.append(copy);
  if (isNative()) {
    const open = element('button', 'secondary-button is-compact', 'Open folder');
    open.type = 'button';
    open.addEventListener('click', () => openWorkingDirectory(path).catch(error => { open.textContent = String(error).includes('exist') ? 'Folder is gone' : 'Could not open'; }));
    actions.append(open);
  }
  node.append(code, actions);
  if (note) node.append(element('span', 'workdir-note', note));
  return node;
}
