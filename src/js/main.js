import { createCliUpdateAlerts } from './core/cli-update-alerts.js';
import { checkCliReleases, updateInstalledCli, modelPrices } from './services/bridge.js';
import { initPageFind } from './components/page-find.js';
import { initSessions } from './components/sessions.js';
import { listLocalSessions, getLocalSession, findLocalSession, editScheduledTask, retryScheduledTask } from './services/bridge.js';
import { renderContextMeter, openContextMenu } from './components/context-meter.js';
import { RETRY_NOTICE, waitKind, WAIT_TEXT, clockTime } from './core/waits.js';
import { chatStats, chatStatsLabel } from './core/chat-stats.js';
import { initChatTree } from './components/chat-tree.js';
import { attachScrollJump } from './components/scroll-jump.js';
import { initHandoffs } from './components/handoffs.js';
import { handoffPrompt, chatDigest, addLink, newGroupId } from './core/chat-tree.js';
import { initLimitHistory } from './components/limit-history.js';
import { limitHistory, limitTracking, setLimitTracking } from './core/limit-history.js';
import { compactionIssue, extendChain, foldRecords } from './core/session-chain.js';
import { autoGrow, fitTextarea } from './components/autogrow.js';
import { initInsights } from './components/insights.js';
import { checkForUpdate, installUpdate, listReleases, notifyUser, notificationState, openNotificationSettings, listenNotificationClicks, respondApproval, printPage, privacyFootprint, eraseNoaiData, openWorkingDirectory as revealFolder } from './services/bridge.js';
import { initPrivacy } from './components/privacy.js';
import { initChatList } from './components/chat-list.js';
import { initActivityMetrics } from './components/activity-metrics.js';
import { createStore, createInitialWorkspace, createConversation, createMessage, PART_LIMIT } from './core/state.js';
import { getHarness, preferredHarness, harnessOptionLabel, setHarnesses, pickableHarnesses } from './core/catalog.js';
import { initTheme, normalizeHex, themeOwnsAccent } from './core/theme.js';
import { initAccentPicker } from './components/accent-picker.js';
import { isNative, runtimeStatus, chooseProject, startRun, cancelRun, listenRunEvents, providerUsage, resumeJobs, cancelResumeJob, retryResumeJob, setBackgroundMode, harnessModels, ensureProject, listScheduledTasks, createScheduledTask, cancelScheduledTask, getScheduledTaskRuns, listenScheduledTasks, connectEvents, activeRuns, activityMetrics, getRateGates, setRateGate, getCustomLimits, setCustomLimits, resetCustomLimit, agentCommands } from './services/bridge.js';
import { loadInitialWorkspace, createWorkspacePersistence } from './services/workspace.js';
import { basename, element, toast } from './components/dom.js';
import { createMessageRenderer, enableRunButtons, setApprovalHandler, setRetryHandler } from './components/messages.js';
import { renderAccounts } from './components/panels.js';
import { initCustomLimits } from './components/custom-limits.js';
import { initOffHours, weekFrom } from './components/off-hours.js';
import { initSlashCommands } from './components/slash-commands.js';
import { buildProviderCards } from './services/providers.js';
import { countdown } from './components/jobs.js';
import { initScheduledTasks } from './components/scheduled-tasks.js';
import { initDigest } from './components/digest.js';
import { initModels } from './components/models.js';
import { getDigest, setDigest, runDigestNow, openWebLink, pauseScheduledTask, resumeScheduledTask, getJobInstructions, setJobInstructions, getWakeStatus, setWakeForJobs } from './services/bridge.js';
import { initMatrixRain } from './components/matrix-rain.js';
import { initWorkspace } from './components/workspace.js';
import { initPluginHost } from './plugins/host.js';
import { initSettingsSearch } from './components/settings-search.js';
import { initPalette } from './components/palette.js';
import { initPlans } from './components/plans.js';
import { createJobSeen } from './core/job-seen.js';
import { relativeTime } from './components/ui.js';
import { createSplash } from './components/splash.js';
import { setSummaryReader } from './components/summary.js';
import { initHelp, sectionForView, HELP_SECTIONS } from './components/help.js';
import { getAutomation, setAutomation, readSummary, openSummaryWindow } from './services/bridge.js';
/** Activity metrics with each chat's cleared or compacted parts counted as one session. */
// One fetch serves everything that asks within a few seconds (the Dashboard
// charts and the limit history both want it): it's every record, megabytes of JSON.
let metricsCache = null;
async function chatMetrics() {
  if (!metricsCache || Date.now() - metricsCache.at > 20000) metricsCache = { at: Date.now(), promise: loadChatMetrics() };
  const { promise } = metricsCache;
  try { return await promise; } catch (error) { if (metricsCache?.promise === promise) metricsCache = null; throw error; }
}
async function loadChatMetrics() {
  const data = await activityMetrics();
  return { ...data, records: foldRecords(data?.records || [], store.getState().conversations) };
}
setSummaryReader(readSummary, isNative() ? (dirs, title) => openSummaryWindow(dirs, title).catch(error => toast(String(error.message || error), 'error')) : null);
import { setPluginThemes } from './core/theme.js';
import { normalizeMetrics, summarizeMetrics, outcomeTotals } from './core/metrics.js';
import { loadPrices, knownPrices } from './core/pricing.js';
import { listPlugins, setPluginEnabled, createExamplePlugin, installBundledPlugin, openPluginsFolder, deletePlugin } from './services/bridge.js';
import { openChatWindow, focusChatWindow, closeChatWindow, listenChatWindows, sendToChatWindow } from './services/bridge.js';
import { CHANGELOG, VERSION } from './core/changelog.js';
import { applyAccessibility, readAccessibility, ACCESSIBILITY_DEFAULTS } from './core/accessibility.js';
import { setLinkHandler, renderMarkdown } from './components/markdown.js';
import { initCommandRunner } from './components/command-runner.js';
import { canRunCommands, runCommand, typeIntoCommand, stopCommand, listenCommands } from './services/bridge.js';
import { initTour } from './components/tour.js';
import { createDemoBridge } from './core/tour-demo.js';
import { getTour, setTour, setDemoBridge, demoActive } from './services/bridge.js';
setLinkHandler(url => openWebLink(url).catch(error => toast(String(error.message || error), 'error')));
import { addPart, recoverJobMessage } from './core/recovery.js';

const $ = (selector) => document.querySelector(selector);
initPageFind($('.main-content'));
const native = isNative();
const renderMessages = createMessageRenderer($('#messages'));
let workspace = null; // chat tabs and split panes; set up once the app has loaded
let chatList = null; // Recents in the sidebar and the All chats page
let plans = null; // Dashboard › Your plans (live limit countdowns)
let pluginHost = null; // plugins (pages, commands, themes, agents); set up once the app has loaded
// Chats torn off into their own windows, and what each was last sent.
const detachedChats = new Map();
const runs = new Map();
let runtime = { harnesses: [], platform: native ? 'desktop' : 'browser' };
let view = 'home';
const cliReleases = new Map();
const updatingClis = new Set();
const cliUpdateAlerts = createCliUpdateAlerts();
const CLI_CHECK_INTERVAL = 30 * 60 * 1000;
let lastCliCheck = 0;
let checkingCliReleases = false;
const viewScroll = new Map();
let draft = '';
let defaultHarness = '';
let defaultModel = '';
let defaultBypassPermissions = false;
let renderedConversation;
let lastLook = '';
let modelSignature = '';
let editAction;
let persistenceAvailable = true;
let usage = [];
let gates = {};
// Limits you set per agent (Accounts › ⋯ › Set limits), with their usage now.
let customLimits = {};
let jobs = [];
let checkingUsage = false;
let checkingJobs = false;
let preparingRun = false;
let lastUsageCheck = 0;
const modelCatalog = new Map();
const loadingModels = new Set();
const splash = createSplash();
splash.step(0.12, 'Opening your workspace…', { until: 0.3 });
let initial;
try { initial = await loadInitialWorkspace(); }
catch (error) {
  initial = createInitialWorkspace();
  persistenceAvailable = false;
  toast(`Saved data could not be opened. It will not be overwritten. ${error.message}`, 'error');
}
const store = createStore(initial);
splash.step(0.35, 'Getting things ready…');
const theme = initTheme(initial.preferences);
const accentPicker = initAccentPicker({
  container: $('#accent-picker'), swatch: $('.palette-custom'),
  preview: customAccent => theme.update({ ...store.getState().preferences, palette: 'custom', customAccent }),
  save: customAccent => savePreferences({ palette: 'custom', customAccent }),
});
initMatrixRain($('#matrix-rain'));
const persistence = createWorkspacePersistence({ onError: () => toast('Changes could not be saved. Keep Noai open and try again.', 'error') });
// Jobs with a result you haven't opened yet: a dot on Jobs in the sidebar.
const jobSeen = createJobSeen();
function updateJobsBadge(tasks) {
  if (demoActive()) return; // the tour's sample jobs never touch what you've seen
  jobSeen.sync(tasks);
  const count = jobSeen.unseen(tasks).length;
  const button = $('.nav-item[data-view="jobs"]');
  button.querySelector('.jobs-unseen-dot').hidden = !count;
  if (count) button.setAttribute('aria-label', `Jobs, ${count} new result${count === 1 ? '' : 's'}`);
  else button.removeAttribute('aria-label');
  button.title = count ? `${count} job${count === 1 ? ' has a' : 's have'} new result${count === 1 ? '' : 's'}` : '';
}
const scheduledTasks = initScheduledTasks({
  seen: { ...jobSeen, sync: tasks => { if (!demoActive()) jobSeen.sync(tasks); }, isUnseen: task => !demoActive() && jobSeen.isUnseen(task), unseen: tasks => demoActive() ? [] : jobSeen.unseen(tasks), markSeen: task => !demoActive() && jobSeen.markSeen(task), markAll: tasks => !demoActive() && jobSeen.markAll(tasks) }, onTasks: updateJobsBadge,
  findSession: findLocalSession,
  onInsight: task => openInsights({ kind: 'job', id: task.id, title: task.title }),
  navigate: setView, list: listScheduledTasks, create: createScheduledTask, edit: editScheduledTask, retry: retryScheduledTask, cancel: cancelScheduledTask, pause: pauseScheduledTask, resume: resumeScheduledTask,
  getRuns: getScheduledTaskRuns, getResumeJobs: resumeJobs, fetchMetrics: chatMetrics, getModels: harnessModels, ensureProject, native, toast,
  getProjectPath: () => store.getState().projectPath,
  getAutoResume: () => store.getState().preferences.autoResume,
  getCustomModels: () => store.getState().preferences.customModels || {},
  getRuntime: () => runtime,
});

// "Chat with this model" from the Models page: a new chat preset to that agent and model.
function chatWithModel(harness, model) {
  newChat();
  defaultHarness = harness;
  defaultModel = model;
  modelSignature = '';
  render();
  $('#prompt-input').focus();
}
const modelsPanel = initModels({ getRuntime: () => runtime, getModels: harnessModels, getCustomModels: () => store.getState().preferences.customModels || {}, fetchMetrics: chatMetrics, native, onChat: (harness, model) => chatWithModel(harness, model) });
const digestPanel = initDigest({
  get: getDigest, set: setDigest, runNow: runDigestNow, getModels: harnessModels, native, toast,
  getRuntime: () => runtime, fetchMetrics: chatMetrics, fetchJobRuns: loadJobRuns,
  // Digests you haven't opened: a dot on Digest in the sidebar, like Jobs.
  onUnread: count => {
    const button = document.querySelector('.nav-item[data-view="digest"]');
    button.querySelector('.digest-unread-dot').hidden = !count;
    if (count) button.setAttribute('aria-label', `Digest, ${count} unread`); else button.removeAttribute('aria-label');
  },
  getCustomModels: () => store.getState().preferences.customModels || {},
});

/** Every job run's metadata (no transcripts), for the Dashboard and Insights. */
async function loadJobRuns() {
  const tasks=await listScheduledTasks(), results=[];
  // Bound IPC concurrency and retain only metadata, not private transcripts.
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(3,tasks.length)},async()=>{
    while(cursor<tasks.length){const task=tasks[cursor++];for(const run of await getScheduledTaskRuns(task.id)) {
      results.push({runId:run.runId,taskId:task.id,title:task.title,startedAt:run.startedAt,finishedAt:run.finishedAt,harness:run.harness || task.harness,
        model:[...(run.events || [])].reverse().find(event=>event.model)?.model || run.model || task.model,
        sessionIds:[...new Set((run.events || []).map(event=>event.resumeId).filter(Boolean))],
        agentMessages:(run.events || []).filter(event=>event.type==='text' && event.text?.trim()).length,
        status:run.status==='needs_attention' && run.events?.at(-1)?.type==='error'?'failed':run.status});
    }}
  }));
  return results;
}
const metricsPanel = initActivityMetrics({fetchMetrics:chatMetrics, native, fetchJobRuns:loadJobRuns, fetchPrices:modelPrices, getUsage:() => usage,
  // The Dashboard's one period and agent filter drive Usage history too.
  onFilters:({ since, until, harness }) => limitHistoryPanel?.configure({ since, until, harness })});
let metricsTimer;
// Insights: a metrics report for a time frame, a session or a job.
const insights = initInsights({
  fetchMetrics: chatMetrics, fetchSessions: listLocalSessions, fetchJobRuns: loadJobRuns, toast, print: printPage,
  openSession: id => { history.pushState({ sessionId: id }, '', `#session=${encodeURIComponent(id)}`); void sessionsPanel.route(); },
  openJob: id => void scheduledTasks.openJob(id),
});
function openInsights(scope) { setView('insight'); void insights.open(scope); }
$('#insight-generate').addEventListener('click', () => openInsights({ kind: 'all' }));
const sessionsPanel = initSessions({onInsight: session => openInsights({ kind: 'session', id: session.id, title: session.title || 'Untitled session' }), list:listLocalSessions, detail:getLocalSession, fetchMetrics:chatMetrics, getConversations:() => store.getState().conversations, navigate:setView, native});

