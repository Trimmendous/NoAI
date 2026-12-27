export const WORKSPACE_VERSION = 1;

const THEMES = new Set(['system', 'light', 'dark', 'matrix']);
const PALETTES = new Set(['graphite', 'sage', 'blue', 'purple', 'amber', 'custom']);
const HEX = /^#[0-9a-f]{6}$/;
// Version 2 made blue the default. Grey from before then was the old default, not a choice.
const PALETTE_VERSION = 2;
const ROLES = new Set(['user', 'assistant', 'system']);
import { SUMMARY_LIMIT } from './session-chain.js';
import { HARNESS_ID } from './catalog.js';
const SAVED_STATUSES = new Set(['complete', 'error', 'interrupted']);
const TRANSIENT_STATUSES = new Set(['queued', 'running', 'streaming']);
// What a reply did, in order: its text, tool calls, their output and thinking.
// Tool output and thinking are clipped; reply text never is.
const PART_KINDS = new Set(['text', 'tool', 'output', 'thinking', 'approval', 'notice']);

/** A pause or resume in a reply: why it stopped, when it was to try again, and when. */
function noticePart(part) {
  const seconds = value => Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  return { kind: 'notice', tone: ['connection', 'limit', 'reserve', 'resumed'].includes(part.tone) ? part.tone : 'limit', text: part.text.slice(0, 1000), retryAt: seconds(part.retryAt), at: seconds(part.at) };
}

/** An approval question in a reply: what the agent asked, its options and your answer. */
function approvalPart(part) {
  const requestId = typeof part.requestId === 'string' || Number.isFinite(part.requestId) ? part.requestId : null;
  return {
    kind: 'approval', text: part.text.slice(0, 500), title: text(part.title, part.text).slice(0, 500), detail: text(part.detail).slice(0, PART_TEXT_LIMIT), requestId,
    options: (Array.isArray(part.options) ? part.options : []).map(object).filter(option => typeof option.id === 'string').slice(0, 6)
      .map(option => ({ id: option.id.slice(0, 80), label: text(option.label, option.id).slice(0, 80), kind: text(option.kind).slice(0, 40) })),
    answer: typeof part.answer === 'string' ? part.answer.slice(0, 80) : null,
  };
}
export const PART_LIMIT = 300;
export const PART_TEXT_LIMIT = 8000;

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function nullableText(value) {
  const trimmed = text(value).trim();
  return trimmed || null;
}

function timestamp(value, fallback) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function customModels(value) {
  const input = object(value);
  const clean = (models) => Array.isArray(models)
    ? [...new Set(models.filter((model) => typeof model === 'string').map((model) => model.trim()).filter(Boolean))]
    : [];
  return Object.fromEntries(Object.entries(input).filter(([harness]) => HARNESS_ID.test(harness)).map(([harness, models]) => [harness, clean(models)]));
}

export function createInitialWorkspace() {
  return {
    version: WORKSPACE_VERSION,
    conversations: [],
    activeConversationId: null,
    projectPath: null,
    preferences: { theme: 'system', palette: 'blue', paletteVersion: PALETTE_VERSION, customModels: {}, autoResume: true, backgroundMode: true, manualPlans: {} },
  };
}

export function normalizeMessage(raw, now = new Date().toISOString()) {
  const input = object(raw);
  const status = text(input.status);
  const normalized = {
    id: nullableText(input.id) ?? newId(),
    role: ROLES.has(input.role) ? input.role : 'assistant',
    content: text(input.content),
    createdAt: timestamp(input.createdAt, now),
  };
  if (normalized.role === 'assistant') {
    for (const key of ['harness', 'agentLabel', 'model']) {
      if (nullableText(input[key])) normalized[key] = input[key].trim();
    }
  }
  if (SAVED_STATUSES.has(status)) normalized.status = status;
  else if (status) normalized.status = 'interrupted';
  if (nullableText(input.runId)) normalized.runId = input.runId;
  if (Number.isSafeInteger(input.lastEventId) && input.lastEventId >= 0) normalized.lastEventId = input.lastEventId;
  if (nullableText(input.finishedAt) && Number.isFinite(Date.parse(input.finishedAt))) normalized.finishedAt = input.finishedAt;
  const tokens = object(input.tokens);
  if (Number.isSafeInteger(tokens.input) && Number.isSafeInteger(tokens.output) && tokens.input >= 0 && tokens.output >= 0) normalized.tokens = { input: tokens.input, output: tokens.output };
  const parts = Array.isArray(input.parts)
    ? input.parts.map(object).filter(part => PART_KINDS.has(part.kind) && typeof part.text === 'string' && part.text.trim())
      .slice(-PART_LIMIT).map(part => part.kind === 'approval' ? approvalPart(part) : part.kind === 'notice' ? noticePart(part) : ({ kind: part.kind, text: part.kind === 'text' ? part.text : part.text.slice(0, PART_TEXT_LIMIT), ...(part.isError === true ? { isError: true } : {}) }))
    : [];
  if (parts.some(part => part.kind !== 'text')) normalized.parts = parts;
  return normalized;
}

