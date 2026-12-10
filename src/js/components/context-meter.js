import { element } from './dom.js';

const full = value => Number(value).toLocaleString();

/**
 * The chat's context fill beside the composer: a small bar and "42%", with
 * the token counts and compactions on hover. With no reading (never guessed)
 * it just says "Context". Clicking it opens Compact / Clear.
 * `context` is `{ sessionId, used, window, compactions }` from `find_local_session`.
 */
export function renderContextMeter(node, context, resumeId) {
  const { used, window, compactions } = context?.sessionId && context.sessionId === resumeId ? context : {};
  const known = Number.isFinite(used) && used >= 0 && Number.isFinite(window) && window > 0;
  // Shown once the chat has an agent session, so it can be compacted or cleared
  // even when the agent doesn't report how full it is.
  node.hidden = !resumeId && !known && !(compactions > 0);
  if (node.hidden) { node.replaceChildren(); return; }
  node.classList.remove('is-high');
  const parts = [];
  if (!known) parts.push(element('span', 'composer-context-value', 'Context'));
  if (known) {
    const percent = Math.min(100, used / window * 100);
    const meter = element('span', `context-meter${percent >= 80 ? ' is-high' : ''}`), fill = element('span');
    fill.style.width = `${percent}%`;
    meter.append(fill);
    parts.push(meter, element('span', 'composer-context-value', `${percent.toFixed(0)}%`));
    node.classList.toggle('is-high', percent >= 80);
  }
  if (compactions > 0) parts.push(element('span', 'composer-context-compactions', `${compactions}× compacted`));
  node.replaceChildren(...parts);
  const lines = [
    known ? `Context: ${full(used)} of ${full(window)} tokens after the latest reply` : 'Context window not reported',
    compactions != null ? `Compactions in this session: ${full(compactions)}` : '',
  ].filter(Boolean);
  if (known && used >= 0.8 * window) {
    lines.push(`About ${full(Math.max(0, window - used))} tokens of headroom at the last reading. Compact before sending a long prompt.`);
  }
  lines.push('Click to compact or clear');
  node.title = lines.join('\n');
  node.setAttribute('aria-label', lines.join('. '));
}

let menu = null, menuAnchor = null;
function closeMenu() { menu?.remove(); menu = null; menuAnchor = null; document.removeEventListener('pointerdown', outside, true); }
// The meter's own click toggles the menu, so a press on it isn't "outside".
function outside(event) { if (menu && !menu.contains(event.target) && !menuAnchor?.contains(event.target)) closeMenu(); }

/**
 * The context meter's menu: Compact (summarise, then continue in a fresh
 * session) and Clear (a fresh session now). `busy` disables both while the
 * agent works.
 */
export function openContextMenu(anchor, { busy = false, onCompact, onClear, confirmClear = false }) {
  if (menu) { closeMenu(); return; }
  menuAnchor = anchor;
  menu = element('div', 'project-menu context-menu');
  menu.setAttribute('role', 'menu');
  const item = (title, detail, action, confirm = null) => {
    const button = element('button', 'project-menu-item');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.disabled = busy;
    const copy = element('span', 'project-menu-copy');
    copy.append(element('strong', '', title), element('small', '', detail));
    button.append(copy);
    button.addEventListener('click', () => {
      // A second press confirms, for windows without a confirmation dialog.
      if (confirm && !button.classList.contains('is-confirming')) {
        button.classList.add('is-confirming');
        copy.replaceChildren(element('strong', '', confirm[0]), element('small', '', confirm[1]));
        return;
      }
      closeMenu(); action();
    });
    menu.append(button);
  };
  if (busy) menu.append(element('p', 'project-menu-label', 'Available when the agent finishes'));
  item('Compact context', 'Summarise the chat so far, then continue in a fresh session', onCompact);
  item('Clear context', 'Start a fresh session; messages stay here', onClear, confirmClear ? ['Click again to clear', 'The agent won\u2019t remember this chat'] : null);
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect(), box = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(rect.right - box.width, innerWidth - box.width - 8))}px`;
  menu.style.top = `${rect.top - box.height - 8 >= 8 ? rect.top - box.height - 8 : rect.bottom + 8}px`;
  menu.querySelector('button:not(:disabled)')?.focus();
  document.addEventListener('pointerdown', outside, true);
  menu.addEventListener('keydown', event => { if (event.key === 'Escape') { closeMenu(); anchor.focus(); } });
}
