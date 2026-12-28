const PREVIEW_STORAGE_KEY = 'noai.workspace.v1';

function tauri() {
  return globalThis.window?.__TAURI__ ?? null;
}

export function isNative() {
  return typeof tauri()?.core?.invoke === 'function';
}

// The tour swaps in sample data: reads it answers come from it, changes are refused,
// anything else (agents, models, settings) still reaches the app.
let demo = null;
const DEMO_CHANGES = /^(create_|edit_|cancel_|retry_|pause_|stop_scheduled|resume_scheduled|delete_|set_digest|run_digest_now|start_run|run_chat_command|set_scheduled_task_auto_resume)/;
/** Answers reads from `handler(command, args)` (return undefined to pass through); null turns it off. */
export function setDemoBridge(handler) { demo = typeof handler === 'function' ? handler : null; }
export function demoActive() { return !!demo; }
const live = command => isNative() || (!!demo && demo(command, {}) !== undefined);

async function invoke(command, args) {
  if (demo) {
    const answer = demo(command, args);
    if (answer !== undefined) return structuredClone(answer);
    if (DEMO_CHANGES.test(command)) throw new Error('This is the tour’s sample data, so nothing was changed. Finish or skip the tour to use your own.');
  }
  if (!isNative()) throw new Error('This action requires the Noai desktop app.');
  try { return await tauri().core.invoke(command, args); }
  catch (error) {
    // The background service predates this app (it keeps running across rebuilds).
    if (/unknown variant/.test(String(error))) throw new Error('The Noai background service is older than this app, so it doesn’t know this action yet. Quit and reopen Noai to update it (it waits for running jobs to finish first).');
    throw error;
  }
}

export async function runtimeStatus() {
  if (isNative()) return invoke('runtime_status');
  return {
    platform: 'browser',
    // Agents are discovered by the desktop app; the browser preview has none.
    harnesses: [],
  };
}

export async function loadWorkspace() {
  if (isNative()) return invoke('load_workspace');
  try {
    const value = globalThis.localStorage?.getItem(PREVIEW_STORAGE_KEY);
    return value ? JSON.parse(value) : null;
  } catch (error) {
    throw new Error('Cannot load browser preview workspace.', { cause: error });
  }
}

export async function saveWorkspace(workspace) {
  if (isNative()) return invoke('save_workspace', { workspace });
  try {
    if (!globalThis.localStorage) throw new Error('localStorage is unavailable');
    globalThis.localStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(workspace));
  } catch (error) {
    throw new Error('Browser preview storage is unavailable.', { cause: error });
  }
}

export async function chooseProject() {
  return invoke('choose_project');
}

export async function startRun(request) {
  return invoke('start_run', { request });
}

export async function cancelRun(runId) {
  return invoke('cancel_run', { runId });
}

export async function listenRunEvents(callback) {
  if (typeof callback !== 'function') throw new TypeError('Run event callback must be a function');
  if (!isNative()) return () => {};
  const listen = tauri()?.event?.listen;
  if (typeof listen !== 'function') throw new Error('Tauri event bridge is unavailable.');
  return listen('noai:run', (event) => callback(event.payload));
}

/** Every account's usage, or only `provider`'s. */
export async function providerUsage(provider = null) {
  return live('get_provider_usage') ? invoke('get_provider_usage', provider ? { provider } : {}) : [];
}

/** The agent's own slash commands for the composer's "/" menu: { commands, askingOnly } or null. */
export async function agentCommands(harness, project) { return isNative() ? invoke('get_agent_commands', { harness, project: project || null }) : null; }
export async function harnessModels(harness) {
  return live('get_harness_models') ? invoke('get_harness_models', { harness }) : [];
}

export async function resumeJobs() {
  return live('get_resume_jobs') ? invoke('get_resume_jobs') : [];
}

/** Tries a waiting run again within a few seconds instead of at its retry time. */
export async function retryResumeJob(jobId) {
  return invoke('retry_resume_job', { jobId });
}

export async function cancelResumeJob(jobId) {
  return invoke('cancel_resume_job', { jobId });
}

export async function setBackgroundMode(enabled) {
  if (isNative()) return invoke('set_background_mode', { enabled });
}

export async function ensureProject(projectPath = null) {
  return invoke('ensure_project', { projectPath });
}
export async function listScheduledTasks() {
  return live('list_scheduled_tasks') ? invoke('list_scheduled_tasks') : [];
}
export async function createScheduledTask(input) {
  return invoke('create_scheduled_task', { input });
}
export async function cancelScheduledTask(id) {
  return invoke('cancel_scheduled_task', { id });
}
/** Ends a job's current run only: asks the agent to stop, or kills it with `force`. */
export async function stopScheduledRun(id, force) { return invoke('stop_scheduled_run', { id, force }); }
export async function pauseScheduledTask(id) { return invoke('pause_scheduled_task', { id }); }
export async function resumeScheduledTask(id) { return invoke('resume_scheduled_task', { id }); }
export async function getScheduledTaskRuns(id) {
  return live('get_scheduled_task_runs') ? invoke('get_scheduled_task_runs', { id }) : [];
}
export async function listenScheduledTasks(callback) {
  if (!isNative()) return () => {};
  return tauri().event.listen('noai:scheduled-task', event => callback(event.payload));
}