/** Update reminders: a version the person dismissed, and when to ask again. */
function normalizeUpdates(raw) {
  const input = object(raw);
  return {
    dismissedVersion: typeof input.dismissedVersion === 'string' ? input.dismissedVersion.slice(0, 40) : '',
    remindAt: Number.isFinite(input.remindAt) && input.remindAt > 0 ? input.remindAt : 0,
  };
}

/** The last context reading of a chat's session; null when there is none. */
function normalizeContext(raw) {
  const input = object(raw), count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const sessionId = nullableText(input.sessionId);
  return sessionId ? { sessionId, used: count(input.used), window: count(input.window), compactions: count(input.compactions) } : null;
}

export function normalizeConversation(raw, now = new Date().toISOString()) {
  const input = object(raw);
  const createdAt = timestamp(input.createdAt, now);
  const messages = Array.isArray(input.messages)
    ? input.messages.map((message) => normalizeMessage(message, createdAt))
    : [];
  // Older replies lack authors. Each takeover notice identifies the preceding agent.
  let previousAgent = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'system') {
      const notice = message.content.match(/^.+ took over from (.+)\. It gets a digest of the conversation with your next message\.$/);
      if (notice) previousAgent = notice[1];
    } else if (message.role === 'assistant' && previousAgent && !message.harness && !message.agentLabel) {
      message.agentLabel = previousAgent;
    }
  }
  const seen = new Set();
  for (const message of messages) {
    if (seen.has(message.id)) message.id = newId();
    seen.add(message.id);
  }
  return {
    id: nullableText(input.id) ?? newId(),
    title: nullableText(input.title) ?? 'New conversation',
    harness: typeof input.harness === 'string' && HARNESS_ID.test(input.harness) ? input.harness : '',
    model: text(input.model).trim(),
    projectPath: nullableText(input.projectPath),
    resumeId: nullableText(input.resumeId),
    // The chat group it's filed in (preferences.chatGroups), if any.
    groupId: typeof input.groupId === 'string' && /^[\w-]{1,64}$/.test(input.groupId) ? input.groupId : null,
    // Hand-offs and take-overs with other chats (the chat tree and Hand-offs panel).
    links: Array.isArray(input.links) ? input.links.filter(link => link && typeof link.chatId === 'string' && ['handoff', 'takeover'].includes(link.kind) && ['to', 'from'].includes(link.direction)).slice(-50).map(link => ({ kind: link.kind, direction: link.direction, chatId: link.chatId.slice(0, 200), title: String(link.title || '').slice(0, 120), agent: String(link.agent || '').slice(0, 40), at: String(link.at || '') })) : [],
    // Earlier agent sessions of this chat (before Clear or Compact), oldest first.
    sessionChain: Array.isArray(input.sessionChain) ? input.sessionChain.filter(part => part && typeof part.id === 'string' && typeof part.harness === 'string').slice(-50).map(part => ({ harness: part.harness.slice(0, 40), id: part.id.slice(0, 200) })) : [],
    dangerouslyBypassPermissions: input.dangerouslyBypassPermissions === true,
    draft: text(input.draft),
    context: normalizeContext(input.context),
    pinned: input.pinned === true,
    // The plugin that started this chat (it may remove it); '' for your own chats.
    createdBy: typeof input.createdBy === 'string' && /^[a-z0-9-]{1,64}$/.test(input.createdBy) ? input.createdBy : '',
    // Messages typed while the agent was working, sent in order once it finishes.
    queue: (Array.isArray(input.queue) ? input.queue : []).flatMap(item => {
      const queued = object(item), body = text(queued.text).slice(0, 100000);
      return body.trim() ? [{ id: nullableText(queued.id) ?? newId(), text: body }] : [];
    }).slice(0, 50),
    queuePaused: input.queuePaused === true,
    // A compacted summary waiting to be sent ahead of the next message.
    pendingSummary: text(input.pendingSummary).slice(0, SUMMARY_LIMIT),
    messages,
    createdAt,
    updatedAt: timestamp(input.updatedAt, createdAt),
  };
}

