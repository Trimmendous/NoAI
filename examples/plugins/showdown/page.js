// Showdown: every prompt goes to every contender (an agent + model) as its own
// chat run, a few at a time. Replies come back through chat.finished, then
// chats.get gives the text and tokens. You pick the best reply per prompt;
// the scoreboard tallies wins, time, tokens and failures.
const $ = selector => document.querySelector(selector);
const make = (tag, className = '', text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const compact = value => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
const seconds = ms => ms == null ? '—' : `${(ms / 1000).toFixed(1)}s`;
const MAX_REPLY = 4000; // characters kept per reply in saved showdowns
const HISTORY = 10;

let agents = [];
let contenders = []; // [{ harness, model }]
let current = null;  // the showdown on screen
let stopping = false;
const waiting = new Map(); // chatId -> resolve
const finishedEarly = new Map(); // chatId -> event (finished before we started waiting)

const labelOf = contender => {
  const agent = agents.find(item => item.id === contender.harness);
  const model = agent?.models.find(item => item.id === contender.model);
  return `${agent?.label || contender.harness} · ${model?.label || contender.model || 'default model'}`;
};

// ---- Setup ---------------------------------------------------------------
function renderContenders() {
  const list = $('#contenders');
  list.replaceChildren();
  contenders.forEach((contender, index) => {
    const row = make('div', 'row');
    const agent = make('select');
    agent.setAttribute('aria-label', 'Agent');
    for (const item of agents) agent.append(new Option(item.label, item.id));
    agent.value = contender.harness;
    const model = make('select');
    model.setAttribute('aria-label', 'Model');
    const fill = () => {
      const found = agents.find(item => item.id === agent.value);
      model.replaceChildren(new Option('Agent default', ''), ...(found?.models || []).map(item => new Option(item.label, item.id)));
      model.value = contender.model;
    };
    fill();
    agent.addEventListener('change', () => { contender.harness = agent.value; contender.model = ''; fill(); });
    model.addEventListener('change', () => { contender.model = model.value; });
    const remove = make('button', 'x', '×');
    remove.setAttribute('aria-label', 'Remove contender');
    remove.addEventListener('click', () => { contenders.splice(index, 1); renderContenders(); });
    row.append(make('span', 'muted', `#${index + 1}`), agent, model, remove);
    list.append(row);
  });
  if (!contenders.length) list.append(make('p', 'muted', 'Add at least two contenders.'));
  updateCount();
}

const prompts = () => $('#prompts').value.split(/^\s*---\s*$/m).map(text => text.trim()).filter(Boolean);
function updateCount() {
  const count = prompts().length;
  $('#count').textContent = count ? `${count} prompt${count === 1 ? '' : 's'} × ${contenders.length} contender${contenders.length === 1 ? '' : 's'} = ${count * contenders.length} runs.` : '';
}

async function loadAgents() {
  try { agents = await noai.agents.list(); }
  catch (error) { $('#agents-note').textContent = `Could not list your agents: ${error.message || error}`; agents = []; }
  $('#all-agent').replaceChildren(...agents.map(item => new Option(`${item.label} (${item.models.length})`, item.id)));
  $('#agents-note').textContent = agents.length ? '' : 'No agents found. Install an agent CLI, then come back.';
  if (!contenders.length && agents.length) {
    // Start with the first model of up to two agents.
    contenders = agents.slice(0, 2).map(item => ({ harness: item.id, model: item.models[0]?.id || '' }));
  }
  renderContenders();
}

// ---- Running -------------------------------------------------------------
noai.on('chat.finished', event => {
  const resolve = waiting.get(event.chatId);
  if (resolve) { waiting.delete(event.chatId); resolve(event); }
  else finishedEarly.set(event.chatId, event);
});

function finished(chatId) {
  if (finishedEarly.has(chatId)) { const event = finishedEarly.get(chatId); finishedEarly.delete(chatId); return Promise.resolve(event); }
  return new Promise(resolve => waiting.set(chatId, resolve));
}

async function runOne(job) {
  const started = performance.now();
  try {
    const { chatId } = await noai.chats.send({ prompt: job.prompt, harness: job.contender.harness, model: job.contender.model || undefined, title: `Showdown · ${labelOf(job.contender)}` });
    job.chatId = chatId;
    const end = await finished(chatId);
    job.ms = Math.round(performance.now() - started);
    const chat = await noai.chats.get(chatId);
    const reply = [...chat.messages].reverse().find(message => message.role === 'assistant');
    job.text = (reply?.content || '').slice(0, MAX_REPLY);
    job.truncated = (reply?.content || '').length > MAX_REPLY;
    job.tokens = reply?.tokens || null;
    job.error = end.error || (reply?.status === 'error' ? 'The run ended with an error.' : '');
  } catch (error) {
    job.ms = Math.round(performance.now() - started);
    job.error = String(error.message || error);
  }
  job.done = true;
}

async function start() {
  const list = prompts();
  if (contenders.length < 2) { $('#status').textContent = 'Add at least two contenders.'; return; }
  if (!list.length) { $('#status').textContent = 'Write at least one prompt.'; return; }
  current = {
    id: Date.now().toString(36), at: Date.now(), cleanup: $('#cleanup').checked,
    contenders: contenders.map(item => ({ ...item, label: labelOf(item) })), prompts: list, best: {},
    jobs: list.flatMap((prompt, p) => contenders.map((contender, c) => ({ p, c, prompt, contender, done: false }))),
  };
  stopping = false;
  $('#run').disabled = true; $('#stop').hidden = false; $('#stop').disabled = false; $('#progress').hidden = false;
  $('#results').hidden = false;
  render();
  const queue = [...current.jobs];
  const limit = Math.max(1, Math.min(8, Number($('#parallel').value) || 3));
  const worker = async () => {
    while (queue.length && !stopping) {
      const job = queue.shift();
      await runOne(job);
      render();
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  for (const job of queue) { job.done = true; job.error = 'Not run (stopped).'; }
  if (current.cleanup) {
    for (const job of current.jobs) if (job.chatId) { try { await noai.chats.remove(job.chatId); } catch { /* still working or gone */ } }
  }
  $('#run').disabled = false; $('#stop').hidden = true;
  render();
  await save();
}

// ---- Results -------------------------------------------------------------
function scores(showdown) {
  return showdown.contenders.map((contender, c) => {
    const jobs = showdown.jobs.filter(job => job.c === c && job.done);
    const ok = jobs.filter(job => !job.error);
    const avg = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
    return {
      label: contender.label,
      wins: Object.values(showdown.best).filter(winner => winner === c).length,
      runs: jobs.length, failed: jobs.length - ok.length,
      time: avg(ok.map(job => job.ms)),
      input: avg(ok.filter(job => job.tokens).map(job => job.tokens.input)),
      output: avg(ok.filter(job => job.tokens).map(job => job.tokens.output)),
      length: avg(ok.map(job => job.text.length)),
    };
  });
}

function render() {
  const showdown = current;
  if (!showdown) return;
  const done = showdown.jobs.filter(job => job.done).length;
  $('#progress span').style.width = `${done / showdown.jobs.length * 100}%`;
  $('#status').textContent = done < showdown.jobs.length ? `${done} of ${showdown.jobs.length} runs finished…` : `Done: ${showdown.jobs.length} runs.${showdown.cleanup ? ' Its chats were removed.' : ''}`;

  const table = make('table');
  const head = make('tr');
  for (const [label, numeric] of [['Contender'], ['Wins', 1], ['Avg time', 1], ['Avg tokens in', 1], ['Avg tokens out', 1], ['Avg length', 1], ['Failed', 1]]) head.append(make('th', numeric ? 'n' : '', label));
  table.append(head);
  const rows = scores(showdown);
  const fastest = Math.min(...rows.map(row => row.time ?? Infinity));
  for (const row of [...rows].sort((a, b) => b.wins - a.wins || (a.time ?? 1e12) - (b.time ?? 1e12))) {
    const tr = make('tr');
    tr.append(make('td', '', row.label), make('td', 'n', String(row.wins)), make('td', 'n', `${seconds(row.time)}${row.time === fastest ? ' ⚡' : ''}`),
      make('td', 'n', row.input == null ? '—' : compact(row.input)), make('td', 'n', row.output == null ? '—' : compact(row.output)),
      make('td', 'n', row.length == null ? '—' : `${compact(row.length)} chars`), make('td', 'n', `${row.failed} / ${row.runs}`));
    table.append(tr);
  }
  $('#scoreboard').replaceChildren(table);

  const container = $('#prompt-results');
  container.replaceChildren();
  showdown.prompts.forEach((prompt, p) => {
    const block = make('div', 'card prompt');
    block.append(make('h3', '', `${p + 1}. ${prompt}`));
    const grid = make('div', 'replies');
    showdown.jobs.filter(job => job.p === p).forEach(job => {
      const card = make('div', `reply${showdown.best[p] === job.c ? ' best' : ''}`);
      const header = make('header');
      header.append(make('span', '', showdown.contenders[job.c].label));
      if (job.done && !job.error) {
        const pick = make('button', showdown.best[p] === job.c ? 'primary' : '', showdown.best[p] === job.c ? 'Best ★' : 'Pick best');
        pick.addEventListener('click', () => { showdown.best[p] = showdown.best[p] === job.c ? undefined : job.c; render(); void save(); });
        header.append(pick);
      }
      card.append(header);
      if (!job.done) card.append(make('div', 'muted', 'Working…'));
      else if (job.error) card.append(make('div', 'text error', job.error));
      else card.append(make('div', 'text', `${job.text}${job.truncated ? '\n…' : ''}` || '(empty reply)'));
      const facts = make('div', 'facts');
      if (job.done) {
        facts.append(make('span', '', seconds(job.ms)));
        if (job.tokens) facts.append(make('span', '', `${compact(job.tokens.input)} in · ${compact(job.tokens.output)} out`));
        if (!job.error) facts.append(make('span', '', `${compact(job.text.length)} chars`));
      }
      card.append(facts);
      grid.append(card);
    });
    block.append(grid);
    container.append(block);
  });
}

function csv(showdown) {
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const lines = [['prompt', 'contender', 'best', 'seconds', 'tokens_in', 'tokens_out', 'chars', 'error', 'reply'].join(',')];
  for (const job of showdown.jobs) {
    lines.push([quote(job.prompt), quote(showdown.contenders[job.c].label), showdown.best[job.p] === job.c ? 'yes' : '', job.ms == null ? '' : (job.ms / 1000).toFixed(2), job.tokens?.input ?? '', job.tokens?.output ?? '', job.text?.length ?? '', quote(job.error), quote(job.text)].join(','));
  }
  return lines.join('\n');
}

// ---- History -------------------------------------------------------------
async function save() {
  if (!current) return;
  const stored = (await noai.storage.get('history')) || [];
  const slim = { ...current, jobs: current.jobs.map(({ p, c, prompt, ms, text, truncated, tokens, error, done }) => ({ p, c, prompt, ms, text, truncated, tokens, error, done })) };
  const next = [slim, ...stored.filter(item => item.id !== slim.id)].slice(0, HISTORY);
  // Storage is small: drop the oldest until it fits.
  while (next.length > 1 && JSON.stringify(next).length > 240000) next.pop();
  await noai.storage.set('history', next);
}

async function renderHistory() {
  const list = $('#history-list');
  const stored = (await noai.storage.get('history')) || [];
  list.replaceChildren();
  if (!stored.length) { list.append(make('p', 'muted', 'No showdowns yet.')); return; }
  for (const item of stored) {
    const row = make('div', 'row');
    const open = make('button', '', 'Open');
    open.addEventListener('click', () => { current = item; show('new'); $('#results').hidden = false; $('#progress').hidden = false; render(); });
    row.append(open, make('span', '', `${new Date(item.at).toLocaleString()} · ${item.prompts.length} prompt${item.prompts.length === 1 ? '' : 's'} · ${item.contenders.map(contender => contender.label).join(' vs ')}`));
    list.append(row);
  }
}

function show(tab) {
  $('#tab-new').setAttribute('aria-pressed', String(tab === 'new'));
  $('#tab-history').setAttribute('aria-pressed', String(tab === 'history'));
  $('#setup').hidden = tab !== 'new';
  $('#results').hidden = tab !== 'new' || !current;
  $('#history').hidden = tab !== 'history';
  if (tab === 'history') void renderHistory();
}

// ---- Wiring --------------------------------------------------------------
$('#add').addEventListener('click', () => { const first = agents[0]; if (first) { contenders.push({ harness: first.id, model: first.models[0]?.id || '' }); renderContenders(); } });
$('#add-all').addEventListener('click', () => {
  const agent = agents.find(item => item.id === $('#all-agent').value);
  if (!agent) return;
  const models = agent.models.length ? agent.models : [{ id: '' }];
  for (const model of models) if (!contenders.some(item => item.harness === agent.id && item.model === model.id)) contenders.push({ harness: agent.id, model: model.id });
  renderContenders();
});
$('#prompts').addEventListener('input', updateCount);
$('#run').addEventListener('click', () => void start());
$('#stop').addEventListener('click', () => { stopping = true; $('#stop').disabled = true; $('#status').textContent = 'Stopping after the runs already going…'; });
$('#csv').addEventListener('click', () => { const area = $('#csv-text'); area.hidden = !area.hidden; if (!area.hidden && current) { area.value = csv(current); area.select(); } });
$('#tab-new').addEventListener('click', () => show('new'));
$('#tab-history').addEventListener('click', () => show('history'));
void loadAgents();
