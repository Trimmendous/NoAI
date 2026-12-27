import { hostedLine, makersLine } from '../core/model-vendor.js';
import { element } from './dom.js';
import { agentTile } from './ui.js';

// The details card on the Models tab: what the Flocks and Graph views open
// beside the bird or node you select. Styled in flocks.css (.flock-details).

const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** Puts the card beside `node` when there's room (right first, then left); below the picture on small windows. */
export function placeModelCard(stage, details, node) {
  if (matchMedia('(max-width: 640px)').matches) { details.classList.add('is-docked'); return; }
  details.classList.remove('is-docked');
  const box = stage.getBoundingClientRect(), target = node.getBoundingClientRect();
  const width = Math.min(320, box.width - 24), height = details.offsetHeight || 260;
  let left = target.right - box.left + 18;
  if (left + width > box.width - 12) left = target.left - box.left - width - 18;
  left = Math.max(12, Math.min(left, box.width - width - 12));
  const top = Math.max(12, Math.min(target.top - box.top + target.height / 2 - height / 2, box.height - height - 12));
  details.style.setProperty('left', `${left}px`);
  details.style.setProperty('top', `${top}px`);
}

/**
 * The card's contents for one model, or for the agent itself (`leader`).
 * `onPick(model)` opens a model from the agent's list; `onClose` closes the card.
 */
export function describeModel({ agent, models, model, leader }, { onClose, onPick, onChat = null, closeLabel = 'Close' }) {
  const close = element('button', 'flock-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', closeLabel);
  close.addEventListener('click', event => { event.stopPropagation(); onClose(); });
  const total = models.reduce((sum, item) => sum + (item.used || 0), 0);
  const head = (title, subtitle) => {
    const top = element('div', 'flock-card-head');
    const copy = element('div', 'flock-card-title');
    copy.append(element('strong', '', title), element('span', '', subtitle));
    top.append(agentTile(agent.id, agent.label), copy, close);
    return top;
  };
  const meter = (share, label) => {
    const wrap = element('div', 'flock-share');
    const bar = element('span', 'flock-share-bar'), fill = element('span');
    fill.style.setProperty('width', `${Math.max(share > 0 ? 2 : 0, share * 100)}%`);
    bar.append(fill);
    wrap.append(bar, element('small', '', label));
    return wrap;
  };
  const stat = (value, label) => { const node = element('div', 'flock-stat'); node.append(element('strong', '', value), element('span', '', label)); return node; };

  if (leader) {
    const used = models.filter(item => item.used).length;
    const list = element('div', 'flock-model-list');
    for (const item of [...models].sort((a, b) => (b.used || 0) - (a.used || 0)).slice(0, 6)) {
      const entry = element('button', 'flock-model-item');
      entry.type = 'button';
      const share = total ? (item.used || 0) / total : 0;
      const name = element('span', 'flock-model-name', item.label || item.id);
      const bar = element('span', 'flock-share-bar'), fill = element('span');
      fill.style.setProperty('width', `${share * 100}%`);
      bar.append(fill);
      entry.append(name, bar, element('small', '', item.used ? compact(item.used) : '—'));
      entry.addEventListener('click', event => {
        event.stopPropagation();
        onPick(item);
      });
      list.append(entry);
    }
    const facts = [agent.version ? `Version ${agent.version}` : '', agent.path].filter(Boolean).join(' · ');
    return [
      head(agent.label, `${models.length} model${models.length === 1 ? '' : 's'} · ${used} used lately${makersLine(agent, models) ? ` · ${makersLine(agent, models)}` : ''}`),
      stat(total ? compact(total) : '0', 'tokens in the last 30 days'),
      list,
      ...(facts ? [element('p', 'flock-facts', facts)] : []),
    ];
  }

  const from = { agent: `Listed by ${agent.label}`, saved: `Last listed by ${agent.label} (it couldn’t list models just now)`, settings: `From your ${agent.label} settings`, history: 'Seen in your history', noai: 'Added by you in Noai' }[model.source] || 'Source not reported';
  const ranked = [...models].sort((a, b) => (b.used || 0) - (a.used || 0));
  const rank = ranked.findIndex(item => item.id === model.id) + 1;
  const share = total ? (model.used || 0) / total : 0;
  const id = element('div', 'flock-id');
  const code = element('code', '', model.id);
  const copy = element('button', 'text-button', 'Copy');
  copy.type = 'button';
  copy.addEventListener('click', async event => {
    event.stopPropagation();
    try { await navigator.clipboard.writeText(model.id); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); }
    catch { copy.textContent = 'Select to copy'; }
  });
  id.append(code, copy);
  const actions = element('div', 'flock-actions');
  if (onChat) {
    const chat = element('button', 'primary-button', 'Chat with this model');
    chat.type = 'button';
    chat.addEventListener('click', event => { event.stopPropagation(); onChat(agent.id, model.id); });
    actions.append(chat);
  }
  const pills = element('div', 'flock-pills');
  pills.append(element('span', `flock-pill${model.used ? ' is-active' : ''}`, model.used ? 'Used lately' : 'Not used lately'), element('span', 'flock-pill', from));
  if (hostedLine(agent, model)) pills.append(element('span', 'flock-pill', hostedLine(agent, model)));
  return [
    head(model.label || model.id, agent.label),
    pills,
    stat(model.used ? compact(model.used) : '0', 'tokens in the last 30 days'),
    meter(share, model.used ? `${Math.round(share * 100)}% of ${agent.label}'s usage · ${rank === 1 ? 'most used' : `#${rank}`} of ${models.length}` : `None of ${agent.label}'s usage lately`),
    id,
    ...(actions.childElementCount ? [actions] : []),
  ];
}