export async function connectEvents() { if (isNative()) return invoke('connect_events'); }
export async function activeRuns() { return live('get_active_runs') ? invoke('get_active_runs') : []; }

/** API list prices for `[{ harness, model }]`: { models: { 'harness/model': { kind: 'priced', listed, price } | { kind: 'free' } | { kind: 'unknown' } }, fetched }. */
export async function modelPrices(models) { return live('get_model_prices') ? invoke('get_model_prices', { models }) : { models: {}, fetched: 0 }; }
export async function activityMetrics() { return live('get_activity_metrics') ? invoke('get_activity_metrics') : {records:[]}; }

export async function listLocalSessions() { return live('list_local_sessions') ? invoke('list_local_sessions') : {sessions:[]}; }
export async function getLocalSession(id, offset = 0) { return invoke('get_local_session', {id, offset}); }
/** A chat's or job run's session in local history (context fill, compactions); null when not found. */
export async function findLocalSession(harness, sessionId) { return isNative() && harness && sessionId ? invoke('find_local_session', {harness, sessionId}) : null; }

export async function editScheduledTask(id, input, expectedLastRunId) { return invoke('edit_scheduled_task', {id, input, expectedLastRunId}); }

export async function retryScheduledTask(id, startAt, expectedLastRunId) { return invoke('retry_scheduled_task', {id, startAt, expectedLastRunId}); }

export async function openWebLink(url) { if (isNative()) return invoke('open_web_link', { url }); window.open(url, '_blank', 'noopener'); }

export async function getDigest() { return live('get_digest') ? invoke('get_digest') : { task: null, runs: [] }; }
export async function setDigest(input) { return invoke('set_digest', { input }); }
export async function getJobInstructions() { return live('get_job_instructions') ? invoke('get_job_instructions') : { recurring: '', oneTime: '' }; }
export async function setJobInstructions(input) { return invoke('set_job_instructions', { input }); }
export async function getWakeStatus() { return live('get_wake_status') ? invoke('get_wake_status') : { supported: false, enabled: false, detail: 'Open the desktop app to manage sleep and wake.' }; }
export async function setWakeForJobs(enabled) { return invoke('set_wake_for_jobs', { enabled }); }
export async function openChatWindow(conversationId, title, x = null, y = null) { return invoke('open_chat_window', { conversationId, title, x, y }); }
export async function focusChatWindow(conversationId) { return invoke('focus_chat_window', { conversationId }); }
export async function closeChatWindow(conversationId) { return invoke('close_chat_window', { conversationId }); }
/** Messages between the main window and chats in their own windows. */
export async function listenChatWindows(onAction, onClosed) {
  if (!isNative()) return;
  await tauri().event.listen('noai:chat-window-action', event => onAction(event.payload || {}));
  await tauri().event.listen('noai:chat-window-closed', event => onClosed(String(event.payload || '')));
}
/** Commands run from a chat's code blocks: whether this system can, and the running ones' output. */
export async function canRunCommands() { return isNative() ? invoke('can_run_chat_commands') : false; }
export async function runCommand({ id, script, shell, folder }) { return invoke('run_chat_command', { id, script, shell, folder }); }
export async function typeIntoCommand(id, text) { return invoke('type_into_chat_command', { id, text }); }
export async function stopCommand(id) { return invoke('stop_chat_command', { id }); }
export async function listenCommands(callback) { return tauri().event.listen('noai:chat-command', event => callback(event.payload)); }
export async function sendToChatWindow(conversationId, chat) { if (isNative()) return tauri().event.emitTo(`chat-${conversationId}`, 'noai:chat-window-sync', { id: conversationId, chat }); }
export async function listPlugins() { return live('list_plugins') ? invoke('list_plugins') : []; }
export async function setPluginEnabled(id, enabled) { return invoke('set_plugin_enabled', { id, enabled }); }
export async function createExamplePlugin() { return invoke('create_example_plugin'); }
/** Adds a plugin that ships with Noai (e.g. 'showdown') to ~/.noai/plugins. */
export async function installBundledPlugin(id) { return invoke('install_bundled_plugin', { id }); }
export async function deletePlugin(id) { return invoke('delete_plugin', { id }); }
export async function openPluginsFolder() { return invoke('open_plugins_folder'); }
export async function getAutomation() { return live('get_automation') ? invoke('get_automation') : { notifyFinished: true, notifyProblems: true, notifyLimits: true, reservePercent: null, offHours: { enabled: false, startMinute: 1320, endMinute: 420 } }; }
export async function setAutomation(input) { return invoke('set_automation', { input }); }
/** Go / Wait / Stop per agent: { [harness]: { light, until?, reason, manual, since } }. */
export async function getRateGates() { return live('get_rate_gates') ? invoke('get_rate_gates') : {}; }
export async function setRateGate(harness, light) { return invoke('set_rate_gate', { harness, light }); }
/** Limits you set per agent: { [harness]: { limits: [...], windows: [{ limitId, label, usedPercent, remaining, limit, resetsAt, ... }] } }. */
export async function getCustomLimits() { return live('get_custom_limits') ? invoke('get_custom_limits') : {}; }
export async function setCustomLimits(harness, limits) { return invoke('set_custom_limits', { harness, limits }); }
export async function resetCustomLimit(harness, id) { return invoke('reset_custom_limit', { harness, id }); }
export async function openSummaryWindow(dirs, title) { return invoke('open_summary_window', { dirs, title }); }
export async function readSummary(dirs) { return live('read_summary') ? invoke('read_summary', { dirs }) : null; }
export async function runDigestNow() { return invoke('run_digest_now'); }

