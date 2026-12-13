import { element, basename, timeLabel } from './dom.js';
import { buildProviderCards } from '../services/providers.js';
import { getHarness } from '../core/catalog.js';
import { countdown } from './jobs.js';
import { duration, windowPace } from './plans.js';
import { recordSamples, planPaces, firstLimit } from '../core/pace.js';
import { agentTile, group, icon, pill, row, tile } from './ui.js';

/** "Resets in 2h 5m" when soon, otherwise "Resets Tue 9:00 PM". */
function resetLabel(at) {
  if (at * 1000 - Date.now() > 36 * 3600000) return `Resets ${new Date(at * 1000).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
  return `Resets ${countdown(at).replace(/^In /, 'in ')}`;
}

// Connected agents get a panel with Activity-style rings for each usage window;
// everything else is one compact row in a grouped list.
/**
 * Go / Wait / Stop for one agent: a pill plus the button that flips it.
 * Wait ends on its own; Stop waits for you (or a run that succeeds).
 */
function gateControls(harness, gate, changeGate) {
  const light = gate?.light || 'go';
  const until = gate?.until ? new Date(gate.until * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
  const [text, tone] = light === 'stop' ? ['Stop', 'bad'] : light === 'wait' ? [until ? `Wait · until ${until}` : 'Wait', 'warn'] : ['Go', 'good'];
  const badge = pill(text, tone);
  badge.title = light === 'go' ? 'Jobs for this agent start as scheduled.' : gate.reason || '';
  const button = element('button', 'text-button gate-button', light === 'go' ? 'Stop jobs' : 'Go now');
  button.type = 'button';
  button.title = light === 'go' ? 'Hold this agent\u2019s scheduled jobs until you press Go. Chats still run.' : 'Let this agent\u2019s jobs start now.';
  button.addEventListener('click', () => changeGate(harness, light === 'go' ? 'stop' : 'go'));
  const wrap = element('span', 'gate-controls');
  wrap.append(badge, button);
  return wrap;
}

function gateNote(gate) {
  if (!gate || gate.light === 'go' || !gate.reason) return null;
  return element('p', 'gate-note', gate.light === 'wait' ? `Jobs are waiting: ${gate.reason}` : `Jobs are stopped: ${gate.reason}`);
}

/** The account's status pill, or a "Needs attention" button that opens its setup steps. */
function statusBadge(status, snapshot, label, openSetup) {
  if (!snapshot?.setup) return pill(status[0], status[1]);
  const button = element('button', 'ui-pill is-warn is-button', 'Needs attention');
  button.type = 'button';
  button.title = `Show what ${label} needs`;
  button.addEventListener('click', () => openSetup(label, snapshot.setup));
  return button;
}

/** One dot for connection plus Go / Wait / Stop: green, amber or red. */
function statusDot(status, light, gate) {
  const tone = light === 'stop' || status[1] === 'bad' ? 'bad' : light === 'wait' || status[1] === 'warn' ? 'warn' : status[1] === 'good' ? 'good' : 'muted';
  const jobs = light === 'stop' ? 'jobs stopped' : light === 'wait' ? 'jobs waiting' : light ? 'jobs go' : '';
  const dot = element('span', `account-dot is-${tone}`);
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', [status[0], jobs].filter(Boolean).join(' · '));
  dot.title = [status[0], jobs, gate?.reason].filter(Boolean).join(' · ');
  return dot;
}

let menusWired = false;
function closeMenus(except) {
  for (const open of document.querySelectorAll('.account-more.is-open')) {
    if (open === except) continue;
    open.classList.remove('is-open');
    open.querySelector('.account-more-button')?.setAttribute('aria-expanded', 'false');
  }
}

/** The ⋯ button and its small menu. */
function moreMenu(label, items) {
  if (!menusWired) {
    menusWired = true;
    document.addEventListener('click', event => { if (!event.target.closest?.('.account-more')) closeMenus(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenus(); });
  }
  const wrap = element('span', 'account-more');
  const button = element('button', 'account-more-button');
  button.type = 'button';
  button.setAttribute('aria-label', `More for ${label}`);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.append(icon('more'));
  const list = element('div', 'account-menu');
  list.setAttribute('role', 'menu');
  for (const item of items) {
    const entry = element('button', 'account-menu-item', item.label);
    entry.type = 'button';
    entry.setAttribute('role', 'menuitem');
    entry.addEventListener('click', () => { closeMenus(); item.run(); });
    list.append(entry);
  }
  button.addEventListener('click', () => {
    const open = !wrap.classList.contains('is-open');
    closeMenus(wrap);
    wrap.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
    if (open) list.querySelector('button')?.focus();
  });
  wrap.append(button, list);
  return wrap;
}

const amount = value => Math.round(value).toLocaleString();

/**
 * One bar per usage window: its name, how much is used (the bar fills up from
 * empty, like the Dashboard's plans), when it resets and, when the provider
 * reports the window's length, when it runs out at the current pace. Windows
 * that share a reset and a trailing " · kind" (Gemini's "model · requests today") sit under one heading instead.
 */
function usageBars(windows, detail, snapshot = null) {
  const paces = snapshot ? planPaces(snapshot, Date.now() / 1000) : [];
  const list = element('div', 'account-bars');
  if (!windows.length) { list.append(element('p', 'usage-empty', detail || 'Remaining quota is unavailable.')); return list; }
  const tail = label => (label.includes(' · ') ? label.slice(label.lastIndexOf(' · ') + 3) : null);
  const shared = tail(windows[0].label);
  const grouped = windows.length > 1 && shared && windows.every(item => tail(item.label) === shared && item.resetsAt === windows[0].resetsAt);
  if (grouped) {
    const heading = shared[0].toUpperCase() + shared.slice(1);
    list.append(element('p', 'account-bars-heading', windows[0].resetsAt ? `${heading} · ${resetLabel(windows[0].resetsAt).toLowerCase()}` : heading));
  }
  for (const window of windows) {
    const used = Number.isFinite(window.usedPercent) ? Math.max(0, Math.min(100, window.usedPercent)) : null;
    const hasCount = Number.isFinite(window.remaining) && Number.isFinite(window.limit);
    const number = used !== null ? `${Math.round(used)}% used`
      : hasCount ? `${amount(window.limit - window.remaining)} of ${amount(window.limit)} used`
        : Number.isFinite(window.remaining) ? `${amount(window.remaining)}${window.unit ? ` ${window.unit}` : ''} left` : 'Not reported';
    const item = element('div', `account-bar${used === null ? '' : used >= 100 ? ' is-empty' : used >= 90 ? ' is-bad' : used >= 75 ? ' is-low' : ''}`);
    const label = grouped ? window.label.slice(0, window.label.lastIndexOf(' · ')) : window.label;
    item.append(element('span', 'account-bar-label', label), element('span', 'account-bar-number', number));
    const smart = paces[windows.indexOf(window)];
    const pace = used !== null ? { ...windowPace(window, Date.now() / 1000), ...(smart ? { runsOutIn: smart.runsOutIn } : {}) } : null;
    if (used !== null) {
      const track = element('span', 'account-bar-track');
      track.setAttribute('role', 'meter');
      track.setAttribute('aria-label', `${window.label}: ${Math.round(used)}% used`);
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      track.setAttribute('aria-valuenow', String(Math.round(used)));
      const fill = element('i', '');
      fill.style.width = `${used}%`;
      track.append(fill);
      // How far through the window you are, as on the Dashboard.
      if (pace.elapsed !== null) {
        const mark = element('span', 'account-bar-time');
        mark.style.left = `${pace.elapsed * 100}%`;
        track.append(mark);
      }
      item.append(track);
    }
    const meta = [!grouped && window.resetsAt ? resetLabel(window.resetsAt) : '', pace?.runsOutIn != null ? `runs out in about ${duration(pace.runsOutIn)} at this pace` : ''].filter(Boolean).join(' · ');
    if (meta) item.append(element('span', `account-bar-meta${pace?.runsOutIn != null ? ' is-pace' : ''}`, meta[0].toUpperCase() + meta.slice(1)));
    if (window.resetsAt) item.title = `Resets ${new Date(window.resetsAt * 1000).toLocaleString()}`;
    list.append(item);
  }
  return list;
}

/** The "Account" button that opens how to check, change, configure or sign out. */
function accountButton(provider, snapshot, openAccount) {
  const button = element('button', 'text-button plan-button', 'Account');
  button.type = 'button';
  button.title = `Change, configure or sign out of ${provider.label}`;
  button.addEventListener('click', () => openAccount(provider, snapshot));
  return button;
}

export function renderAccounts(container, runtime, native, snapshots = [], manualPlans = {}, editPlan = () => {}, gates = {}, changeGate = () => {}, openSetup = () => {}, openAccount = () => {}, releases = new Map(), openRelease = () => {}, updateCli = () => {}, updatingClis = new Set()) {
  const fragment = document.createDocumentFragment();
  const panels = element('div', 'account-panels');
  const others = [];
  for (const provider of buildProviderCards(runtime)) {
    const snapshot = snapshots.find(item => item.id === provider.id);
    const ready = provider.harness && provider.installed;
    const available = snapshot?.status === 'available';
    const manual = manualPlans[provider.id];
    const plan = snapshot?.plan || (manual ? `${manual} · user set` : '');
    const status = !native ? ['Desktop required', 'muted'] : available ? ['Connected', 'good'] : snapshot?.status === 'stale' ? ['Stale data', 'warn'] : snapshot?.status === 'error' ? ['Check connection', 'bad'] : ready ? ['CLI detected', 'accent'] : ['Not connected', 'muted'];
    const planButton = element('button', 'text-button plan-button', 'Change name');
    planButton.type = 'button';
    planButton.addEventListener('click', () => editPlan(provider.id, provider.label));
    const gate = native && ready ? gateControls(provider.harness, gates[provider.harness], changeGate) : null;
    // Installed agents always get a card at the top, even when they report no limits.
    if (!available && !snapshot?.windows?.length && !(native && ready)) {
      const note = gateNote(gates[provider.harness]);
      const item = row({ leading: agentTile(provider.id, provider.label), title: provider.version ? `${provider.label} · ${provider.version}` : provider.label, subtitle: [plan || snapshot?.detail || (native ? (ready ? 'Installed · usage not reported by this agent' : 'Not installed on this computer') : 'Open the desktop app to check this account'), note?.textContent].filter(Boolean).join(' · '), trailing: [gate, statusBadge(status, snapshot, provider.label, openSetup), accountButton(provider, snapshot, openAccount), planButton] });
      item.classList.add('account-card');
      others.push(item);
      continue;
    }
    const card = element('article', 'account-card account-panel');
    const header = element('div', 'account-panel-header');
    const name = element('button', 'account-panel-name');
    name.type = 'button';
    name.title = `Change, configure or sign out of ${provider.label}`;
    name.addEventListener('click', () => openAccount(provider, snapshot));
    const title = element('h3', '', provider.label);
    if (provider.version) { const chip = element('span', 'account-version', provider.version); chip.title = `${provider.label} ${provider.version} is installed`; title.append(chip); }
    name.append(title, element('p', '', plan || ''));
    const light = gates[provider.harness]?.light || 'go';
    const menu = [
      { label: 'Account…', run: () => openAccount(provider, snapshot) },
      ...(native && ready ? [{ label: light === 'go' ? 'Stop jobs' : 'Go now', run: () => changeGate(provider.harness, light === 'go' ? 'stop' : 'go') }] : []),
      { label: 'Change name…', run: () => editPlan(provider.id, provider.label) },
    ];
    header.append(agentTile(provider.id, provider.label, 'is-large'), name, snapshot?.setup ? statusBadge(status, snapshot, provider.label, openSetup) : statusDot(status, native && ready ? light : null, gates[provider.harness]), moreMenu(provider.label, menu));
    card.append(header);
    const release = ready && releases.get(provider.harness);
    if (release) {
      const update = element('div', 'account-cli-update');
      const notes = element('button', 'text-button', 'Release notes');
      notes.type = 'button';
      notes.addEventListener('click', () => openRelease(provider, release));
      const actions = element('div', 'account-cli-update-actions');
      actions.append(notes);
      if (release.updateMethod) {
        const busy = updatingClis.has(provider.harness);
        const install = element('button', 'primary-button is-compact', busy ? 'Updating…' : 'Update CLI');
        install.type = 'button';
        install.disabled = busy;
        install.title = `Update ${provider.label} with ${release.updateMethod}`;
        install.addEventListener('click', () => void updateCli(provider, release));
        actions.append(install);
      }
      update.append(element('span', '', `CLI update available · v${release.version}`), actions);
      card.append(update);
    }
    const note = gateNote(gates[provider.harness]);
    if (note) card.append(note);
    if (snapshot) {
      recordSamples([snapshot]);
      const first = firstLimit(snapshot, planPaces(snapshot, Date.now() / 1000));
      if (first) card.append(element('p', 'account-first-limit', `At this pace your ${first.label.replace(/ limit$/i, '').toLowerCase()} limit runs out first, in about ${duration(first.runsOutIn)}.`));
    }
    card.append(usageBars(snapshot?.windows || [], snapshot?.detail, snapshot));
    const stale = snapshot?.status === 'stale' || (snapshot?.fetchedAt && Date.now() / 1000 - snapshot.fetchedAt > 600);
    if (stale) card.append(element('p', 'account-checked', `Checked ${timeLabel(snapshot.fetchedAt * 1000)}`));
    panels.append(card);
  }
  if (panels.childElementCount) fragment.append(panels);
  if (others.length) fragment.append(group(panels.childElementCount ? 'Other agents and services' : 'Agents and services', others));
  fragment.append(element('p', 'ui-footnote', native
    ? 'Noai reuses each CLI’s own sign-in. Quotas that a provider doesn’t report are never estimated. Go / Wait / Stop: when an agent hits a limit, its jobs wait for the reset (or stop if no reset time is given) instead of failing one after another.'
    : 'Browser preview · Open the Noai desktop app to detect your installed coding agents.'));
  container.replaceChildren(fragment);
}

export function renderActivity(container, workspace, liveActivities) {
  const entries = workspace.conversations.flatMap(conversation => conversation.messages.filter(message => message.role === 'user' || message.role === 'system').map(message => ({ id: message.id, text: message.content, at: message.createdAt, title: conversation.title, project: basename(conversation.projectPath), harness: conversation.harness, role: message.role })));
  entries.push(...liveActivities);
  entries.sort((a, b) => b.at.localeCompare(a.at));
  if (!entries.length) {
    const empty = element('div', 'scheduled-empty-state');
    empty.append(tile('chat', 'var(--tile-activity)', 'is-large'), element('h3', '', 'Nothing in motion yet'), element('p', '', 'Your prompts and agent activity will show up here.'));
    container.replaceChildren(empty);
    return;
  }
  // Group by day, newest first, like Notification Center.
  const days = new Map();
  for (const entry of entries.slice(0, 100)) {
    const date = new Date(entry.at);
    const today = new Date(); const yesterday = new Date(Date.now() - 86400000);
    const key = date.toDateString() === today.toDateString() ? 'Today' : date.toDateString() === yesterday.toDateString() ? 'Yesterday' : date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    if (!days.has(key)) days.set(key, []);
    const label = getHarness(entry.harness)?.label;
    const item = row({ leading: entry.role === 'system' ? tile('alert', 'var(--tile-settings)') : label ? agentTile(entry.harness, label) : tile('chat', 'var(--tile-activity)'), title: entry.title || 'Agent activity', subtitle: entry.text || '', trailing: [timeLabel(entry.at)] });
    item.classList.add('activity-row');
    days.get(key).push(item);
  }
  const fragment = document.createDocumentFragment();
  for (const [day, rows] of days) fragment.append(group(day, rows));
  container.replaceChildren(fragment);
}