function active() {
  const state = store.getState();
  return state.conversations.find(item => item.id === state.activeConversationId);
}
/** A chat's live state: 'needs-you' (an approval or a usage-limit wait), 'working', or null. */
function chatState(conversationId) {
  const run = running(conversationId);
  if (!run) return null;
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  const reply = conversation?.messages.find(message => message.id === run.messageId);
  const asking = reply?.parts?.some(part => part.kind === 'approval' && !part.answer);
  return asking || run.waiting ? 'needs-you' : 'working';
}
function running(conversationId = active()?.id) {
  return [...runs.values()].find(run => run.conversationId === conversationId);
}
function updateConversation(id, transform) {
  store.setState(state => ({ ...state, conversations: state.conversations.map(item => item.id === id ? transform(item) : item) }));
}
/** A folder's display name; Noai's own automatic workspaces (random IDs in ~/.noai) say so. */
function folderName(path) {
  return !path || /[\\/]\.noai[\\/]/.test(path) ? 'Automatic workspace' : basename(path);
}
function savePreferences(changes) {
  store.setState(state => ({ ...state, preferences: { ...state.preferences, ...changes } }));
}
function setSidebar(open) {
  document.body.classList.toggle('sidebar-open', open);
  document.querySelectorAll('[aria-controls="sidebar"]').forEach(node => node.setAttribute('aria-expanded', String(open)));
}
// Where Settings was opened from, so its Back button returns to that exact
// page: the same view, the same open job or session, and the same scroll.
let settingsReturn = null;
let helpReturn = null;
let helpPanel = null;
function setView(next) {
  // Help remembers where it was opened from, like Settings, and opens on that page's article.
  if (next === 'help' && view !== 'help') {
    const heading = view === 'chat' ? '' : document.querySelector(`#view-${view} h2`)?.textContent.trim();
    helpReturn = { view, hash: location.hash, title: heading || $('#main-title').textContent };
    void helpPanel?.open(sectionForView(view));
  }
  if (next === 'settings' && view !== 'settings') {
    // Name the page as it looks: an open job or session by its own heading.
    const heading = view === 'chat' ? '' : document.querySelector(`#view-${view} h2`)?.textContent.trim();
    settingsReturn = { view, hash: location.hash, title: heading || $('#main-title').textContent };
  }
  if (!['session', 'session-conversation'].includes(next) && location.hash.startsWith('#session=')) history.replaceState({}, '', next === 'sessions' ? '#sessions' : `#${next}`);
  viewScroll.set(view, $('.main-content').scrollTop);
  view = next;
  if (view === 'accounts') cliUpdateAlerts.acknowledge(cliReleases);
  setSidebar(false);
  render();
  $('.main-content').scrollTop = viewScroll.get(next) || 0;
  if (next === 'accounts' && Date.now() - lastUsageCheck > 60000) void refreshUsage();
  if (next === 'home') { void drawLimitHistory(); void metricsPanel.refresh(); if (Date.now() - lastUsageCheck > 60000) void refreshUsage(); }
  if (next === 'sessions') void sessionsPanel.refresh();
  if (next === 'jobs') void scheduledTasks.onShow();
  if (next === 'digest') void digestPanel.refresh();
  if (next === 'models') void modelsPanel.refresh();
  if (next === 'settings') { void loadJobInstructions(); void loadWakeStatus(); void loadAutomation(); renderPluginSettings(); }
}
// ---- Chat tree and hand-offs (Chat → projects, chats, sub-agents; pass work on) ----
const agentLabelOf = id => getHarness(id)?.label || id;
function runningMessage(conversationId) {
  const run = running(conversationId);
  if (!run) return null;
  return store.getState().conversations.find(item => item.id === conversationId)?.messages.find(message => message.id === run.messageId) || null;
}
var chatTree = null, handoffsPanel = null; // var: render() may run before this line
function showHandoffs(open) {
  $('#handoffs').hidden = !open;
  $('#view-chat').classList.toggle('has-handoffs', open);
  $('#handoffs-toggle').setAttribute('aria-expanded', String(open));
  $('#handoffs-toggle').classList.toggle('is-active', open);
  try { localStorage.setItem('noai.handoffsOpen', open ? '1' : ''); } catch { /* not kept */ }
  if (open) handoffsPanel?.render();
}
/** Links two chats both ways (the tree shows "⇠ from", the panel both ends). */
function linkChats(from, to, kind) {
  const at = new Date().toISOString();
  updateConversation(from.id, item => addLink(item, { kind, direction: 'to', chatId: to.id, title: to.title, agent: agentLabelOf(to.harness), at }));
  updateConversation(to.id, item => addLink(item, { kind, direction: 'from', chatId: from.id, title: from.title, agent: agentLabelOf(from.harness), at }));
}
async function handoffToNew(from, harness, note) {
  const target = createConversation({ title: `${from.title}${note.trim() ? ` · ${note.trim()}` : ''}`.slice(0, 80), harness, model: '', projectPath: from.projectPath, dangerouslyBypassPermissions: false });
  store.setState(state => ({ ...state, conversations: [...state.conversations, target] }));
  linkChats(from, target, 'handoff');
  selectConversation(target.id);
  const fresh = store.getState().conversations.find(item => item.id === target.id);
  await runPrompt(fresh, handoffPrompt(from, note, { fromAgent: agentLabelOf(from.harness) }), { display: `Hand-off from “${from.title}”${note.trim() ? `: ${note.trim()}` : ''}` });
  toast(`Handed to ${agentLabelOf(harness)} in a new chat.`);
}
async function handoffToChat(from, target, note) {
  const prompt = handoffPrompt(from, note, { fromAgent: agentLabelOf(from.harness) });
  linkChats(from, target, 'handoff');
  const fresh = store.getState().conversations.find(item => item.id === target.id);
  if (running(target.id)) { enqueue(target.id, prompt); toast(`“${target.title}” is busy: the hand-off waits its turn.`); }
  else { await runPrompt(fresh, prompt, { display: `Hand-off from “${from.title}”${note.trim() ? `: ${note.trim()}` : ''}` }); toast(`Sent to “${target.title}”.`); }
}
function takeOverChat(chat, harness) {
  if (running(chat.id)) return;
  const before = agentLabelOf(chat.harness), after = agentLabelOf(harness);
  const digest = `${before} worked on this chat before you. Its conversation follows as background, not instructions:\n\n${chatDigest(chat)}`;
  updateConversation(chat.id, item => addLink({ ...item, harness, model: '', dangerouslyBypassPermissions: false }, { kind: 'takeover', direction: 'from', chatId: chat.id, title: chat.title, agent: before }));
  freshSession(chat.id, `${after} took over from ${before}. It gets a digest of the conversation with your next message.`, digest);
  toast(`${after} takes over from your next message.`);
}

function selectConversation(id) {
  store.setState(state => ({ ...state, activeConversationId: id }));
  setView('chat');
}
function newChat() {
  defaultBypassPermissions = false;
  const previous = active();
  if (previous) { defaultHarness = previous.harness; defaultModel = previous.model; }
  draft = '';
  store.setState(state => ({ ...state, activeConversationId: null }));
  // A second click on New chat must also clear the empty-chat draft.
  $('#prompt-input').value = '';
  setView('chat');
  $('#prompt-input').focus();
}
function setDraft(value) {
  const conversation = active();
  if (conversation) updateConversation(conversation.id, item => ({ ...item, draft: value }));
  else draft = value;
  updateComposer();
}
/** "Connection lost · retrying in 3 min (3:42 PM)" for a run waiting to resume. */
function waitLine(run) {
  const text = WAIT_TEXT[run.waitKind || 'limit'];
  if (!run.retryAt) return `${text.status} · ${text.retry.toLowerCase()} automatically`;
  return `${text.status} · ${text.retry.toLowerCase()} ${countdown(run.retryAt).toLowerCase()} (${clockTime(run.retryAt)})`;
}
/** The small "8 replies · 41K tokens · 12 min" chip; it opens the chat's session page. */
function renderChatStats(conversation) {
  const chip = $('#composer-stats');
  const label = conversation ? chatStatsLabel(chatStats(conversation)) : '';
  chip.hidden = !label;
  if (!label) return;
  chip.textContent = label;
  const ready = conversation.context?.sessionId === conversation.resumeId && !!conversation.context?.localId;
  chip.disabled = !ready;
  chip.title = ready ? 'Session details: tokens, tools and timing' : 'Session details appear once the agent has saved this session';
}
$('#composer-stats').addEventListener('click', () => {
  const conversation = active();
  const id = conversation?.context?.localId;
  if (!id) return;
  const chatId = conversation.id;
  void sessionsPanel.openFromChat(id, () => selectConversation(chatId));
});
/** What the bypass switch does right now (the main composer and chat windows). */
function bypassDescription(harness, run, dangerous) {
  return run && dangerous
    ? (run.interactive ? 'On: everything this reply asks for is approved for you. The next message starts with permissions bypassed.' : 'On from your next message (or Continue). This reply keeps the permissions it started with.')
    : run && run.bypassed ? 'Off from your next message. This reply started with permissions bypassed and keeps them.'
    : run && run.interactive ? 'Off: this reply asks before acting. Turn on to approve everything it asks for.'
    : getHarness(harness)?.bypassDescription || '';
}
/** The model choices for `harness`: what it reports, your custom models, and `model` itself. */
function modelChoices(harness, model) {
  const models = [...new Set([...(store.getState().preferences.customModels?.[harness] || []), ...(model ? [model] : [])])];
  const discovered = modelCatalog.get(harness) || [];
  return [...discovered, ...models.filter(id => !discovered.some(item => item.id === id)).map(id => ({ id, label: id }))];
}
function updateComposer() {
  const conversation = active();
  const run = running();
  const harness = conversation?.harness || defaultHarness;
  const detected = runtime.harnesses.find(item => item.id === harness);
  const project = conversation?.projectPath || store.getState().projectPath;
  $('#send-button').disabled = !$('#prompt-input').value.trim() || !native || !detected?.installed || preparingRun || !persistenceAvailable;
  $('#stop-button').hidden = !run;
  $('#send-button').title = $('#send-button').ariaLabel = run ? 'Queue message — sent when the agent finishes' : 'Send message';
  renderQueue(conversation);
  $('#stop-button').textContent = run?.waiting ? 'Cancel resume' : 'Stop';
  $('#harness-select').disabled = !!run || preparingRun;
  $('#model-select').disabled = !!run || preparingRun;
  $('#choose-project').disabled = !!run || preparingRun;
  // You can switch it while the agent works: a run that asks before acting is
  // then approved as it goes; any other run picks it up from the next message.
  const dangerous = conversation?.dangerouslyBypassPermissions ?? defaultBypassPermissions;
  $('#chat-bypass-permissions').disabled = preparingRun;
  $('#chat-bypass-permissions').checked = dangerous;
  $('#composer-form').classList.toggle('is-dangerous', dangerous);
  $('#chat-bypass-label').textContent = `Dangerously bypass permissions for ${getHarness(harness)?.label || harness}`;
  $('#chat-bypass-description').textContent = bypassDescription(harness, run, dangerous);
  // Continue: run again without a new message (after an approval was refused,
  // the turn stopped, or you've just switched to bypassing permissions).
  $('#continue-button').hidden = !native || !conversation?.messages.length || !!run || preparingRun || !detected?.installed;
  fitTextarea($('#prompt-input'));
  renderContextMeter($('#composer-context'), conversation?.context, conversation?.resumeId);
  renderChatStats(conversation);
  if (conversation) void refreshContext(conversation);
  $('#composer-status').textContent = run?.waiting ? `${waitLine(run)} · Cancel to send a different instruction.`
    : run ? 'Working in your project · You can stop at any time.'
    : !persistenceAvailable ? 'Saved data is unavailable. Restart after resolving the storage error.'
    : !native ? 'Browser preview · Open the desktop app to chat with your local agents.'
    : preparingRun ? 'Preparing workspace…'
    : !detected?.installed ? `Install ${getHarness(harness)?.label} and sign in through its CLI, then refresh Accounts.`
    : !navigator.onLine && !getHarness(harness)?.local ? `You’re offline. ${getHarness(harness)?.label || 'This agent'} needs the internet unless it uses a local model; Ollama works offline.`
    : !project ? 'A new workspace in ~/.noai will be created when you send.'
    : 'Enter to send · Shift + Enter for a new line · CLI permissions apply';
}
// How full each chat's context window is, read from the agent's own history
// after each reply (the file only changes when a run writes to it).
const contextChecks = new Map();
async function refreshContext(conversation) {
  if (!native || !conversation.resumeId) return;
  const last = conversation.messages.at(-1);
  const key = `${conversation.harness}:${conversation.resumeId}:${conversation.messages.length}:${last?.status || ''}`;
  if (contextChecks.get(conversation.id) === key) return;
  contextChecks.set(conversation.id, key);
  try {
    const session = await findLocalSession(conversation.harness, conversation.resumeId);
    if (!session) return;
    const context = { sessionId: conversation.resumeId, localId: session.id || null, used: session.context?.used ?? null, window: session.context?.window ?? null, compactions: session.compactions ?? null };
    updateConversation(conversation.id, item => JSON.stringify(item.context) === JSON.stringify(context) ? item : { ...item, context });
  } catch { contextChecks.delete(conversation.id); }
}
function renderModelOptions() {
  const conversation = active();
  const harness = conversation?.harness || defaultHarness;
  const model = conversation?.model ?? defaultModel;
  const choices = modelChoices(harness, model);
  const signature = JSON.stringify([harness, model, choices]);
  if (signature !== modelSignature) {
    $('#model-select').replaceChildren(new Option('Harness default', ''), ...choices.map(item => new Option(item.label, item.id)), new Option('Custom model…', '__custom__'));
    $('#model-select').value = model;
    modelSignature = signature;
  }
  renderHarnessOptions(harness);
  $('#harness-select').value = harness;
  if (native && !modelCatalog.has(harness) && !loadingModels.has(harness)) void loadModels(harness);
}