/** The newest GitHub release and whether it's newer than this build (`level`: major, minor, patch or null). */
export async function checkForUpdate() { return live('check_for_update') ? invoke('check_for_update') : null; }
/** Downloads a release installer to ~/Downloads and opens it; returns the saved path. */
export async function installUpdate(assetId) { return invoke('install_update', {assetId}); }
export async function listReleases() { return live('list_releases') ? invoke('list_releases') : []; }
/** A desktop notification (Notification Center, notify-send, a Windows toast). Clicking it opens `target` (`chat:<id>`, `job:<id>`, `jobs`, `digest`, `accounts`). */
export async function notifyUser(title, body, target = '') { if (isNative()) await invoke('notify_user', {title, body, target}); }
/** Whether the system shows Noai's notifications: 'on', 'quiet' (no banners), 'off', 'asking' or 'unknown'. */
export async function notificationState() { return isNative() ? invoke('notification_state') : 'unknown'; }
/** The system's notification settings, open at Noai where possible. */
export async function openNotificationSettings() { return invoke('open_notification_settings'); }
/** Calls back with the target of each notification from this app that you click (macOS). */
export async function listenNotificationClicks(callback) {
  if (isNative()) await tauri().event.listen('noai:notification-click', event => callback(String(event.payload || '')));
}
/** Settings › Privacy: what Noai keeps on this computer ({ items: [{ id, label, path, folder, bytes, count, optional }], wakeHelper }). */
export async function privacyFootprint() { return invoke('privacy_footprint'); }
/** Stops the background service, deletes everything Noai keeps and quits. Resolves with { removed, problems }. */
export async function eraseNoaiData(includeWorkspaces) { return invoke('erase_noai_data', { includeWorkspaces }); }
/** Shows a working directory in the file manager (existing folders only). */
export async function openWorkingDirectory(path) { return invoke('open_working_directory', {path}); }
/** Answers a chat's approval question with one of its options (Allow, Deny…). */
export async function respondApproval(runId, requestId, optionId) { return invoke('respond_approval', {runId, requestId, optionId}); }
/** The system print dialog for this window, where the page can be saved as a PDF. */
export async function printPage() { if (isNative()) return invoke('print_page'); window.print(); }

export async function checkCliReleases(installed) {
  return live('check_cli_releases') ? invoke('check_cli_releases', { installed }) : [];
}

export async function updateInstalledCli(id) { return invoke('update_installed_cli', { id }); }

// ---- First-run tour (state in ~/.noai/tour.json; localStorage in the browser preview) ----
const TOUR_KEY = 'noai.tour.v1';
/** `{ seen, outcome, step, at }` — `seen` stops the tour opening by itself. */
export async function getTour() {
  if (isNative()) return invoke('get_tour');
  try { return { seen: false, ...JSON.parse(globalThis.localStorage?.getItem(TOUR_KEY) || '{}') }; } catch { return { seen: false }; }
}
export async function setTour(outcome, step = 0) {
  if (isNative()) return invoke('set_tour', { outcome, step });
  const value = { seen: true, outcome, step, at: Math.floor(Date.now() / 1000) };
  try { globalThis.localStorage?.setItem(TOUR_KEY, JSON.stringify(value)); } catch { /* preview storage unavailable */ }
  return value;
}
export async function resetTour() {
  if (isNative()) return invoke('reset_tour');
  try { globalThis.localStorage?.removeItem(TOUR_KEY); } catch { /* preview storage unavailable */ }
}
