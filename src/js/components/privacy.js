// Settings › Privacy: what Noai keeps on this computer (with sizes), and the
// "erase everything" dialog. The copy about data and access is in index.html.
import { element } from './dom.js';
import { row } from './ui.js';

/** 0 → "Empty", 1536 → "1.5 KB", 5e9 → "4.7 GB". */
export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return 'Empty';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  const amount = value / 1024 ** power;
  return power === 0 ? `${value} byte${value === 1 ? '' : 's'}` : `${amount >= 10 ? Math.round(amount) : amount.toFixed(1)} ${units[power]}`;
}

/** Only the exact word unlocks Erase, so it can't happen by a stray Enter. */
export const eraseConfirmed = text => String(text || '').trim().toLowerCase() === 'erase';

export function initPrivacy({ native, footprint, erase, openFolder, toast }) {
  const $ = selector => document.querySelector(selector);
  const list = $('#privacy-footprint'), dialog = $('#erase-dialog'), typed = $('#erase-confirm-text'), ok = $('#erase-ok');
  const status = $('#privacy-status'), eraseStatus = $('#erase-status'), workspaces = $('#erase-workspaces');
  let latest = null, erasing = false;

  function render(data) {
    latest = data;
    const items = data?.items || [];
    if (!items.length) {
      list.replaceChildren(row({ title: 'Nothing yet', subtitle: 'Noai hasn’t saved anything on this computer.' }));
      return;
    }
    list.replaceChildren(...items.map(item => {
      const size = element('span', 'privacy-footprint-size', item.count ? `${item.count} folder${item.count === 1 ? '' : 's'} · ${formatBytes(item.bytes)}` : formatBytes(item.bytes));
      const node = row({ title: item.label, subtitle: item.path, trailing: [size] });
      node.querySelector('.ui-row-subtitle')?.classList.add('privacy-path');
      if (openFolder) {
        const show = element('button', 'text-button', 'Show');
        show.type = 'button';
        show.title = 'Show in your file manager';
        show.addEventListener('click', () => void openFolder(item.folder || item.path).catch(error => toast(`Could not open it: ${String(error)}`, 'error')));
        node.querySelector('.ui-row-trailing').append(show);
      }
      return node;
    }));
  }

  async function load() {
    if (!native) { list.replaceChildren(row({ title: 'Open the desktop app', subtitle: 'The list of what Noai keeps is only available there.' })); $('#privacy-erase').disabled = true; return; }
    try { render(await footprint()); }
    catch (error) { list.replaceChildren(row({ title: 'Could not check', subtitle: String(error) })); }
  }

  function open() {
    if (!native) return;
    const spaces = latest?.items?.find(item => item.id === 'workspaces');
    workspaces.checked = false;
    workspaces.closest('label').hidden = !spaces;
    if (spaces) $('#erase-workspaces-detail').textContent = `${spaces.count} folder${spaces.count === 1 ? '' : 's'} (${formatBytes(spaces.bytes)}) in ~/.noai where agents worked in chats without a project. They may hold files you want.`;
    typed.value = '';
    ok.disabled = true;
    eraseStatus.textContent = latest?.wakeHelper ? 'Your system will ask for your password to remove the wake helper.' : '';
    dialog.showModal();
    typed.focus();
  }

  typed.addEventListener('input', () => { ok.disabled = erasing || !eraseConfirmed(typed.value); });
  $('#privacy-erase').addEventListener('click', open);
  $('#erase-cancel').addEventListener('click', () => { if (!erasing) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (erasing) event.preventDefault(); });
  $('#erase-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (erasing || !eraseConfirmed(typed.value)) return;
    erasing = true;
    ok.disabled = true; $('#erase-cancel').disabled = true;
    eraseStatus.textContent = 'Erasing…';
    try {
      const report = await erase(workspaces.checked);
      // The window's own storage (theme, layout, recents) goes too.
      try { localStorage.clear(); sessionStorage.clear(); } catch { /* nothing kept */ }
      const problems = report?.problems || [];
      eraseStatus.textContent = problems.length
        ? `Erased, with ${problems.length} thing${problems.length === 1 ? '' : 's'} left: ${problems.join(' ')} Noai is quitting.`
        : 'Everything is erased. Noai is quitting…';
      status.textContent = eraseStatus.textContent;
    } catch (error) {
      erasing = false;
      $('#erase-cancel').disabled = false;
      ok.disabled = !eraseConfirmed(typed.value);
      eraseStatus.textContent = String(error).replace(/^Error: /, '');
    }
  });

  return { load };
}