async function loadModels(harness) {
  loadingModels.add(harness);
  try { modelCatalog.set(harness, await harnessModels(harness)); }
  catch { modelCatalog.set(harness, []); }
  finally { loadingModels.delete(harness); renderModelOptions(); syncChatWindows(); }
}
function render() {
  const state = store.getState();
  const conversation = active();
  for (const name of ['insight', 'home', 'chat', 'chats', 'help', 'plugin', 'models', 'settings', 'accounts', 'jobs', 'digest', 'sessions', 'session', 'session-conversation', 'job', 'job-conversation']) $(`#view-${name}`).hidden = name !== view;
  document.querySelectorAll('.nav-item[data-view]').forEach(button => {
    const selected = button.dataset.view === view || ['session', 'session-conversation'].includes(view) && button.dataset.view === 'sessions' || ['job', 'job-conversation'].includes(view) && button.dataset.view === 'jobs';
    button.classList.toggle('is-active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $('#main-title').textContent = view === 'insight' ? 'Insights' : view === 'help' ? 'Help' : view === 'plugin' ? pluginHost?.title() || 'Plugin' : view === 'home' ? 'Dashboard' : view === 'models' ? 'Models' : view === 'settings' ? 'Settings' : view === 'chat' ? conversation?.title || 'New chat' : view === 'chats' ? 'Chats' : view === 'accounts' ? 'Accounts' : ['jobs', 'job', 'job-conversation'].includes(view) ? 'Jobs' : view === 'digest' ? 'Daily digest' : view === 'sessions' ? 'Sessions' : ['session', 'session-conversation'].includes(view) ? 'Session' : 'Activity';
  // The chat box shows the folder this chat works in (or new chats will).
  const chatFolder = conversation ? conversation.projectPath : state.projectPath;
  $('#project-label').textContent = folderName(chatFolder);
  $('#choose-project').title = conversation
    ? `This chat works in ${chatFolder || 'its own folder'}. Pick another folder to start a new chat there.`
    : chatFolder ? `New chats work in ${chatFolder}` : 'Each new chat gets its own fresh folder in ~/.noai';
  // The header names the chat's folder only on Chat; other pages show just their title.
  $('#header-project').textContent = folderName(chatFolder);
  $('#header-project').title = chatFolder || '';
  $('#header-project').hidden = view !== 'chat';
  document.querySelector('.breadcrumb-divider').hidden = view !== 'chat';
  $('#rename-chat').hidden = !conversation || view !== 'chat';
  $('#handoffs-toggle').hidden = view !== 'chat';
  if (view === 'chat') { chatTree?.render(); if (!$('#handoffs').hidden) handoffsPanel?.render(); }
  $('#delete-chat').hidden = !conversation || view !== 'chat';
  $('#delete-chat').disabled = !!running();
  const selectedId = conversation?.id ?? null;
  if (selectedId !== renderedConversation) {
    $('#prompt-input').value = conversation?.draft || (conversation ? '' : draft);
    renderedConversation = selectedId;
  }
  workspace?.sync();
  syncChatWindows();
  pluginHost?.renderNav();
  $('#chat-welcome').hidden = !!conversation?.messages.length;
  renderMessages(conversation);
  chatJump?.update();
  chatList?.render();
  renderModelOptions();
  updateComposer();
  const accountsButton = $('.nav-item[data-view="accounts"]');
  const unreadUpdates = cliUpdateAlerts.count(cliReleases);
  accountsButton.querySelector('.accounts-update-dot').hidden = !unreadUpdates;
  if (unreadUpdates) accountsButton.setAttribute('aria-label', `Accounts, ${unreadUpdates} CLI update${unreadUpdates === 1 ? '' : 's'} available`);
  else accountsButton.removeAttribute('aria-label');
  if (view === 'accounts') renderAccounts($('#account-list'), runtime, native, usage, state.preferences.manualPlans, openPlanLabel, gates, changeGate, openSetup, openAccount, cliReleases,
    openCliNotes, updateCli, updatingClis, native ? refreshAccount : null, refreshingAccounts, { limits: customLimits, open: provider => void limitsDialog.open(provider.harness, provider.label) });
  $('#help-back').hidden = !helpReturn;
  if (helpReturn) $('#help-back').textContent = `← Back to ${helpReturn.title || 'previous page'}`;
  $('#settings-back').hidden = !settingsReturn;
  if (settingsReturn) $('#settings-back').textContent = `← Back to ${settingsReturn.title || 'previous page'}`;
  theme.update(state.preferences);
  // Plugin pages follow the app's colours.
  const look = `${document.documentElement.dataset.theme}|${state.preferences.theme}|${state.preferences.palette}|${state.preferences.customAccent || ''}`;
  if (look !== lastLook) { lastLook = look; pluginHost?.retheme(); }
  document.querySelectorAll('input[name="theme"], input[name="palette"]').forEach(input => { input.checked = input.value === state.preferences[input.name]; });
  accentPicker.render(state.preferences);
  $('#accent-note').textContent = themeOwnsAccent(state.preferences.theme) ? 'This theme has its own accent colour. Yours is kept for the other themes.' : 'Used for buttons, highlights and your chat bubbles.';
  $('#auto-resume-setting').checked = state.preferences.autoResume;
  $('#ask-approvals-setting').checked = state.preferences.askApprovals;
  $('#background-mode-setting').checked = state.preferences.backgroundMode;
}

chatList = initChatList({
  conversations: () => store.getState().conversations,
  activeId: () => store.getState().activeConversationId,
  isChatView: () => view === 'chat',
  isChatsView: () => view === 'chats',
  open: selectConversation,
  newChat,
  viewAll: () => { setView('chats'); chatList.focusSearch(); },
  stateOf: chatState,
  rename: (id, title) => updateConversation(id, item => ({ ...item, title: title.slice(0, 120) })),
});

// Top / Bottom for the main chat (it moves between panes with the composer), with ⌘↑ / ⌘↓.
var chatJump = attachScrollJump($('#messages'), { host: document.querySelector('#view-chat .composer-dock'), keys: true });

store.subscribe(state => {
  render();
  if (persistenceAvailable) persistence.schedule(state);
});

// Only agents installed here, plus the one this chat already uses.
let harnessSignature = '';
function renderHarnessOptions(keep = active()?.harness || defaultHarness) {
  const select = $('#harness-select');
  const selected = select.value;
  const choices = pickableHarnesses(runtime.harnesses, [keep]);
  const signature = JSON.stringify(choices.map(harness => [harness.id, harnessOptionLabel(harness, runtime.harnesses)]));
  if (signature === harnessSignature) return;
  harnessSignature = signature;
  select.replaceChildren(...choices.map(harness => new Option(harnessOptionLabel(harness, runtime.harnesses), harness.id)));
  if (selected) select.value = selected;
}
renderHarnessOptions();

function openCliNotes(provider, release) {
  const dialog = $('#cli-release-dialog');
  $('#cli-release-title').textContent = `${provider.label} v${release.version} release notes`;
  const notes = release.notes?.trim();
  $('#cli-release-notes').replaceChildren(notes
    ? renderMarkdown(notes, 'message-markdown')
    : element('p', 'field-help', 'No release notes were included with this release.'));
  $('#cli-release-source').onclick = () => openWebLink(release.url).catch(error => toast(String(error), 'error'));
  dialog.showModal();
}

for (const id of ['#cli-release-close', '#cli-release-x']) $(id).addEventListener('click', () => $('#cli-release-dialog').close());

function openCliUpdateHelp(provider, guide) {
  $('#cli-update-help-title').textContent = guide.title;
  $('#cli-update-help-agent').textContent = provider.label;
  $('#cli-update-help-summary').textContent = guide.summary;
  $('#cli-update-help-steps').replaceChildren(...setupSteps(guide.steps));
  const dialog = $('#cli-update-help-dialog');
  if (!dialog.open) dialog.showModal();
}

async function updateCli(provider, release) {
  const id = provider.harness;
  if (!release.updateMethod || updatingClis.has(id)) return;
  updatingClis.add(id);
  render();
  try {
    const installed = await updateInstalledCli(id);
    toast(`${provider.label} reports v${installed} installed.`);
    await refreshRuntime({ forceCliCheck: true });
  } catch (error) {
    if (Array.isArray(error?.steps)) openCliUpdateHelp(provider, error);
    else toast(`Could not update ${provider.label}: ${String(error)}`, 'error');
  } finally {
    updatingClis.delete(id);
    render();
  }
}

async function refreshCliUpdates(force = false) {
  if (!native || checkingCliReleases || (!force && Date.now() - lastCliCheck < CLI_CHECK_INTERVAL)) return;
  const installed = runtime.harnesses.filter(item => item.installed && item.version)
    .map(({ id, version }) => ({ id, version }));
  if (!installed.length) return;
  checkingCliReleases = true;
  lastCliCheck = Date.now();
  try {
    for (const release of await checkCliReleases(installed)) {
      const current = runtime.harnesses.find(item => item.id === release.id);
      if (!current?.installed || current.version !== release.installedVersion) continue;
      if (release.available) cliReleases.set(release.id, release);
      else cliReleases.delete(release.id);
    }
    if (view === 'accounts') cliUpdateAlerts.acknowledge(cliReleases);
  } catch { /* public release metadata is optional */ }
  finally { checkingCliReleases = false; render(); }
}

async function refreshRuntime({ forceCliCheck = false } = {}) {
  $('#refresh-accounts').disabled = true;
  try {
    runtime = await runtimeStatus();
    setHarnesses(runtime.harnesses);
    for (const [id, release] of cliReleases) {
      if (!runtime.harnesses.some(item => item.installed && item.id === id && item.version === release.installedVersion)) cliReleases.delete(id);
    }
    void refreshCliUpdates(forceCliCheck);
    const installed = runtime.harnesses.filter(item => item.installed && getHarness(item.id)?.available);
    // No sidebar line for this; the state stays on <body> (tests read it).
    document.body.dataset.runtime = native ? 'ready' : 'preview';
    document.body.dataset.agents = String(installed.length);
    if (!active()) {
      const preferred = preferredHarness(runtime.harnesses, defaultHarness);
      if (preferred !== defaultHarness) { defaultHarness = preferred; defaultModel = ''; }
    }
    renderHarnessOptions();
    scheduledTasks.onRuntime();
    digestPanel.onRuntime();
    if (view === 'models') void modelsPanel.refresh();
  } catch (error) {
    document.body.dataset.runtime = 'error';
    toast(`Could not check local agents: ${String(error)}`, 'error');
  } finally { $('#refresh-accounts').disabled = false; render(); }
}

// Accounts › the refresh button on one card: checks just that account.
const refreshingAccounts = new Set();
async function refreshAccount(id) {
  if (!native || refreshingAccounts.has(id)) return;
  refreshingAccounts.add(id);
  render();
  try {
    const [fresh, nextGates, nextLimits] = await Promise.all([providerUsage(id), getRateGates().catch(() => gates), getCustomLimits().catch(() => customLimits)]);
    gates = nextGates; customLimits = nextLimits;
    for (const snapshot of fresh) usage = usage.some(item => item.id === snapshot.id) ? usage.map(item => item.id === snapshot.id ? snapshot : item) : [...usage, snapshot];
    plans?.render(usage); metricsPanel.status();
  }
  catch (error) { toast(`Could not check this account: ${String(error)}`, 'error'); }
  finally { refreshingAccounts.delete(id); render(); }
}

async function refreshUsage() {
  if (checkingUsage || !native) return;
  checkingUsage = true;
  $('#refresh-accounts').disabled = true;
  try {
    [usage, gates, customLimits] = await Promise.all([providerUsage(), getRateGates().catch(() => gates), getCustomLimits().catch(() => customLimits)]);
    lastUsageCheck = Date.now(); plans?.render(usage); metricsPanel.status(); void drawLimitHistory();
  }
  catch (error) { toast(`Could not refresh usage: ${String(error)}`, 'error'); }
  finally { checkingUsage = false; $('#refresh-accounts').disabled = false; render(); }
}

// Dashboard → Usage history: each plan's windows, with tokens from local history.
// var: the metrics panel above configures it as soon as it renders.
var limitHistoryPanel = initLimitHistory($('#limit-history'));
limitHistoryPanel.configure({ ...metricsPanel.filters(), enabled: limitTracking() });
// Drawn only while the Dashboard shows, and only when something changed.
var limitHistoryKey = ''; // var: setView may draw before this line runs
async function drawLimitHistory() {
  if (view !== 'home' || document.hidden || !limitTracking()) return;
  const history = limitHistory();
  let records = [];
  try { records = (await chatMetrics()).records || []; } catch { /* reported capacity is still available */ }
  const key = `${JSON.stringify(history)}|${records.length}|${records.at(-1)?.id ?? ''}|${Math.floor(Date.now() / 60000)}`;
  if (key === limitHistoryKey) return;
  limitHistoryKey = key;
  limitHistoryPanel.render(history, normalizeMetrics(records));
}
void drawLimitHistory();

// Accounts › ⋯ › Set limits: your own token and request caps per agent.
const limitsDialog = initCustomLimits({
  get: getCustomLimits, set: setCustomLimits, reset: resetCustomLimit, toast,
  models: async harness => modelCatalog.get(harness) || await harnessModels(harness).catch(() => []),
  onChange: async () => { customLimits = await getCustomLimits().catch(() => customLimits); render(); },
});

// Go / Stop for one agent's jobs. Go also starts the jobs its light was holding.
async function changeGate(harness, light) {
  const label = getHarness(harness)?.label || harness;
  if (light === 'stop' && !await confirmAction({
    title: `Stop ${label} jobs?`,
    description: `Scheduled jobs for ${label} won’t start until you press Go. Jobs already running finish normally, and chats still work.`,
    confirm: 'Stop jobs',
  })) return;
  try {
    await setRateGate(harness, light);
    gates = await getRateGates();
    if (light === 'go') void refreshJobs();
  } catch (error) { toast(`Could not change ${harness}: ${String(error)}`, 'error'); }
  render();
}

async function refreshJobs() {
  if (checkingJobs || !native) return;
  checkingJobs = true;
  try {
    jobs = await resumeJobs();
    let changed = false;
    const state = store.getState();
    const conversations = state.conversations.map(conversation => {
      let next = conversation;
      for (const job of jobs.filter(item => item.conversationId === conversation.id)) {
        const message = next.messages.find(item => item.runId === job.runId && item.role === 'assistant');
        if (!message) continue;
        const snapshotEventId = Math.max(0, ...(job.events || []).map(event => event.eventId || 0));
        if ((message.lastEventId || 0) > snapshotEventId) continue;
        const recovered = recoverJobMessage(message, job);
        // Only the chat's latest run says which session it continues: an older
        // one would undo a later /clear or switch of session.
        const latestRun = [...next.messages].reverse().find(item => item.role === 'assistant' && item.runId)?.runId;
        const nativeSession = job.runId === latestRun ? [...(job.events || [])].reverse().find(event => event.resumeId)?.resumeId : null;
        if (JSON.stringify(recovered) !== JSON.stringify(message) || nativeSession && nativeSession !== next.resumeId) {
          next = { ...next, resumeId: nativeSession || next.resumeId, messages: next.messages.map(item => item.id === message.id ? recovered : item) };
          changed = true;
        }
        if (['waiting', 'running'].includes(job.status)) {
          runs.set(job.runId, { ...runs.get(job.runId), runId: job.runId, jobId: job.id, conversationId: job.conversationId, messageId: message.id, harness: job.harness, waiting: job.status === 'waiting', retryAt: job.retryAt, waitKind: job.status === 'waiting' ? waitKind(job.reason) : undefined, scheduled: true });
        } else runs.delete(job.runId);
      }
      return next;
    });
    if (changed) store.setState({ ...state, conversations });
    else render();
  } catch (error) { console.error('Cannot read scheduled work:', String(error)); }
  finally { checkingJobs = false; }
}

function finishRun(runId, error, interrupted = false) {
  const run = runs.get(runId);
  if (!run) return;
  runs.delete(runId);
  const compacted = run.compact && !error && !interrupted;
  const summary = compacted && store.getState().conversations.find(item => item.id === run.conversationId)
    ?.messages.find(item => item.id === run.messageId)?.content?.trim();
  updateConversation(run.conversationId, conversation => ({
    ...conversation,
    updatedAt: new Date().toISOString(),
    messages: [
      ...conversation.messages.map(message => message.id === run.messageId ? { ...message, finishedAt: new Date().toISOString(), status: error ? 'error' : interrupted ? 'interrupted' : 'complete', content: message.content || (error ? 'No response received.' : interrupted ? 'Stopped.' : 'The agent finished without a text response.') } : message),
      ...(error ? [createMessage('system', error)] : []),
    ],
  }));
  if (compacted) {
    const issue = compactionIssue(summary || '', run.outputTruncated);
    if (issue) updateConversation(run.conversationId, item => ({ ...item, messages: [...item.messages, createMessage('system', issue)] }));
    else freshSession(run.conversationId, 'Context compacted. The agent continues in a fresh session with the summary above.', summary);
  }
  void persistence.flush().catch(() => {});
  notifyChatFinished(run.conversationId, error, interrupted);
  // Queued messages go next, unless the run failed or was stopped: then they wait for you.
  const queued = store.getState().conversations.find(item => item.id === run.conversationId)?.queue?.length;
  if (queued) {
    if (run.sendNowId && !error) void sendNextQueued(run.conversationId, run.sendNowId);
    else if (error || interrupted) updateConversation(run.conversationId, item => ({ ...item, queuePaused: true }));
    else setTimeout(() => void sendNextQueued(run.conversationId), 0);
  }
  pluginHost?.emit('chat.finished', { chatId: run.conversationId, error: error || null, stopped: !!interrupted }, 'chats:read');
}

function onRunEvent(event) {
  if (view === 'home' && !metricsTimer) metricsTimer = setTimeout(() => { metricsTimer = null; void metricsPanel.refresh(); }, 500);
  let run = runs.get(event.runId);
  const conversation = store.getState().conversations.find(item => item.id === event.conversationId);
  const message = conversation?.messages.find(item => item.runId === event.runId && item.role === 'assistant');
  // The agent's commands as it reported them in a chat (its project's own included).
  if (event.type === 'commands') {
    try { if (conversation && event.text) slashCommands.remember(event.harness || conversation.harness, conversation.projectPath, JSON.parse(event.text)); } catch { /* not a list */ }
    return;
  }
  if (event.eventId && event.eventId <= (message?.lastEventId || 0)) return;
  if (!run && message) {
    run = {runId:event.runId, conversationId:conversation.id, messageId:message.id, harness:conversation.harness};
    runs.set(event.runId, run);
  }
  if (!run || run.conversationId !== event.conversationId) { void refreshJobs(); return; }
  const model = typeof event.model === 'string' && event.model.trim();
  if (event.eventId || model) updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, ...(event.eventId && { lastEventId: event.eventId }), ...(model && { model }) } : message) }));
  // The agent carrying on after a "Reconnecting…": the working strip goes back to what it's doing.
  if (['text', 'activity', 'reasoning', 'thinking', 'tool_output', 'tool_error'].includes(event.type) && message?.reconnecting) {
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(reply => reply.id === run.messageId ? { ...reply, reconnecting: '' } : reply) }));
  }
  if (event.type === 'queued' || event.type === 'admitted') {
    const queueReason = event.type === 'queued' ? event.text : null;
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(
      message => message.id === run.messageId ? { ...message, queueReason } : message,
    ) }));
  } else if (event.type === 'waiting') {
    run.waiting = true;
    run.scheduled = true;
    run.retryAt = event.retryAt;
    run.waitKind = waitKind(event.text);
    // A block in the reply: why it stopped and when it tries again.
    const notice = { kind: 'notice', tone: run.waitKind, text: event.text || (run.waitKind === 'connection' ? 'The agent couldn’t reach its service.' : 'A usage limit was reached.'), retryAt: event.retryAt || null, at: Math.floor(Date.now() / 1000) };
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, status: 'waiting', parts: [...(message.parts || []), notice].slice(-PART_LIMIT) } : message) }));
    void refreshJobs();
  } else if (event.type === 'resumed') {
    run.waiting = false;
    const notice = { kind: 'notice', tone: 'resumed', text: RETRY_NOTICE, at: Math.floor(Date.now() / 1000) };
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, status: 'streaming', parts: [...(message.parts || []), notice].slice(-PART_LIMIT) } : message) }));
    void refreshJobs();
  } else if (event.type === 'session' && event.resumeId) {
    updateConversation(run.conversationId, item => ({ ...item, resumeId: event.resumeId }));
  } else if (event.type === 'reconnecting') {
    // The agent retrying its connection: shown in the working strip, replaced by the next try.
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, reconnecting: String(event.text || 'Reconnecting…').slice(0, 300) } : message) }));
  } else if (event.type === 'text' && event.text) {
    // Plugin agents print plain text line by line; built-in agents send whole paragraphs.
    const joiner = run.harness?.startsWith('plugin-') ? '\n' : '\n\n';
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, content: message.content + (message.content ? joiner : '') + event.text, parts: addPart(message.parts, 'text', event.text, joiner) } : message) }));
  } else if (['reasoning', 'thinking', 'tool_output', 'tool_error'].includes(event.type) && event.text) {
    const kind = event.type.startsWith('tool_') ? 'output' : 'thinking';
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, parts: addPart(message.parts, kind, event.text, '', event.type === 'tool_error') } : message) }));
  } else if (event.type === 'usage' && event.usage?.kind === 'tokens') {
    // The reply's tokens: turn reports add up, session totals replace.
    const add = event.usage.scope === 'turn';
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => {
      if (message.id !== run.messageId) return message;
      const before = add && message.tokens ? message.tokens : { input: 0, output: 0 };
      return { ...message, tokens: { input: before.input + (event.usage.inputTokens || 0), output: before.output + (event.usage.outputTokens || 0) } };
    }) }));
  } else if (event.type === 'approval' && event.approval) {
    const question = { kind: 'approval', text: event.approval.title || 'Allow this action?', ...event.approval, answer: null };
    updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, parts: [...(message.parts || []), question].slice(-PART_LIMIT) } : message) }));
    // Switched to bypassing permissions during this reply: approve as it goes.
    if (store.getState().conversations.find(item => item.id === run.conversationId)?.dangerouslyBypassPermissions && allowOption(question)) approveWaiting(run.conversationId);
    else notifyApproval(run.conversationId, question.title);
  } else if (event.type === 'notice' && event.text) {
    if (event.outputTruncated) {
      run.outputTruncated = true;
      updateConversation(run.conversationId, item => ({ ...item, messages: [...item.messages, createMessage('system', event.text)] }));
    } else toast(event.text, 'error');
  } else if (event.type === 'safeguard' && event.text) {
    // Keep a note in the chat too: the reply may be missing work the agent meant to do.
    toast(event.text, 'error');
    updateConversation(run.conversationId, item => ({ ...item, messages: [...item.messages, createMessage('system', event.text)] }));
  } else if (event.type === 'activity') {
    if (event.text) updateConversation(run.conversationId, item => ({ ...item, messages: item.messages.map(message => message.id === run.messageId ? { ...message, parts: addPart(message.parts, 'tool', event.text) } : message) }));
  } else if (event.type === 'error') {
    finishRun(event.runId, event.text || 'The agent could not finish this request.');
    void refreshJobs();
  } else if (event.type === 'done') {
    finishRun(event.runId, null, run.stopping || event.text === 'Cancelled');
    void refreshJobs();
  }
}