export function normalizeWorkspace(raw) {
  const input = object(raw);
  const initial = createInitialWorkspace();
  const conversations = Array.isArray(input.conversations)
    ? input.conversations.map((conversation) => normalizeConversation(conversation))
    : [];
  const seen = new Set();
  for (const conversation of conversations) {
    if (seen.has(conversation.id)) conversation.id = newId();
    seen.add(conversation.id);
  }
  const preferences = object(input.preferences);
  const requestedActiveId = nullableText(input.activeConversationId);
  return {
    version: WORKSPACE_VERSION,
    conversations,
    activeConversationId: seen.has(requestedActiveId) ? requestedActiveId : null,
    projectPath: nullableText(input.projectPath),
    preferences: {
      theme: THEMES.has(preferences.theme) || /^plugin:[a-z0-9-]{1,40}:[a-z0-9-]{1,40}$/.test(preferences.theme || '') ? preferences.theme : initial.preferences.theme,
      palette: PALETTES.has(preferences.palette) && (preferences.palette !== 'custom' || HEX.test(preferences.customAccent)) && !(preferences.palette === 'graphite' && preferences.paletteVersion !== PALETTE_VERSION) ? preferences.palette : initial.preferences.palette,
      paletteVersion: PALETTE_VERSION,
      // Your own accent colour, kept while a ready-made one is in use.
      ...(HEX.test(preferences.customAccent) ? { customAccent: preferences.customAccent } : {}),
      autoResume: preferences.autoResume !== false,
      backgroundMode: preferences.backgroundMode !== false,
      manualPlans: Object.fromEntries(Object.entries(object(preferences.manualPlans)).filter(([key, value]) => /^[a-z]+$/.test(key) && typeof value === 'string').map(([key, value]) => [key, value.slice(0, 80)])),
      customModels: customModels(preferences.customModels),
      chatNotifications: preferences.chatNotifications !== false,
      // Your own chat groups in the chat tree, in order: [{ id, name }].
      chatGroups: Array.isArray(preferences.chatGroups) ? preferences.chatGroups.filter(group => group && typeof group.id === 'string' && /^[\w-]{1,64}$/.test(group.id) && typeof group.name === 'string' && group.name.trim()).slice(0, 100).map(group => ({ id: group.id, name: group.name.trim().slice(0, 60) })) : [],
      askApprovals: preferences.askApprovals !== false,
      updates: normalizeUpdates(preferences.updates),
    },
  };
}

export function createMessage(role, content, options = {}) {
  const message = normalizeMessage({ id: newId(), role, content, createdAt: new Date().toISOString(), ...options });
  if (TRANSIENT_STATUSES.has(options.status)) message.status = options.status;
  return message;
}

export function createConversation(options = {}) {
  return normalizeConversation({
    id: newId(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...options,
  });
}

function clone(value) {
  return structuredClone(value);
}

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

export function createStore(initial) {
  let state = freezeDeep(clone(initial));
  const listeners = new Set();
  return {
    getState() { return state; },
    setState(update) {
      const next = typeof update === 'function' ? update(state) : update;
      if (next === state) return state;
      if (next === undefined) throw new TypeError('setState requires a state value');
      state = freezeDeep(clone(next));
      for (const listener of [...listeners]) listener(state);
      return state;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('Listener must be a function');
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