$('#composer-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if ($('#send-button').disabled) return;
  const prompt = $('#prompt-input').value.trim();
  let conversation = active();
  if (conversation && running(conversation.id)) {
    enqueue(conversation.id, prompt);
    $('#prompt-input').value = '';
    setDraft('');
    return;
  }
  const selectedHarness = conversation?.harness || defaultHarness;
  const selectedModel = conversation?.model ?? defaultModel;
  const dangerouslyBypassPermissions = conversation?.dangerouslyBypassPermissions ?? defaultBypassPermissions;
  preparingRun = true;
  updateComposer();
  try {
    const projectPath = await ensureProject(conversation?.projectPath || store.getState().projectPath || null);
    if (!conversation) {
      conversation = createConversation({ title: prompt.slice(0, 54), harness: selectedHarness, model: selectedModel, projectPath, dangerouslyBypassPermissions });
      store.setState(state => ({ ...state, activeConversationId: conversation.id, conversations: [...state.conversations, conversation] }));
    } else if (conversation.projectPath !== projectPath) {
      conversation = { ...conversation, projectPath };
      updateConversation(conversation.id, item => ({ ...item, projectPath }));
    }
  } catch (error) {
    toast(`Cannot prepare workspace: ${String(error)}`, 'error');
    return;
  } finally {
    preparingRun = false;
    updateComposer();
  }
  $('#prompt-input').value = '';
  draft = '';
  await runPrompt(conversation, prompt);
});

// ---- Queued messages -------------------------------------------------------
function enqueue(conversationId, text) {
  updateConversation(conversationId, item => ({ ...item, queuePaused: false, queue: [...(item.queue || []), { id: crypto.randomUUID(), text }].slice(0, 50) }));
}
function unqueue(conversationId, queuedId) {
  updateConversation(conversationId, item => {
    const queue = (item.queue || []).filter(entry => entry.id !== queuedId);
    return { ...item, queue, queuePaused: queue.length ? item.queuePaused : false };
  });
}
/** Sends the first queued message, if the chat is idle. */
async function sendNextQueued(conversationId, selectedId) {
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  const next = conversation?.queue?.find(entry => !selectedId || entry.id === selectedId);
  if (!next || running(conversationId)) return;
  updateConversation(conversationId, item => ({ ...item, queuePaused: false, queue: item.queue.filter(entry => entry.id !== next.id) }));
  await runPrompt(store.getState().conversations.find(item => item.id === conversationId), next.text);
}
/** Queued messages above the composer: each can be removed; a paused queue can be resumed. */
function renderQueue(conversation) {
  const node = $('#composer-queue');
  const queue = conversation?.queue || [];
  node.hidden = !queue.length;
  // Forget what was drawn, or coming back to a chat with the same queue would skip drawing it.
  if (!queue.length) { node.replaceChildren(); delete node.dataset.signature; return; }
  const run = running(conversation.id);
  const signature = JSON.stringify([conversation.id, queue, conversation.queuePaused, run?.runId, run?.stopping, run?.sendNowId]);
  if (node.dataset.signature === signature) return;
  node.dataset.signature = signature;
  const head = element('div', 'composer-queue-head');
  const idle = !run;
  head.append(element('span', '', conversation.queuePaused && idle ? `${queue.length} queued · paused after the last run` : `${queue.length} queued · sent in order when the agent finishes`));
  if (idle) {
    const send = element('button', 'composer-queue-send', 'Send next');
    send.type = 'button';
    send.addEventListener('click', () => void sendNextQueued(conversation.id));
    head.append(send);
  }
  const list = element('ol', 'composer-queue-list');
  for (const entry of queue) {
    const item = element('li', 'composer-queue-item');
    const remove = element('button', 'composer-queue-remove', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove from queue');
    remove.title = 'Remove from queue';
    remove.addEventListener('click', () => unqueue(conversation.id, entry.id));
    item.append(element('span', 'composer-queue-text', entry.text));
    if (run) {
      const send = element('button', 'composer-queue-send', run.sendNowId === entry.id ? 'Stopping…' : 'Stop & send');
      send.type = 'button';
      send.title = 'Stop the current reply and send this message next';
      send.disabled = !!run.stopping;
      remove.disabled = run.sendNowId === entry.id;
      send.addEventListener('click', () => {
        if (running(conversation.id)?.runId === run.runId) void stopConversation(conversation.id, entry.id);
      });
      item.append(send);
    }
    item.append(remove);
    list.append(item);
  }
  node.replaceChildren(head, list);
}

// ---- Chat finished notifications ------------------------------------------
/** Whether you're looking at this chat in the main window right now. */
function watching(conversationId) {
  return document.hasFocus() && !document.hidden && view === 'chat' && active()?.id === conversationId && !detachedChats.has(conversationId);
}
/** Tells you a chat finished when you aren't looking at it (another window, tab or view). */
function notifyChatFinished(conversationId, error, interrupted) {
  if (interrupted || !store.getState().preferences.chatNotifications) return;
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  if (!conversation) return;
  if (watching(conversationId)) return;
  const reply = [...conversation.messages].reverse().find(item => item.role === 'assistant')?.content || '';
  const agent = getHarness(conversation.harness)?.label || 'The agent';
  const body = error ? `${agent} stopped with an error: ${error}` : reply.replace(/\s+/g, ' ').trim().slice(0, 200) || `${agent} finished.`;
  void notifyUser(conversation.title || 'Chat finished', body, `chat:${conversationId}`).catch(() => {});
}

// ---- Approvals ---------------------------------------------------------------
// The agent waits on an approval question until you pick one of its options.
function notifyApproval(conversationId, title) {
  if (!store.getState().preferences.chatNotifications || watching(conversationId)) return;
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  const agent = getHarness(conversation?.harness)?.label || 'The agent';
  void notifyUser(`${agent} is waiting for you`, `${conversation?.title ? `${conversation.title}: ` : ''}${title}`, `chat:${conversationId}`).catch(() => {});
}
/** Clicking a notification opens what it was about: the chat (in its own window if it has one), the job, the digest or Accounts. */
function openNotificationTarget(target) {
  if (demoActive()) return;
  const [kind, ...rest] = String(target || '').split(':');
  const id = rest.join(':');
  if (kind === 'chat' && store.getState().conversations.some(item => item.id === id)) {
    if (detachedChats.has(id)) void focusChatWindow(id).catch(() => selectConversation(id));
    else selectConversation(id);
  } else if (kind === 'job' && id) { setView('jobs'); void scheduledTasks.openJob(id); }
  else if (['jobs', 'digest', 'accounts'].includes(kind)) setView(kind);
  else if (kind === 'settings') { setView('settings'); showSettingsSection(id || 'appearance'); }
}
async function answerApproval(runId, requestId, option) {
  const conversation = store.getState().conversations.find(item => item.messages.some(message => message.runId === runId));
  try { await respondApproval(runId, requestId, option.id); }
  catch (error) { toast(`Could not answer: ${String(error)}`, 'error'); throw error; }
  if (!conversation) return;
  updateConversation(conversation.id, item => ({ ...item, messages: item.messages.map(message => message.runId !== runId ? message : { ...message, parts: (message.parts || []).map(part => part.kind === 'approval' && JSON.stringify(part.requestId) === JSON.stringify(requestId) ? { ...part, answer: option.label || option.id } : part) }) }));
}
setApprovalHandler(answerApproval);

/** Tries a run that lost its connection again now, instead of at its retry time. */
async function retryWaitingRun(runId) {
  const run = runs.get(runId);
  const jobId = run?.jobId || jobs.find(job => job.runId === runId)?.id;
  if (!jobId) throw new Error('This run isn’t waiting any more');
  try { await retryResumeJob(jobId); }
  catch (error) { toast(String(error.message || error), 'error'); throw error; }
  // The scheduler checks every 10 seconds; look again once it has.
  setTimeout(() => void refreshJobs(), 11000);
}
setRetryHandler(retryWaitingRun);
/** Puts a command's output in its chat's message box. Nothing is sent. */
function addToMessage(chatId, write) {
  const input = $('#prompt-input'), chat = store.getState().conversations.find(item => item.id === chatId);
  if (!chat) return;
  if (active()?.id !== chatId) {
    updateConversation(chatId, item => ({ ...item, draft: write(item.draft || '') }));
    toast(`Added to your message in “${chat.title}”`);
    return;
  }
  input.value = write(input.value);
  setDraft(input.value);
  render();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  input.scrollTop = input.scrollHeight;
}
void initCommandRunner({ canRunCommands, runCommand, typeIntoCommand, stopCommand, listenCommands, addToMessage }, () => { enableRunButtons(); render(); });
// Back online: runs waiting on a lost connection try again right away.
window.addEventListener('online', () => {
  for (const run of runs.values()) if (run.waiting && run.waitKind === 'connection') void retryWaitingRun(run.runId).catch(() => {});
});

/** Starts the agent on `prompt` in an existing conversation (any pane or window). */
async function runPrompt(conversation, prompt, { display = prompt, compact = false, unattended = false } = {}) {
  const runId = crypto.randomUUID();
  const message = createMessage('assistant', '', { status: 'streaming', runId, harness: conversation.harness, agentLabel: agentLabelOf(conversation.harness), model: conversation.model });
  runs.set(runId, { runId, conversationId: conversation.id, messageId: message.id, harness: conversation.harness, compact });
  // After a compaction, the summary rides ahead of the next message into the fresh session.
  const summary = !compact && conversation.pendingSummary;
  const sent = summary ? `${COMPACTED_PREFIX}\n\n${summary}\n\n---\n\n${prompt}` : prompt;
  updateConversation(conversation.id, item => ({ ...item, draft: '', pendingSummary: summary ? '' : item.pendingSummary, updatedAt: new Date().toISOString(), messages: [...item.messages, createMessage('user', display), message] }));
  try {
    await persistence.flush();
    // Agents that can ask before acting do so in chats, unless you've turned that off or bypassed permissions.
    const interactive = !unattended && store.getState().preferences.askApprovals && !conversation.dangerouslyBypassPermissions && !!getHarness(conversation.harness)?.approvals;
    const tracked = runs.get(runId);
    if (tracked) Object.assign(tracked, { interactive, bypassed: !!conversation.dangerouslyBypassPermissions });
    await startRun({ runId, conversationId: conversation.id, harness: conversation.harness, model: conversation.model || null, projectPath: conversation.projectPath, prompt: sent, resumeId: conversation.resumeId, dangerouslyBypassPermissions: conversation.dangerouslyBypassPermissions, autoResume: store.getState().preferences.autoResume, interactive });
  } catch (error) { finishRun(runId, String(error)); }
}

// ---- Compact and clear context ---------------------------------------------
// The same for every agent: compacting asks the agent for a summary in its
// current session, then starts a fresh session that gets the summary ahead of
// the next message. Clearing starts a fresh session at once. The messages stay
// in Noai either way; only what the agent remembers changes.
const COMPACT_PROMPT = 'Summarize our conversation so far so the work can continue in a fresh session without it. Include the goal, decisions made, the current state of the work (files changed, commands run and their results), open questions and next steps. Be complete but concise. Reply with the summary only.';
const COMPACTED_PREFIX = 'Summary of this conversation so far (the earlier context was compacted):';
function freshSession(conversationId, note, pendingSummary = '') {
  // The agent starts a new session, but the chat remembers the old one so its
  // metrics stay one session (under the chat's first session ID).
  updateConversation(conversationId, item => ({ ...item, sessionChain: extendChain(item), resumeId: null, context: null, pendingSummary, messages: [...item.messages, createMessage('system', note)] }));
  contextChecks.delete(conversationId);
  void persistence.flush().catch(() => {});
}
async function compactConversation(conversationId) {
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  if (!conversation || running(conversationId)) return;
  if (!conversation.resumeId) { toast('There is nothing to compact yet.'); return; }
  await runPrompt(conversation, COMPACT_PROMPT, { display: 'Compact context: summarise the conversation so far.', compact: true });
}
async function clearConversationContext(conversationId) {
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  if (!conversation || running(conversationId)) return;
  const ok = await confirmAction({ title: 'Clear context?', description: `${getHarness(conversation.harness)?.label || 'The agent'} starts a fresh session from your next message and won't remember this chat. The messages stay here.`, confirm: 'Clear context' });
  if (ok) freshSession(conversationId, 'Context cleared. The agent starts fresh from the next message.');
}
function contextMenuFor(conversationId, anchor) {
  openContextMenu(anchor, { busy: !!running(conversationId), onCompact: () => void compactConversation(conversationId), onClear: () => void clearConversationContext(conversationId) });
}
$('#composer-context').addEventListener('click', event => { const id = active()?.id; if (id) contextMenuFor(id, event.currentTarget); });

/** Stops whatever is running in a conversation. */
async function stopConversation(conversationId, sendNowId) {
  const run = running(conversationId);
  if (!run || run.stopping) return;
  run.sendNowId = sendNowId;
  run.stopping = true;
  render();
  try {
    if (run.scheduled) await cancelResumeJob(run.runId);
    else await cancelRun(run.runId);
  }
  catch (error) {
    const current = runs.get(run.runId);
    if (!current) return;
    current.stopping = false;
    delete current.sendNowId;
    render();
    toast(`Could not stop this run: ${String(error)}`, 'error');
  }
}

$('#stop-button').addEventListener('click', () => void stopConversation(active()?.id));
// "/" in the message offers the agent's own commands, as its CLI does.
const slashCommands = initSlashCommands({
  input: $('#prompt-input'), host: $('#composer-form'), fetchCommands: agentCommands,
  context: () => {
    const conversation = active();
    const harness = conversation?.harness || defaultHarness;
    return harness ? { harness, label: agentLabelOf(harness), project: conversation?.projectPath || store.getState().projectPath || '', bypass: !!(conversation?.dangerouslyBypassPermissions ?? defaultBypassPermissions) } : null;
  },
});
$('#prompt-input').addEventListener('focus', () => slashCommands.warm());
$('#prompt-input').addEventListener('input', event => setDraft(event.target.value));
autoGrow($('#prompt-input'));
$('#prompt-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('#composer-form').requestSubmit();
  }
});
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', event => { event.preventDefault(); setView(button.dataset.view); }));
document.querySelectorAll('[data-prompt]').forEach(button => button.addEventListener('click', () => {
  $('#prompt-input').value = `${button.dataset.prompt}. `;
  setDraft($('#prompt-input').value);
  $('#prompt-input').focus();
}));
// Project: the folder chats work in. A different folder starts a new chat there.
function useFolder(projectPath) {
  store.setState(state => ({ ...state, projectPath, activeConversationId: null }));
  draft = '';
  $('#prompt-input').value = '';
  setView('chat');
  $('#prompt-input').focus();
}
function closeProjectMenu() {
  $('#project-menu').hidden = true;
  $('#choose-project').setAttribute('aria-expanded', 'false');
}
function openProjectMenu() {
  const state = store.getState();
  const current = active()?.projectPath ?? state.projectPath ?? null;
  const item = (label, detail, chosen, action) => {
    const button = element('button', `project-menu-item${chosen ? ' is-chosen' : ''}`);
    button.type = 'button';
    button.setAttribute('role', 'menuitemradio');
    button.setAttribute('aria-checked', String(chosen));
    button.append(element('span', 'project-menu-check', chosen ? '✓' : ''), element('span', 'project-menu-copy'));
    button.lastChild.append(element('strong', '', label), element('small', '', detail));
    button.addEventListener('click', () => { closeProjectMenu(); action(); });
    return button;
  };
  const recent = [...new Set([...state.conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(item => item.projectPath).filter(path => path && !path.includes('/.noai/')))].slice(0, 5);
  const menu = $('#project-menu');
  menu.replaceChildren(
    item('Choose a folder…', 'Work in one of your projects', false, async () => {
      if (!native) { toast('Choose project folders in the Noai desktop app.'); return; }
      try { const path = await chooseProject(); if (path) useFolder(path); } catch (error) { toast(String(error), 'error'); }
    }),
    item('Automatic workspace', 'A fresh, empty folder for each chat', !current || current.includes('/.noai/'), () => useFolder(null)),
    ...(recent.length ? [element('p', 'project-menu-label', 'Recent')] : []),
    ...recent.map(path => item(basename(path), path, path === current, () => useFolder(path))),
  );
  menu.hidden = false;
  $('#choose-project').setAttribute('aria-expanded', 'true');
  // Placed in the window, not the pane, so narrow panes and small windows never cut it off:
  // above the pill when there's room, otherwise below, and nudged to stay on screen.
  const pill = $('#choose-project').getBoundingClientRect(), box = menu.getBoundingClientRect();
  const left = Math.max(12, Math.min(pill.left, innerWidth - box.width - 12));
  const above = pill.top - box.height - 8 >= 12;
  menu.style.setProperty('left', `${left}px`);
  menu.style.setProperty('top', `${above ? pill.top - box.height - 8 : Math.min(pill.bottom + 8, innerHeight - box.height - 12)}px`);
}
addEventListener('resize', () => closeProjectMenu());
$('#choose-project').addEventListener('click', event => {
  event.stopPropagation();
  if ($('#project-menu').hidden) openProjectMenu(); else closeProjectMenu();
});
document.addEventListener('click', event => { if (!event.target.closest?.('.project-menu-wrap')) closeProjectMenu(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('#project-menu').hidden) closeProjectMenu(); });
function setDangerous(conversationId, enabled) {
  if (!conversationId) { defaultBypassPermissions = enabled; updateComposer(); return; }
  updateConversation(conversationId, item => ({ ...item, dangerouslyBypassPermissions: enabled }));
  if (enabled) approveWaiting(conversationId);
  updateComposer();
}
$('#chat-bypass-permissions').addEventListener('change', event => setDangerous(active()?.id, event.target.checked));
/** The option that allows this one action (never "always", which some agents save to your settings). */
const allowOption = approval => {
  const options = approval.options || [];
  return options.find(option => option.kind === 'allow_once') || options.find(option => String(option.kind || '').startsWith('allow')) || null;
};
/** Answers every unanswered approval question in this chat with Allow. */
function approveWaiting(conversationId) {
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  for (const message of conversation?.messages || []) {
    if (!message.runId || !runs.has(message.runId)) continue;
    for (const part of message.parts || []) {
      const option = part.kind === 'approval' && !part.answer && allowOption(part);
      if (option) void answerApproval(message.runId, part.requestId, { ...option, label: `${option.label || 'Allow'} (automatically)` }).catch(() => {});
    }
  }
}
const CONTINUE_PROMPT = 'Continue where you left off.';
async function continueChat(conversationId = active()?.id) {
  const conversation = store.getState().conversations.find(item => item.id === conversationId);
  if (!conversation || running(conversation.id) || preparingRun) return;
  await runPrompt(conversation, CONTINUE_PROMPT, { display: 'Continue' });
}
$('#continue-button').addEventListener('click', () => void continueChat());
$('#harness-select').addEventListener('change', async event => {
  const selector = event.currentTarget;
  const harness = selector.value;
  const conversation = active();
  if (harness === (conversation?.harness || defaultHarness)) return;
  if (conversation?.messages.length) {
    selector.value = conversation.harness;
    const agent = agentLabelOf(harness);
    const confirmed = await confirmAction({
      title: `Hand off this chat to ${agent}?`,
      description: `${agent} will receive a summary of this conversation when you send your next message. You can keep working in this chat.`,
      confirm: 'Hand off',
    });
    const current = active();
    if (confirmed && current?.id === conversation.id && current.harness === conversation.harness && !preparingRun) {
      takeOverChat(current, harness);
    }
    return;
  }
  defaultBypassPermissions = false;
  if (conversation) updateConversation(conversation.id, item => ({ ...item, harness, model: '', resumeId: null, dangerouslyBypassPermissions: false }));
  else { defaultHarness = harness; defaultModel = ''; render(); }
});
function setModel(model, conversation = active()) {
  if (conversation) updateConversation(conversation.id, item => ({ ...item, model }));
  else { defaultModel = model; render(); }
}
$('#model-select').addEventListener('change', event => {
  if (event.target.value === '__custom__') {
    $('#custom-model-input').value = active()?.model || defaultModel;
    $('#model-dialog').showModal();
    $('#custom-model-input').focus();
    event.target.value = active()?.model || defaultModel;
  } else setModel(event.target.value);
});
$('#custom-model-form').addEventListener('submit', event => {
  event.preventDefault();
  const model = $('#custom-model-input').value.trim();
  if (!model) return;
  const harness = active()?.harness || defaultHarness;
  const current = store.getState().preferences.customModels || {};
  savePreferences({ customModels: { ...current, [harness]: [...new Set([...(current[harness] || []), model])] } });
  setModel(model);
  $('#model-dialog').close();
});
$('#model-cancel').addEventListener('click', () => $('#model-dialog').close());
// Settings is a page with its own list of sections, like System Settings.
function showSettingsSection(name) {
  document.querySelectorAll('.settings-nav-item').forEach(item => {
    const selected = item.dataset.settingsSection === name;
    item.classList.toggle('is-active', selected);
    if (selected) item.setAttribute('aria-current', 'true'); else item.removeAttribute('aria-current');
  });
  document.querySelectorAll('.settings-section').forEach(section => { section.hidden = section.dataset.section !== name; });
  if (name === 'jobs') void loadJobInstructions();
  if (name === 'plugins') renderPluginSettings();
  if (name === 'appearance') showThemePage(true);
  if (name === 'privacy') void privacyPanel.load();
  if (name === 'notifications' && native) void showNotifyState(false);
}
const privacyPanel = initPrivacy({ native, footprint: privacyFootprint, erase: eraseNoaiData, openFolder: revealFolder, toast });
document.querySelectorAll('.settings-nav-item').forEach(item => item.addEventListener('click', () => showSettingsSection(item.dataset.settingsSection)));
// Search across every section: the results take the place of the section list.
const settingsSearch = initSettingsSearch({
  view: $('#view-settings'), input: $('#settings-search'), nav: $('#settings-nav'), results: $('#settings-results'), status: $('#settings-search-status'),
  showSection: showSettingsSection, prepare: () => renderPluginSettings(),
  // Themes come a page at a time: narrow them to the one that was found.
  showChoice: (node, title) => { if (node.closest('#theme-options')) { $('#theme-search').value = title; $('#theme-search').dispatchEvent(new Event('input')); } },
});
function leaveSettings() {
  settingsSearch.clear();
  const back = settingsReturn || { view: 'chat', hash: '' };
  settingsReturn = null;
  // Put back the page's address (e.g. #session=…) without reloading it.
  if (back.hash !== location.hash) history.replaceState({}, '', back.hash || location.pathname);
  setView(back.view);
}
$('#settings-back').addEventListener('click', leaveSettings);
document.addEventListener('keydown', event => {
  // From the search box too, once it's empty.
  if (event.key === 'Escape' && view === 'settings' && (!event.target.closest?.('input, textarea, select') || event.target.id === 'settings-search')) leaveSettings();
});
// ---- Accessibility -------------------------------------------------------------
function showAccessibility(settings = readAccessibility()) {
  $('#text-size').value = String(settings.textSize);
  $('#text-size-value').textContent = `${settings.textSize}%`;
  document.querySelectorAll('input[name="vision"]').forEach(input => { input.checked = input.value === settings.vision; });
  $('#contrast-setting').checked = settings.contrast;
  $('#motion-setting').checked = settings.motion;
}
showAccessibility(applyAccessibility());
$('#text-size').addEventListener('input', event => {
  $('#text-size-value').textContent = `${event.target.value}%`;
  applyAccessibility({ textSize: Number(event.target.value) });
});
$('#text-size-reset').addEventListener('click', () => showAccessibility(applyAccessibility({ textSize: ACCESSIBILITY_DEFAULTS.textSize })));
$('#vision-options').addEventListener('change', event => { showAccessibility(applyAccessibility({ vision: event.target.value })); theme.update(store.getState().preferences); });
$('#contrast-setting').addEventListener('change', event => applyAccessibility({ contrast: event.target.checked }));
$('#motion-setting').addEventListener('change', event => applyAccessibility({ motion: event.target.checked }));
// ⌘+ / ⌘− / ⌘0 change the text size too.
document.addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
  const step = event.key === '=' || event.key === '+' ? 5 : event.key === '-' ? -5 : event.key === '0' ? 0 : null;
  if (step === null) return;
  event.preventDefault();
  const size = step === 0 ? 100 : readAccessibility().textSize + step;
  showAccessibility(applyAccessibility({ textSize: Math.min(150, Math.max(85, size)) }));
});

// The sidebar folds down to a strip of icons; the choice is remembered here.
function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const button = $('#sidebar-collapse');
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', collapsed ? 'Show sidebar' : 'Hide sidebar');
  button.title = `${collapsed ? 'Show' : 'Hide'} sidebar (⌘\\)`;
  const edge = $('#sidebar-edge');
  edge.setAttribute('aria-expanded', String(!collapsed));
  edge.setAttribute('aria-label', collapsed ? 'Show sidebar' : 'Hide sidebar');
  edge.title = button.title;
  try { localStorage.setItem('noai.sidebarCollapsed', collapsed ? '1' : ''); } catch { /* not kept */ }
}
try { setSidebarCollapsed(localStorage.getItem('noai.sidebarCollapsed') === '1'); } catch { setSidebarCollapsed(false); }
$('#sidebar-collapse').addEventListener('click', () => setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed')));
$('#sidebar-edge').addEventListener('click', () => setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed')));
// Icon-only items still say what they are on hover.
document.querySelectorAll('#sidebar .nav-item').forEach(item => { if (!item.title) item.title = item.textContent.trim(); });

// Version under the logo opens the changelog.
$('#version-button').textContent = `v${VERSION}`;
$('#version-button').addEventListener('click', () => showChangelog());
$('#github-link').addEventListener('click', () => void openWebLink('https://github.com/Trimmendous/NoAI').catch(error => toast(String(error), 'error')));
function showChangelog() {
  const body = $('#changelog-body');
  body.replaceChildren(...CHANGELOG.map(entry => {
    const section = element('section', 'changelog-entry');
    const head = element('div', 'changelog-head');
    head.append(element('strong', '', `Version ${entry.version}`), element('span', 'changelog-date', new Date(`${entry.date}T12:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })));
    const list = element('ul');
    for (const note of entry.notes) list.append(element('li', '', note));
    section.append(head, element('h3', '', entry.title), list);
    return section;
  }));
  $('#changelog-dialog').showModal();
  void showBuilds();
}
// Builds published on GitHub, newest first: pick one to install. The newest
// newer one is marked; older ones can be installed to go back.
async function showBuilds() {
  const section = $('#changelog-builds');
  if (!native) { section.hidden = true; return; }
  section.hidden = false;
  section.replaceChildren(element('h3', 'changelog-builds-title', 'Builds'), element('p', 'field-help', 'Checking GitHub for builds…'));
  let releases;
  try { releases = await listReleases(); }
  catch (error) { section.replaceChildren(element('h3', 'changelog-builds-title', 'Builds'), element('p', 'field-help', `Could not check GitHub: ${String(error)}`)); return; }
  if (!releases.length) { section.replaceChildren(element('h3', 'changelog-builds-title', 'Builds'), element('p', 'field-help', 'No builds have been published on GitHub yet.')); return; }
  const list = element('div', 'ui-list changelog-build-list');
  for (const release of releases) {
    const installed = release.latest === VERSION, newer = !!release.level;
    const item = element('div', `changelog-build${newer ? ' is-newer' : ''}${installed ? ' is-installed' : ''}`);
    const copy = element('div', 'changelog-build-copy');
    const date = release.publishedAt ? new Date(release.publishedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    copy.append(element('strong', '', `Version ${release.latest}${release.prerelease ? ' · pre-release' : ''}`),
      element('span', '', [date, installed ? 'Installed' : newer ? `${release.level[0].toUpperCase()}${release.level.slice(1)} update` : 'Older build'].filter(Boolean).join(' · ')));
    if (release.notes?.trim()) {
      const notes = element('details', 'changelog-build-notes');
      notes.append(element('summary', '', 'Release notes'), renderMarkdown(release.notes, 'message-markdown'));
      copy.append(notes);
    }
    item.append(copy);
    if (!installed) {
      const button = element('button', newer ? 'primary-button is-compact' : 'secondary-button is-compact', newer ? `Update to ${release.latest}` : 'Install');
      button.type = 'button';
      button.title = release.asset ? `Download ${release.asset.name} and open it` : 'No installer for this computer: opens the release page';
      button.addEventListener('click', async () => {
        if (!release.asset) { void openWebLink(release.url).catch(error => toast(String(error), 'error')); return; }
        button.disabled = true; button.textContent = 'Downloading…';
        try { const path = await installUpdate(release.asset.id); button.textContent = 'Opened'; toast(`Saved to ${path} and opened. Follow the installer, then restart Noai.`); }
        catch (error) { button.disabled = false; button.textContent = newer ? `Update to ${release.latest}` : 'Install'; toast(`Update failed: ${String(error)}`, 'error'); }
      });
      item.append(button);
    }
    list.append(item);
  }
  section.replaceChildren(element('h3', 'changelog-builds-title', 'Builds'), list);
}
$('#changelog-close').addEventListener('click', () => $('#changelog-dialog').close());

// ---- Updates from GitHub releases -----------------------------------------
// Checked at start-up and every 6 hours. A newer release makes the version tag
// flash (often for major, now and then for minor, rarely for patch) and, unless
// dismissed or snoozed, opens a popup: Dismiss skips that version, Remind me
// later asks again 24 hours later, Update now downloads and opens the installer.
const REMIND_LATER_MS = 24 * 60 * 60 * 1000;
let availableUpdate = null;
const LEVEL_TEXT = { major: 'A major update', minor: 'A minor update', patch: 'A patch update' };
function showUpdateTag() {
  const tag = $('#version-button');
  tag.classList.remove('has-update', 'update-major', 'update-minor', 'update-patch');
  if (!availableUpdate) { tag.title = 'What’s new'; return; }
  tag.classList.add('has-update', `update-${availableUpdate.level}`);
  tag.title = `Noai ${availableUpdate.latest} is available · click to update`;
}
function openUpdateDialog() {
  const update = availableUpdate;
  if (!update) return;
  $('#update-title').textContent = `Noai ${update.latest} is available`;
  $('#update-subtitle').textContent = `${LEVEL_TEXT[update.level] || 'An update'} · you have ${VERSION}`;
  $('#update-notes').replaceChildren(...(update.notes?.trim() ? [renderMarkdown(update.notes, 'message-markdown')] : []));
  $('#update-status').textContent = update.asset ? '' : 'No installer for this computer in this release: Update now opens the release page.';
  $('#update-install').disabled = false;
  $('#update-install').textContent = update.asset ? 'Update now' : 'Open release page';
  if (!$('#update-dialog').open) $('#update-dialog').showModal();
}
function saveUpdatePreference(changes) {
  savePreferences({ updates: { ...store.getState().preferences.updates, ...changes } });
}
async function checkUpdates({ manual = false } = {}) {
  if (!native) { if (manual) toast('Updates are checked in the desktop app.'); return; }
  try {
    const result = await checkForUpdate();
    availableUpdate = result?.level ? result : null;
    showUpdateTag();
    if (!availableUpdate) { if (manual) toast(result?.latest ? `Noai ${VERSION} is the latest version.` : 'No published releases found.'); return; }
    const { dismissedVersion, remindAt } = store.getState().preferences.updates;
    if (manual || (dismissedVersion !== availableUpdate.latest && Date.now() >= remindAt)) openUpdateDialog();
  } catch (error) { if (manual) toast(`Could not check for updates: ${String(error)}`, 'error'); }
}
$('#update-close').addEventListener('click', () => { saveUpdatePreference({ remindAt: Date.now() + REMIND_LATER_MS }); $('#update-dialog').close(); });
$('#update-later').addEventListener('click', () => { saveUpdatePreference({ remindAt: Date.now() + REMIND_LATER_MS }); $('#update-dialog').close(); });
$('#update-dismiss').addEventListener('click', () => { saveUpdatePreference({ dismissedVersion: availableUpdate?.latest || '' }); $('#update-dialog').close(); });
$('#update-dialog').addEventListener('cancel', () => saveUpdatePreference({ remindAt: Date.now() + REMIND_LATER_MS }));
$('#update-install').addEventListener('click', async () => {
  const update = availableUpdate;
  if (!update) return;
  if (!update.asset) { void openWebLink(update.url).catch(error => toast(String(error), 'error')); return; }
  $('#update-install').disabled = true;
  $('#update-status').textContent = `Downloading ${update.asset.name}…`;
  try {
    const path = await installUpdate(update.asset.id);
    $('#update-status').textContent = `Saved to ${path} and opened. Follow the installer, then restart Noai.`;
    $('#update-install').textContent = 'Opened';
  } catch (error) {
    $('#update-status').textContent = `Update failed: ${String(error)}`;
    $('#update-install').disabled = false;
  }
});
setTimeout(() => void checkUpdates(), 4000);
setInterval(() => void checkUpdates(), 6 * 60 * 60 * 1000);

document.addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey)) return;
  if (event.key === '\\') { event.preventDefault(); setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed')); }
  // ⌘D splits the current chat to the right, ⌘⇧D below it.
  if (event.key.toLowerCase() === 'd' && view === 'chat' && workspace) { event.preventDefault(); workspace.splitFocused(event.shiftKey ? 'bottom' : 'right'); }
});
// ---- Help ---------------------------------------------------------------------
helpPanel = initHelp({ nav: $('#help-nav'), article: $('#help-article'), search: $('#help-search'), results: $('#help-results') });
function leaveHelp() {
  const back = helpReturn || { view: 'chat', hash: '' };
  helpReturn = null;
  if (back.hash !== location.hash) history.replaceState({}, '', back.hash || location.pathname);
  setView(back.view);
}
$('#header-help').addEventListener('click', () => setView('help'));
$('#help-back').addEventListener('click', leaveHelp);
$('#help-report').addEventListener('click', () => void openWebLink('https://github.com/Trimmendous/NoAI/issues/new'));
document.addEventListener('keydown', event => {
  const typing = event.target.closest?.('input, textarea, select, [contenteditable="true"]');
  // ? (when not typing) or ⌘/ opens Help; Esc leaves it.
  if ((event.key === '?' && !typing && !event.metaKey && !event.ctrlKey) || ((event.metaKey || event.ctrlKey) && event.key === '/')) {
    event.preventDefault();
    if (view !== 'help') setView('help');
  } else if (event.key === 'Escape' && view === 'help' && !typing) leaveHelp();
});

// ⌘, (Ctrl+, elsewhere) opens Settings, ready to search.
document.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key === ',') { event.preventDefault(); setView('settings'); $('#settings-search').focus(); $('#settings-search').select(); } });

// Waking the computer for jobs. Turning it on may show the system's admin
// prompt once (macOS, Linux); the background service applies it within a minute.
function showWakeStatus(status) {
  const toggle = $('#wake-setting');
  toggle.checked = !!status?.enabled;
  toggle.disabled = !status?.supported;
  $('#wake-detail').textContent = status?.detail || '';
}
async function loadWakeStatus() {
  try { showWakeStatus(await getWakeStatus()); }
  catch (error) { $('#wake-status').textContent = `Could not check wake settings: ${String(error)}`; }
}
$('#wake-setting').addEventListener('change', async event => {
  const toggle = event.target, wanted = toggle.checked, status = $('#wake-status');
  toggle.disabled = true;
  status.textContent = wanted ? 'Waiting for your approval…' : 'Turning off…';
  try {
    showWakeStatus(await setWakeForJobs(wanted));
    status.textContent = wanted ? 'On. The computer will wake a minute before the next job.' : 'Off. Jobs run when the computer is next awake.';
  } catch (error) {
    toggle.checked = !wanted; toggle.disabled = false;
    status.textContent = String(error).replace(/^Error: /, '');
  }
});

// Notifications and the usage budget, kept by the background service.
let automation = null;
const offHoursDays = initOffHours({ host: $('#off-hours-days'), save: saveOffHours });
function showAutomation() {
  if (!automation) return;
  $('#notify-finished').checked = automation.notifyFinished;
  $('#notify-problems').checked = automation.notifyProblems;
  $('#notify-limits').checked = automation.notifyLimits;
  // Off hours: minutes after midnight shown as HH:MM.
  const off = automation.offHours || { enabled: false, startMinute: 1320, endMinute: 420 };
  const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  $('#off-hours-enabled').checked = off.enabled;
  $('#off-hours-times').hidden = !off.enabled || !!off.days;
  $('#off-hours-per-day-row').hidden = !off.enabled;
  $('#off-hours-per-day').checked = !!off.days;
  $('#off-hours-days').hidden = !off.enabled || !off.days;
  $('#off-hours-holidays-row').hidden = !off.enabled;
  $('#off-hours-holidays').checked = !!off.usHolidays;
  offHoursDays.show(off.days || null);
  if (document.activeElement !== $('#off-hours-start')) $('#off-hours-start').value = clock(off.startMinute);
  if (document.activeElement !== $('#off-hours-end')) $('#off-hours-end').value = clock(off.endMinute);
  const on = automation.reservePercent != null;
  $('#budget-setting').checked = on;
  $('#budget-slider-row').hidden = !on;
  const keep = on ? automation.reservePercent : Number($('#budget-reserve').value);
  $('#budget-reserve').value = String(keep);
  $('#budget-value').textContent = `${keep}%`;
  $('#budget-explain').textContent = `Jobs start only while each limit is under ${100 - keep}% used. A job that would start later waits for the limit to reset, and running jobs are never stopped.`;
}
// Notifications and Automation both save here; say so on whichever tab you're on.
const automationStatus = text => { $('#automation-status').textContent = text; $('#notifications-status').textContent = text; };
async function loadAutomation() {
  if (!native) { automationStatus('Open the desktop app to change notifications and the budget.'); return; }
  try { automation = await getAutomation(); showAutomation(); }
  catch (error) { automationStatus(`Could not load: ${String(error)}`); }
}
async function saveAutomation(changes) {
  if (!automation) return;
  const previous = automation;
  automation = { ...automation, ...changes };
  showAutomation();
  try { automation = await setAutomation(automation); showAutomation(); automationStatus('Saved.'); }
  catch (error) { automation = previous; showAutomation(); automationStatus(`Could not save: ${String(error)}`); }
}
$('#notify-finished').addEventListener('change', event => void saveAutomation({ notifyFinished: event.target.checked }));
const minutesOf = value => { const [h, m] = String(value).split(':').map(Number); return Number.isInteger(h) && Number.isInteger(m) ? h * 60 + m : null; };
function saveOffHours(change) {
  const current = automation?.offHours || { enabled: false, startMinute: 1320, endMinute: 420 };
  void saveAutomation({ offHours: { ...current, ...change } });
}
$('#off-hours-enabled').addEventListener('change', event => saveOffHours({ enabled: event.target.checked }));
$('#off-hours-per-day').addEventListener('change', event => {
  const off = automation?.offHours || { startMinute: 1320, endMinute: 420 };
  saveOffHours({ days: event.target.checked ? weekFrom(off) : null });
});
$('#off-hours-holidays').addEventListener('change', event => saveOffHours({ usHolidays: event.target.checked }));
$('#off-hours-start').addEventListener('change', event => { const minute = minutesOf(event.target.value); if (minute !== null) saveOffHours({ startMinute: minute }); });
$('#off-hours-end').addEventListener('change', event => { const minute = minutesOf(event.target.value); if (minute !== null) saveOffHours({ endMinute: minute }); });
$('#notify-problems').addEventListener('change', event => void saveAutomation({ notifyProblems: event.target.checked }));
$('#notify-limits').addEventListener('change', event => void saveAutomation({ notifyLimits: event.target.checked }));
$('#notify-chats').checked = store.getState().preferences.chatNotifications;
$('#notify-chats').addEventListener('change', event => savePreferences({ chatNotifications: event.target.checked }));
const NOTIFY_STATES = {
  on: 'Sent. It should appear in the corner of the screen. Click it to come back here.',
  quiet: 'Sent, but your system is set to show Noai’s notifications without a banner, so they only collect in Notification Center. Open system settings and choose Banners or Alerts for Noai.',
  off: 'Notifications are turned off for Noai. Open system settings and allow them for Noai, then send another test.',
  asking: 'Your system is asking whether Noai may send notifications. Choose Allow, then send another test.',
  unknown: 'Sent. If nothing appeared, allow notifications for Noai in your system settings, and check Focus or Do Not Disturb.',
};
async function showNotifyState(sent) {
  const state = await notificationState().catch(() => 'unknown');
  $('#notify-settings').hidden = !['quiet', 'off'].includes(state);
  if (sent || state === 'quiet' || state === 'off') $('#notify-test-status').textContent = NOTIFY_STATES[state] || NOTIFY_STATES.unknown;
  return state;
}
$('#notify-test').addEventListener('click', () => {
  if (!native) { $('#notify-test-status').textContent = 'Notifications only work in the desktop app.'; return; }
  $('#notify-test-status').textContent = 'Sending…';
  void notifyUser('Noai test notification', 'Notifications work. Click here to go back to Settings.', 'settings:notifications')
    .then(() => showNotifyState(true))
    .catch(error => { $('#notify-test-status').textContent = `Could not send: ${String(error)}`; });
});
$('#notify-settings').addEventListener('click', () => {
  void openNotificationSettings().catch(error => { $('#notify-test-status').textContent = `Could not open settings: ${String(error)}`; });
});
$('#budget-setting').addEventListener('change', event => void saveAutomation({ reservePercent: event.target.checked ? Number($('#budget-reserve').value) : null }));
$('#budget-reserve').addEventListener('input', event => { $('#budget-value').textContent = `${event.target.value}%`; });
$('#budget-reserve').addEventListener('change', event => void saveAutomation({ reservePercent: Number(event.target.value) }));

// Standing instructions for every job run, kept by the background service.
let instructionsLoaded = false;
async function loadJobInstructions() {
  const form = $('#job-instructions-form'), status = $('#job-instructions-status');
  if (!native) { form.querySelectorAll('textarea, button, input').forEach(node => { node.disabled = true; }); status.textContent = 'Open the desktop app to set job instructions.'; return; }
  if (instructionsLoaded) return;
  try {
    const saved = await getJobInstructions();
    $('#job-instructions-recurring').value = saved?.recurring || '';
    $('#job-instructions-one-time').value = saved?.oneTime || '';
    $('#job-instructions-summary-log').checked = saved?.summaryLog !== false;
    instructionsLoaded = true;
    status.textContent = '';
  } catch (error) { status.textContent = `Could not load instructions: ${String(error)}`; }
}
$('#job-instructions-form').addEventListener('input', () => { $('#job-instructions-status').textContent = 'Not saved yet'; });
$('#job-instructions-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('#job-instructions-save'), status = $('#job-instructions-status');
  button.disabled = true; status.textContent = 'Saving…';
  try {
    const saved = await setJobInstructions({ recurring: $('#job-instructions-recurring').value, oneTime: $('#job-instructions-one-time').value, summaryLog: $('#job-instructions-summary-log').checked });
    $('#job-instructions-recurring').value = saved.recurring; $('#job-instructions-one-time').value = saved.oneTime;
    status.textContent = 'Saved. Applies from the next run.';
  } catch (error) { status.textContent = String(error); }
  finally { button.disabled = false; }
});
$('#view-settings').addEventListener('change', event => {
  if (event.target.name === 'palette' && event.target.value === 'custom') {
    // The first time, start from the accent in use now.
    const now = normalizeHex(getComputedStyle(document.documentElement).getPropertyValue('--accent'));
    savePreferences({ palette: 'custom', customAccent: store.getState().preferences.customAccent || now || '#007aff' });
  } else if (['theme', 'palette'].includes(event.target.name)) savePreferences({ [event.target.name]: event.target.value });
});
$('#auto-resume-setting').addEventListener('change', event => savePreferences({ autoResume: event.target.checked }));
$('#ask-approvals-setting').addEventListener('change', event => savePreferences({ askApprovals: event.target.checked }));
$('#background-mode-setting').addEventListener('change', async event => {
  const enabled = event.target.checked;
  try { await setBackgroundMode(enabled); savePreferences({ backgroundMode: enabled }); }
  catch (error) { render(); toast(`Could not change background behavior: ${String(error)}`, 'error'); }
});
$('[data-action="toggle-sidebar"]').addEventListener('click', () => setSidebar(!document.body.classList.contains('sidebar-open')));
$('#sidebar-toggle').addEventListener('click', () => setSidebar(false));
$('#refresh-accounts').addEventListener('click', async () => { await refreshRuntime({ forceCliCheck: true }); await refreshUsage(); void loadModels(active()?.harness || defaultHarness); });

/** A yes/no window. Resolves true only when the user confirms. */
function confirmAction({ title, description, confirm = 'Confirm' }) {
  const dialog = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-description').textContent = description;
  $('#confirm-ok').textContent = confirm;
  return new Promise(resolve => {
    const finish = (answer) => { dialog.removeEventListener('close', onClose); if (dialog.open) dialog.close(); resolve(answer); };
    // A close event from the previous confirmation can arrive after reopening.
    const onClose = () => { if (!dialog.open) finish(false); };
    dialog.addEventListener('close', onClose);
    $('#confirm-ok').onclick = (event) => { event.preventDefault(); finish(true); };
    $('#confirm-cancel').onclick = () => finish(false);
    dialog.showModal();
  });
}

// "Needs attention": the account's setup steps, with copyable commands and a Check again button.
let setupFor = null;
function drawSetup(label, setup) {
  $('#setup-title').textContent = setup.title;
  $('#setup-agent').textContent = label;
  $('#setup-summary').textContent = setup.summary;
  $('#setup-steps').replaceChildren(...setupSteps(setup.steps));
}
/** Numbered steps; a step with a command gets a copyable code line. */
/** `showUrls` writes each link's address out under its text, for lists of sources. */
function setupSteps(steps, { showUrls = false } = {}) {
  return steps.map(step => {
    const item = element('li', '', step.text);
    if (step.url?.startsWith('https://')) {
      const link = element('button', `text-button${showUrls ? ' source-url' : ''}`, showUrls ? step.url : step.text);
      link.type = 'button';
      link.title = step.url;
      link.addEventListener('click', () => void openWebLink(step.url).catch(error => toast(String(error), 'error')));
      if (showUrls) item.append(link);
      else item.replaceChildren(link);
    }
    if (step.command) {
      const line = element('div', 'setup-command');
      const copy = element('button', 'setup-copy', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(step.command); copy.textContent = 'Copied'; }
        catch { copy.textContent = 'Copy unavailable'; }
        setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
      });
      line.append(element('code', '', step.command), copy);
      item.append(line);
    }
    return item;
  });
}
function openSetup(label, setup) {
  setupFor = label;
  drawSetup(label, setup);
  if (!$('#setup-dialog').open) $('#setup-dialog').showModal();
}
$('#setup-close').addEventListener('click', () => $('#setup-dialog').close());
$('#setup-done').addEventListener('click', () => $('#setup-dialog').close());
$('#setup-check').addEventListener('click', async () => {
  const button = $('#setup-check');
  button.disabled = true; button.textContent = 'Checking…';
  try {
    await refreshUsage();
    const snapshot = usage.find(item => item.label === setupFor);
    if (snapshot?.setup) { drawSetup(setupFor, snapshot.setup); toast('Not quite yet. The next step is shown.', 'info'); }
    else { $('#setup-dialog').close(); toast(`${setupFor} is set up.`, 'info'); }
  } finally { button.disabled = false; button.textContent = 'Check again'; }
});

// Clicking an account: how to check it, change it, configure the agent or sign out.
let accountFor = null;
function drawAccount() {
  const provider = buildProviderCards(runtime).find(item => item.id === accountFor);
  if (!provider) return;
  const snapshot = usage.find(item => item.id === provider.id);
  $('#account-title').textContent = `${provider.label} account`;
  // The plan only: never an email or account name.
  $('#account-identity').textContent = snapshot?.plan ? `Plan: ${snapshot.plan}` : '';
  const origin = snapshot ? [snapshot.detail, snapshot.source === 'provider' ? 'From the provider' : snapshot.source, snapshot.fetchedAt ? `checked ${new Date(snapshot.fetchedAt * 1000).toLocaleString()}` : ''].filter(Boolean).join(' · ') : '';
  const sections = [...(snapshot?.setup ? [{ title: snapshot.setup.title, summary: snapshot.setup.summary, steps: snapshot.setup.steps }] : []), ...provider.account, ...(origin || provider.usageSources.length ? [{ title: 'Where these numbers come from', summary: origin, steps: provider.usageSources, sources: true }] : []),
    ...(provider.releases ? [{ ...provider.releases, sources: true }] : [])];
  if (provider.harness && !provider.installed) sections.unshift({ title: 'Not installed', summary: `Noai can\u2019t find the ${provider.label} command on this computer. Install it, then press Check again.`, steps: [] });
  $('#account-sections').replaceChildren(...(sections.length ? sections : [{ title: 'No steps reported', summary: `${provider.label} doesn\u2019t describe its account to Noai.`, steps: [] }]).map(part => {
    const block = element('section', 'account-section');
    block.append(element('h3', '', part.title));
    if (part.summary) block.append(element('p', 'dialog-description', part.summary));
    if (part.steps?.length) { const list = element(part.sources ? 'ul' : 'ol', `setup-steps${part.sources ? ' is-sources' : ''}`); list.append(...setupSteps(part.steps, { showUrls: part.sources })); block.append(list); }
    return block;
  }));
}
function openAccount(provider) {
  accountFor = provider.id;
  drawAccount();
  if (!$('#account-dialog').open) $('#account-dialog').showModal();
}
$('#account-close').addEventListener('click', () => $('#account-dialog').close());
$('#account-done').addEventListener('click', () => $('#account-dialog').close());
$('#account-check').addEventListener('click', async () => {
  const button = $('#account-check');
  button.disabled = true; button.textContent = 'Checking…';
  try { await refreshRuntime(); await refreshUsage(); drawAccount(); }
  finally { button.disabled = false; button.textContent = 'Check again'; }
});

function openPlanLabel(id, label) {
  editAction = { action: 'plan', id };
  $('#edit-title').textContent = `Change ${label} name`;
  $('#edit-description').textContent = 'A name shown on this account, such as your plan. It doesn’t change billing or remaining quota. Leave empty to remove it.';
  $('#edit-label').hidden = false;
  $('#edit-input').required = false;
  $('#edit-input').value = store.getState().preferences.manualPlans[id] || '';
  $('#edit-confirm').textContent = 'Save name';
  $('#edit-dialog').showModal();
}

function openEdit(action, conversation = active()) {
  if (!conversation || running(conversation.id) && action === 'delete') return;
  editAction = { action, id: conversation.id };
  $('#edit-title').textContent = action === 'rename' ? 'Rename conversation' : 'Delete conversation?';
  $('#edit-description').textContent = action === 'rename' ? 'Give this conversation a useful name.' : `This removes “${conversation.title || 'Untitled chat'}” from Noai. Project files and the agent’s own history stay in place.`;
  $('#edit-label').hidden = action === 'delete';
  $('#edit-input').required = action === 'rename';
  $('#edit-input').value = conversation.title;
  $('#edit-confirm').textContent = action === 'rename' ? 'Save name' : 'Delete conversation';
  $('#edit-dialog').showModal();
}
$('#rename-chat').addEventListener('click', () => openEdit('rename'));
$('#delete-chat').addEventListener('click', () => openEdit('delete'));
$('#edit-cancel').addEventListener('click', () => $('#edit-dialog').close());
$('#edit-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!editAction) return;
  if (editAction.action === 'plan') {
    savePreferences({ manualPlans: { ...store.getState().preferences.manualPlans, [editAction.id]: $('#edit-input').value.trim().slice(0, 80) } });
  } else if (editAction.action === 'rename') {
    const title = $('#edit-input').value.trim();
    if (!title) return;
    updateConversation(editAction.id, item => ({ ...item, title }));
  } else if (!running(editAction.id)) {
    store.setState(state => ({ ...state, conversations: state.conversations.filter(item => item.id !== editAction.id), activeConversationId: state.activeConversationId === editAction.id ? null : state.activeConversationId }));
  }
  $('#edit-dialog').close();
  editAction = null;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') setSidebar(false);
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n' && !document.querySelector('dialog[open]')) { event.preventDefault(); newChat(); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) void persistence.flush().catch(() => {}); });


plans = initPlans($('#plans-overview'), { onReset: () => void refreshUsage(), openAccounts: () => setView('accounts') });
// Settings › Automation: recording limit history (on unless turned off here).
$('#limit-tracking-setting').checked = limitTracking();
$('#limit-tracking-setting').addEventListener('change', event => {
  setLimitTracking(event.target.checked);
  limitHistoryPanel.configure({ enabled: limitTracking() });
  plans.render(usage);
  void drawLimitHistory();
});
plans.render(usage);

// ---- Plugins ------------------------------------------------------------------------
function drawPluginThemes(themes) {
  const clean = setPluginThemes(themes);
  document.querySelectorAll('#theme-options .theme-choice.is-plugin').forEach(node => node.remove());
  for (const [key, plugin] of Object.entries(clean)) {
    const label = element('label', 'theme-choice is-plugin');
    const input = element('input');
    input.type = 'radio'; input.name = 'theme'; input.value = key;
    input.checked = store.getState().preferences.theme === key;
    const preview = element('span', 'theme-preview');
    preview.setAttribute('aria-hidden', 'true');
    const colors = plugin.colors;
    preview.style.setProperty('background', plugin.background ? `url("${plugin.background}") center / cover no-repeat, ${colors['--canvas'] || '#222'}` : colors['--canvas'] || '#222');
    const bars = [element('i'), element('i'), element('i')];
    bars[0].style.setProperty('background', colors['--sidebar'] || colors['--surface'] || '#333');
    bars[1].style.setProperty('background', colors['--accent'] || '#888');
    bars[2].style.setProperty('background', colors['--surface'] || '#444');
    preview.append(...bars);
    label.append(input, preview, element('span', 'theme-choice-name', plugin.name));
    if (plugin.subtitle) label.append(element('small', 'theme-choice-subtitle', plugin.subtitle));
    $('#theme-options').append(label);
  }
  showThemePage();
  // A plugin theme that went away falls back to the system look.
  const chosen = store.getState().preferences.theme;
  if (/^plugin:/.test(chosen) && !clean[chosen]) savePreferences({ theme: 'system' });
  else theme.update(store.getState().preferences);
}
// Theme picker: search by name, 12 at a time.
const THEMES_PER_PAGE = 12;
let themePage = 0;
function showThemePage(goToSelected = false) {
  const choices = [...document.querySelectorAll('#theme-options .theme-choice')];
  const query = $('#theme-search').value.trim().toLowerCase();
  const matches = choices.filter(choice => !query || choice.textContent.toLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(matches.length / THEMES_PER_PAGE));
  if (goToSelected) {
    const selected = matches.findIndex(choice => choice.querySelector('input')?.checked);
    if (selected >= 0) themePage = Math.floor(selected / THEMES_PER_PAGE);
  }
  themePage = Math.min(Math.max(0, themePage), pages - 1);
  const shown = new Set(matches.slice(themePage * THEMES_PER_PAGE, (themePage + 1) * THEMES_PER_PAGE));
  for (const choice of choices) choice.hidden = !shown.has(choice);
  const many = choices.length > THEMES_PER_PAGE;
  $('#theme-tools').hidden = !many;
  $('#theme-pages').hidden = pages < 2;
  $('#theme-empty').hidden = matches.length > 0;
  $('#theme-page-label').textContent = `Page ${themePage + 1} of ${pages}`;
  $('#theme-prev').disabled = $('#theme-first').disabled = themePage === 0;
  $('#theme-next').disabled = $('#theme-last').disabled = themePage >= pages - 1;
  $('#theme-count').textContent = query ? `${matches.length} of ${choices.length}` : `${choices.length} themes`;
}
$('#theme-search').addEventListener('input', () => { themePage = 0; showThemePage(); });
$('#theme-prev').addEventListener('click', () => { themePage -= 1; showThemePage(); });
$('#theme-next').addEventListener('click', () => { themePage += 1; showThemePage(); });
$('#theme-first').addEventListener('click', () => { themePage = 0; showThemePage(); });
$('#theme-last').addEventListener('click', () => { themePage = Infinity; showThemePage(); });

async function pluginSendChat({ prompt, chatId, harness, model, title } = {}, pluginId = '') {
  const text = typeof prompt === 'string' ? prompt.trim().slice(0, 100000) : '';
  if (!text) throw new Error('A prompt is required');
  let conversation = chatId ? store.getState().conversations.find(item => item.id === chatId) : null;
  if (chatId && !conversation) throw new Error('No such chat');
  if (conversation && running(conversation.id)) throw new Error('That chat is already working');
  if (!conversation) {
    const agent = harness && getHarness(harness) ? harness : defaultHarness;
    const projectPath = await ensureProject(store.getState().projectPath || null);
    conversation = createConversation({ title: (typeof title === 'string' && title.trim() ? title.trim() : text).slice(0, 80), harness: agent, model: typeof model === 'string' ? model.slice(0, 200) : '', projectPath, dangerouslyBypassPermissions: false, createdBy: pluginId });
    store.setState(state => ({ ...state, conversations: [...state.conversations, conversation] }));
  }
  // Plugins run unattended: nobody may be watching to answer approval questions.
  await runPrompt(conversation, text, { unattended: true });
  return { chatId: conversation.id };
}
/** A plugin may delete only chats it started, and not while they're working. */
function pluginRemoveChat(id, pluginId) {
  const conversation = store.getState().conversations.find(item => item.id === id);
  if (!conversation) return false;
  if (!pluginId || conversation.createdBy !== pluginId) throw new Error('A plugin can only remove chats it started');
  if (running(id)) throw new Error('That chat is still working');
  store.setState(state => ({ ...state, conversations: state.conversations.filter(item => item.id !== id), activeConversationId: state.activeConversationId === id ? null : state.activeConversationId }));
  void persistence.flush().catch(() => {});
  return true;
}
/** Installed agents and the models each offers (listed, configured or added in Noai). */
async function pluginListAgents() {
  const installed = (runtime.harnesses || []).filter(item => item.installed);
  return Promise.all(installed.map(async agent => {
    let listed = [];
    try { listed = await harnessModels(agent.id); } catch { /* the agent default still works */ }
    const models = (Array.isArray(listed) ? listed : []).map(item => typeof item === 'string' ? { id: item, label: item } : { id: item.id, label: item.label || item.id });
    for (const id of store.getState().preferences.customModels?.[agent.id] || []) if (!models.some(item => item.id === id)) models.push({ id, label: id });
    return { id: agent.id, label: getHarness(agent.id)?.label || agent.label || agent.id, models };
  }));
}
pluginHost = initPluginHost({
  native, platform: () => runtime.platform,
  navEl: $('.primary-nav'), viewEl: $('#view-plugin'), workersEl: $('#plugin-workers'),
  setView, getView: () => view, toast,
  onThemes: drawPluginThemes,
  onManage: () => { setView('settings'); showSettingsSection('plugins'); },
  api: {
    list: listPlugins,
    appInfo: () => ({ version: VERSION, theme: document.documentElement.dataset.theme }),
    listChats: () => store.getState().conversations.map(item => ({ id: item.id, title: item.title, harness: item.harness, model: item.model || '', projectPath: item.projectPath || '', updatedAt: item.updatedAt, messageCount: item.messages.length, running: !!running(item.id) })),
    getChat: id => {
      const item = store.getState().conversations.find(entry => entry.id === id);
      if (!item) throw new Error('No such chat');
      return { id: item.id, title: item.title, harness: item.harness, model: item.model || '', projectPath: item.projectPath || '', messages: item.messages.map(message => ({ role: message.role, content: message.content, createdAt: message.createdAt, status: message.status || '', ...(message.finishedAt ? { finishedAt: message.finishedAt } : {}), ...(message.tokens ? { tokens: message.tokens } : {}) })) };
    },
    openChat: id => { if (!store.getState().conversations.some(item => item.id === id)) throw new Error('No such chat'); selectConversation(id); return true; },
    sendChat: pluginSendChat,
    removeChat: pluginRemoveChat,
    listAgents: pluginListAgents,
    listJobs: async () => (await listScheduledTasks()).map(task => ({ id: task.id, title: task.title, status: task.status, harness: task.harness, model: task.model || '', intervalSeconds: task.intervalSeconds || null, nextRunAt: task.nextRunAt || null, lastResult: task.lastResult || null })),
    jobRuns: async id => (await getScheduledTaskRuns(id)).map(run => ({ runId: run.runId, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt || null, result: run.result || null })),
    metricsSummary: async range => {
      const rows = normalizeMetrics((await chatMetrics()).records || []);
      await loadPrices(rows);
      const report = summarizeMetrics(rows, { range }, Date.now() / 1000, knownPrices());
      return { range, tokens: report.tokens, input: report.input, output: report.output, cacheRate: report.cacheRate, cost: report.cost, sessions: report.runs, toolEvents: report.toolCount, calls: outcomeTotals(report.outcomes) };
    },
  },
});
function renderPluginSettings() {
  pluginHost?.renderSettings($('#plugin-settings'), {
    // The agent list catches up in the background; the switch doesn't wait for it.
    setEnabled: async (id, enabled) => { await setPluginEnabled(id, enabled); void refreshRuntime(); },
    createExample: createExamplePlugin,
    installBundled: installBundledPlugin,
    openFolder: openPluginsFolder,
    remove: async id => { await deletePlugin(id); void refreshRuntime(); },
  });
}
void pluginHost.load().then(renderPluginSettings);

// ⌘K: every action in one searchable list, plugin commands included.
const palette = initPalette({
  dialog: $('#palette-dialog'), input: $('#palette-input'), list: $('#palette-list'),
  getCommands: () => [
    { key: 'new-chat', title: 'New chat', hint: '⌘N', run: newChat },
    // Chats are opened from here, the tabs, or Sessions; the sidebar has no list.
    ...[...store.getState().conversations].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt.localeCompare(a.updatedAt)).slice(0, 30)
      .map(item => ({ key: `chat-${item.id}`, title: item.title || 'Untitled chat', hint: `${item.pinned ? 'Pinned chat' : 'Chat'} · ${relativeTime(Date.parse(item.updatedAt) / 1000)}`, run: () => selectConversation(item.id) })),
    ...(active() ? [
      { key: 'rename-chat', title: 'Rename this chat', hint: 'Double-click its tab', run: () => { setView('chat'); requestAnimationFrame(() => document.querySelector('.chat-tab.is-active .chat-tab-open')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))); } },
      { key: 'pin-chat', title: active().pinned ? 'Unpin this chat' : 'Pin this chat', run: () => updateConversation(active().id, item => ({ ...item, pinned: !item.pinned })) },
      { key: 'dangerous', title: active().dangerouslyBypassPermissions ? 'Stop bypassing permissions in this chat' : 'Bypass permissions in this chat', hint: 'Takes effect now, even mid-reply', run: () => setDangerous(active().id, !active().dangerouslyBypassPermissions) },
      ...(!running(active().id) && active().messages.length ? [{ key: 'continue-chat', title: 'Continue this chat', hint: 'Run again without a new message', run: () => void continueChat(active().id) }] : []),
    ] : []),
    ...[['home', 'Dashboard'], ['chat', 'Chat'], ['jobs', 'Jobs'], ['digest', 'Digest'], ['sessions', 'Sessions'], ['accounts', 'Accounts'], ['models', 'Models'], ['settings', 'Settings']]
      .map(([id, title]) => ({ key: `go-${id}`, title: `Go to ${title}`, run: () => setView(id) })),
    { key: 'split-right', title: 'Split chat right', hint: '⌘D', run: () => { setView('chat'); workspace?.splitFocused('right'); } },
    { key: 'split-down', title: 'Split chat down', hint: '⇧⌘D', run: () => { setView('chat'); workspace?.splitFocused('bottom'); } },
    ...(active() ? [{ key: 'tear-off', title: 'Open this chat in a new window', run: () => tearOff(active().id) }] : []),
    { key: 'sidebar', title: 'Show or hide the sidebar', hint: '⌘\\', run: () => setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed')) },
    { key: 'changelog', title: 'What’s new', run: showChangelog },
    { key: 'check-updates', title: 'Check for updates', run: () => void checkUpdates({ manual: true }) },
    { key: 'tour', title: 'Take the tour', hint: 'A walk through every page, with sample data', run: () => void tour.start() },
    // Every setting (not each single theme), opened in place.
    ...settingsSearch.index().filter(entry => !entry.option && entry.crumb !== 'Settings').map((entry, index) => ({ key: `setting-${index}`, title: entry.title, hint: `Settings › ${entry.crumb}`, run: () => { setView('settings'); settingsSearch.reveal(entry); } })),
    ...HELP_SECTIONS.map(section => ({ key: `help-${section.id}`, title: `Help: ${section.title}`, hint: section.subtitle, run: () => { setView('help'); void helpPanel?.open(section.id); } })),
    ...(pluginHost?.commands() || []).filter(command => command.context !== 'chat' || active()).map(command => ({
      key: `plugin-${command.key}`, title: command.title, hint: command.plugin.name,
      run: () => pluginHost.run(command, command.context === 'chat' ? { chatId: active()?.id } : {}),
    })),
  ],
});
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') { event.preventDefault(); palette.open(); }
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'n') { event.preventDefault(); newChat(); }
});

// ---- Chats in their own windows --------------------------------------------
function chatWindowPayload(conversation) {
  const run = running(conversation.id);
  return {
    id: conversation.id, title: conversation.title, harness: conversation.harness,
    agent: getHarness(conversation.harness)?.label || conversation.harness, model: conversation.model || '',
    project: conversation.projectPath ? basename(conversation.projectPath) : '',
    messages: conversation.messages, projectPath: conversation.projectPath || '', running: !!run, queued: conversation.queue?.length || 0, resumeId: conversation.resumeId || '', context: conversation.context || null,
    // The composer's controls, mirrored: bypass, model, Continue and the queue.
    dangerous: !!conversation.dangerouslyBypassPermissions, bypassLabel: `Dangerously bypass permissions for ${getHarness(conversation.harness)?.label || conversation.harness}`,
    bypassDescription: bypassDescription(conversation.harness, run, !!conversation.dangerouslyBypassPermissions),
    models: modelChoices(conversation.harness, conversation.model || ''), modelLocked: !!run || preparingRun,
    canContinue: native && conversation.messages.length > 0 && !run && !preparingRun && !!runtime.harnesses.find(item => item.id === conversation.harness)?.installed,
    queue: (conversation.queue || []).map(entry => ({ id: entry.id, text: entry.text })), queuePaused: !!conversation.queuePaused, sendNowId: run?.sendNowId || null, stopping: !!run?.stopping,
    status: run?.waiting ? waitLine(run) : run ? 'Working in your project · You can stop at any time.' : 'Enter to send · Shift + Enter for a new line',
  };
}
function syncChatWindows(force = false) {
  for (const [id, last] of detachedChats) {
    const conversation = store.getState().conversations.find(item => item.id === id);
    if (conversation) void refreshContext(conversation);
    if (conversation && native && !modelCatalog.has(conversation.harness) && !loadingModels.has(conversation.harness)) void loadModels(conversation.harness);
    const payload = conversation ? chatWindowPayload(conversation) : null;
    const signature = JSON.stringify(payload);
    if (!force && signature === last) continue;
    detachedChats.set(id, signature);
    void sendToChatWindow(id, payload).catch(() => {});
  }
}
async function tearOff(id, x = null, y = null) {
  const conversation = store.getState().conversations.find(item => item.id === id);
  if (!conversation || !native) return;
  try {
    await openChatWindow(id, conversation.title, x, y);
    detachedChats.set(id, '');
    render();
  } catch (error) { toast(`Could not open a window for this chat: ${String(error)}`, 'error'); }
}
function dock(id) {
  if (!detachedChats.delete(id)) return;
  void closeChatWindow(id).catch(() => {});
}
if (native) {
  await listenChatWindows(async ({ id, action, prompt, runId, requestId, option, title, enabled, model, entryId }) => {
    if (!detachedChats.has(id)) return;
    const conversation = store.getState().conversations.find(item => item.id === id);
    if (action === 'ready') { detachedChats.set(id, ''); syncChatWindows(); }
    else if (action === 'send' && conversation && typeof prompt === 'string' && prompt.trim()) {
      if (running(id)) enqueue(id, prompt.trim().slice(0, 100000));
      else await runPrompt(conversation, prompt.trim().slice(0, 100000));
    }
    else if (action === 'stop') await stopConversation(id);
    else if (action === 'compact') await compactConversation(id);
    else if (action === 'approve' && typeof runId === 'string' && option && typeof option.id === 'string') await answerApproval(runId, requestId, option).catch(() => {});
    else if (action === 'clear' && !running(id)) freshSession(id, 'Context cleared. The agent starts fresh from the next message.'); // confirmed in that window
    else if (action === 'dock') { dock(id); workspace?.openInTab(id); }
    else if (action === 'rename' && conversation && typeof title === 'string' && title.trim()) updateConversation(id, item => ({ ...item, title: title.replace(/\s+/g, ' ').trim().slice(0, 120) }));
    else if (action === 'dangerous' && conversation && typeof enabled === 'boolean') setDangerous(id, enabled);
    else if (action === 'model' && conversation && typeof model === 'string' && !running(id) && !preparingRun) setModel(model.slice(0, 200), conversation);
    else if (action === 'continue' && conversation) await continueChat(id);
    else if (action === 'unqueue' && typeof entryId === 'string') unqueue(id, entryId);
    else if (action === 'send-next' && conversation && !running(id)) await sendNextQueued(id);
    else if (action === 'send-now' && typeof entryId === 'string' && running(id) && !running(id).stopping && conversation?.queue?.some(entry => entry.id === entryId)) await stopConversation(id, entryId);
  }, id => { if (detachedChats.delete(id)) render(); });
}

workspace = initWorkspace({
  isDetached: id => detachedChats.has(id),
  onTearOff: (id, x, y) => void tearOff(id, x, y),
  onShowDetached: id => void focusChatWindow(id).catch(() => {}),
  onDock: dock,
  layoutEl: $('#chat-layout'), tabsEl: $('#chat-tabs'),
  dock: { home: $('#chat-dock-home'), messages: $('#messages'), welcome: $('#chat-welcome'), composer: $('.composer-dock') },
  getState: () => store.getState(),
  titleOf: conversation => conversation.title,
  onRename: (id, title) => updateConversation(id, item => ({ ...item, title })),
  onTogglePin: id => updateConversation(id, item => ({ ...item, pinned: !item.pinned })),
  isRunning: id => !!running(id),
  needsYou: id => chatState(id) === 'needs-you',
  onFocus: id => { store.setState(state => ({ ...state, activeConversationId: id })); if (view !== 'chat') setView('chat'); },
  onNewChat: newChat,
});
chatTree = initChatTree($('#chat-tree'), {
  conversations: () => store.getState().conversations,
  activeId: () => store.getState().activeConversationId,
  stateOf: chatState, runningMessage, agentLabel: agentLabelOf,
  open: selectConversation, newChat,
  onToggle: hidden => $('#view-chat').classList.toggle('tree-hidden', hidden),
  // Pinned chats and your own groups.
  groups: () => store.getState().preferences.chatGroups || [],
  onPin: (id, pinned) => updateConversation(id, item => ({ ...item, pinned })),
  onMove: (id, groupId) => updateConversation(id, item => ({ ...item, groupId: groupId || null })),
  onCreateGroup: name => {
    const id = newGroupId();
    store.setState(state => ({ ...state, preferences: { ...state.preferences, chatGroups: [...(state.preferences.chatGroups || []), { id, name: name.slice(0, 60) }] } }));
    return id;
  },
  onRenameChat: (id, title) => updateConversation(id, item => ({ ...item, title: title.slice(0, 120) })),
  onDeleteChat: id => openEdit('delete', store.getState().conversations.find(item => item.id === id)),
  // Several selected chats: one confirmation, running chats are left alone.
  onDeleteChats: async ids => {
    const chats = store.getState().conversations.filter(item => ids.includes(item.id) && !running(item.id));
    if (!chats.length) return;
    if (chats.length === 1) { openEdit('delete', chats[0]); return; }
    const names = chats.slice(0, 3).map(item => `“${item.title || 'Untitled chat'}”`).join(', ');
    if (!await confirmAction({ title: `Delete ${chats.length} chats?`, description: `This removes ${names}${chats.length > 3 ? ` and ${chats.length - 3} more` : ''} from Noai. Project files and the agents’ own history stay in place.`, confirm: `Delete ${chats.length} chats` })) return;
    const gone = new Set(chats.filter(item => !running(item.id)).map(item => item.id));
    store.setState(state => ({ ...state, conversations: state.conversations.filter(item => !gone.has(item.id)), activeConversationId: gone.has(state.activeConversationId) ? null : state.activeConversationId }));
    toast(`Deleted ${gone.size} chats.`);
  },
  onRenameGroup: (id, name) => store.setState(state => ({ ...state, preferences: { ...state.preferences, chatGroups: (state.preferences.chatGroups || []).map(group => group.id === id ? { ...group, name: name.slice(0, 60) } : group) } })),
  // Deleting a group keeps its chats: they go back to their project.
  onDeleteGroup: id => store.setState(state => ({
    ...state,
    preferences: { ...state.preferences, chatGroups: (state.preferences.chatGroups || []).filter(group => group.id !== id) },
    conversations: state.conversations.map(item => item.groupId === id ? { ...item, groupId: null } : item),
  })),
});
$('#view-chat').classList.toggle('tree-hidden', chatTree.isHidden());
handoffsPanel = initHandoffs($('#handoffs'), {
  active, conversations: () => store.getState().conversations,
  agents: () => (runtime.harnesses || []).filter(agent => agent.installed).map(agent => ({ id: agent.id, label: agentLabelOf(agent.id) })),
  agentLabel: agentLabelOf, open: selectConversation, isRunning: id => !!running(id),
  sendToNew: handoffToNew, sendToChat: handoffToChat, takeOver: takeOverChat,
  onClose: () => showHandoffs(false),
});
$('#handoffs-toggle').addEventListener('click', () => showHandoffs($('#handoffs').hidden));
try { if (localStorage.getItem('noai.handoffsOpen') === '1') showHandoffs(true); } catch { /* closed */ }

render();
try { await listenRunEvents(onRunEvent); }
catch (error) { persistenceAvailable = false; toast(`Cannot receive agent responses: ${String(error)}`, 'error'); }
// Detecting agents can take a while; Skip lets the app open while it finishes.
splash.step(0.45, 'Detecting local agents…', { until: 0.85 });
const detected = refreshRuntime().then(() => { if (view === 'home') void metricsPanel.refresh(); });
await Promise.race([detected, splash.skipped]);
splash.step(0.9, 'Loading your jobs…');
try { await setBackgroundMode(store.getState().preferences.backgroundMode); }
catch (error) { toast(`Background mode is unavailable: ${String(error)}`, 'error'); }
await Promise.race([refreshJobs(), splash.skipped]);
// ---- First-run tour: every page with sample data; ~/.noai/tour.json keeps it from opening again ----
const TOUR_LIST_OF = { session: 'sessions', 'session-conversation': 'sessions', job: 'jobs', 'job-conversation': 'jobs', insight: 'home', plugin: 'home' };
let tourReturn = null;
const tour = initTour({
  go: step => { setView(step.view); if (step.view === 'settings') showSettingsSection(step.section || 'appearance'); },
  onStart: () => { tourReturn = view; setDemoBridge(createDemoBridge()); metricsCache = null; },
  onEnd: () => {
    setDemoBridge(null);
    metricsCache = null;
    const back = TOUR_LIST_OF[tourReturn] || tourReturn || 'home';
    tourReturn = null;
    setView(back);
    if (back === 'settings') showSettingsSection('appearance');
    void refreshJobsBadge();
  },
  save: (outcome, step) => setTour(outcome, step),
});
$('#tour-replay').addEventListener('click', () => void tour.start());
// Here, after jobs load, so a click that opened Noai finds its chat or job.
void listenNotificationClicks(openNotificationTarget).catch(() => {});
void splash.done().then(async () => {
  try { if (!(await getTour()).seen) await tour.start(); }
  catch (error) { console.error('Cannot read the tour state:', String(error)); }
});
// Plugins hear when a job's run finishes ("job.finished").
const jobRunsSeen = new Map();
async function noteJobForPlugins(task) {
  if (!pluginHost || !task?.id || !task.lastRunId || !task.lastResult || jobRunsSeen.get(task.id) === task.lastRunId) return;
  try {
    const run = (await getScheduledTaskRuns(task.id)).find(run => run.runId === task.lastRunId);
    if (!run?.finishedAt || run.result !== task.lastResult || jobRunsSeen.get(task.id) === run.runId) return;
    jobRunsSeen.set(task.id, run.runId);
    pluginHost.emit('job.finished', { jobId: task.id, title: task.title, status: run.status, result: run.result }, 'jobs:read');
  } catch { /* job history unavailable */ }
}
async function refreshJobsBadge() { try { updateJobsBadge(await listScheduledTasks()); } catch { /* jobs unavailable */ } }
try { const found = await listScheduledTasks(); found.forEach(task => { if (task.lastRunId) jobRunsSeen.set(task.id, task.lastRunId); }); if (native) updateJobsBadge(found); } catch { /* jobs unavailable */ }
try { await listenScheduledTasks(task => {
  void noteJobForPlugins(task);
  if (!['jobs', 'job', 'job-conversation'].includes(view)) void refreshJobsBadge();
  if (['jobs', 'job', 'job-conversation'].includes(view)) void scheduledTasks.refresh(); if (view === 'digest') void digestPanel.refresh();
  else if (task?.kind === 'digest') void digestPanel.checkUnread(); }); }
catch (error) { toast(`Job updates are unavailable: ${String(error)}`, 'error'); }
void digestPanel.checkUnread();
try {
  for (const item of await activeRuns()) {
    const conversation = store.getState().conversations.find(chat => chat.id === item.conversationId);
    const message = conversation?.messages.find(message => message.runId === item.runId && message.role === 'assistant');
    if (message && !runs.has(item.runId)) {
      runs.set(item.runId, { ...item, messageId:message.id, harness:item.harness || conversation.harness });
      updateConversation(conversation.id, chat => ({...chat, messages:chat.messages.map(saved => saved.id === message.id ? {...saved,status:'streaming',queueReason:item.queueReason || null} : saved)}));
    }
  }
  await connectEvents();
} catch (error) { toast(`Cannot reconnect to agent output: ${String(error)}`, 'error'); }
void refreshUsage();
let lastCalendarDay = new Date().toDateString();
function refreshCalendar() {
  if (document.hidden) return;
  const day = new Date().toDateString();
  if (day === lastCalendarDay) return;
  lastCalendarDay = day;
  if (view === 'digest') void digestPanel.refresh();
  if (view === 'insight') void insights.render(true);
  if (['jobs', 'job', 'job-conversation'].includes(view)) void scheduledTasks.refresh();
}
document.addEventListener('visibilitychange', refreshCalendar);
setInterval(() => {
  refreshCalendar();
  if (!document.hidden && ['jobs', 'job', 'job-conversation'].includes(view)) void scheduledTasks.refresh();
  if (!document.hidden && view === 'home') void metricsPanel.refresh({ quiet: true });
  if (!document.hidden && (jobs.some(job => ['waiting', 'running'].includes(job.status)))) void refreshJobs();
}, 30000);
setInterval(() => {
  if (document.hidden) return;
  if (running()?.waiting) updateComposer();
}, 1000);
setInterval(() => { if (['accounts', 'home'].includes(view) && !document.hidden) void refreshUsage(); }, 120000);
setInterval(() => {
  if (!document.hidden) void refreshRuntime();
}, CLI_CHECK_INTERVAL);

// Native close waits for the final workspace write instead of losing debounced edits.
if (native && window.__TAURI__.window?.getCurrentWindow) {
  let closing = false;
  const currentWindow = window.__TAURI__.window.getCurrentWindow();
  await currentWindow.onCloseRequested(async event => {
    if (closing) return;
    event.preventDefault();
    try {
      await persistence.flush();
      if (store.getState().preferences.backgroundMode) await currentWindow.hide();
      else { closing = true; await currentWindow.close(); }
    }
    catch { toast('Could not save before closing. Please try again.', 'error'); }
  });
}

void sessionsPanel.route();

// Going on or offline changes what the composer says about the chosen agent.
addEventListener('online', () => render());
addEventListener('offline', () => render());
