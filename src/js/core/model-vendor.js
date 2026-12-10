// Who makes a model, from its ID or name, so a host that serves other
// companies' models (Antigravity serving Claude and Gemini, Copilot, OpenCode
// and OpenRouter IDs like "anthropic/claude-…", Ollama serving Qwen and Llama)
// can show them nested under their maker. A guess from the name only: an
// unknown model has no maker rather than a wrong one.

const VENDORS = [
  ['anthropic', 'Anthropic', /\b(anthropic|claude|opus|sonnet|haiku|fable)\b/],
  ['openai', 'OpenAI', /\b(openai|gpt|chatgpt|codex|o[1-9](-mini|-pro)?|davinci)\b/],
  ['google', 'Google', /\b(google|gemini|gemma|vertex)\b/],
  ['alibaba', 'Alibaba (Qwen)', /\b(qwen\w*|qwq|alibaba)\b/],
  ['meta', 'Meta', /\b(meta|llama\w*|codellama)\b/],
  ['mistral', 'Mistral', /\b(mistral|mixtral|codestral|devstral|magistral|ministral|pixtral)\b/],
  ['deepseek', 'DeepSeek', /\bdeepseek\w*\b/],
  ['moonshot', 'Moonshot (Kimi)', /\b(moonshot\w*|kimi)\b/],
  ['xai', 'xAI', /\b(xai|x-ai|grok)\b/],
  ['microsoft', 'Microsoft', /\b(microsoft|phi[1-9]?)\b/],
  ['zhipu', 'Zhipu (GLM)', /\b(zhipu|z-ai|glm)\b/],
  ['minimax', 'MiniMax', /\bminimax\b/],
];

// Agents that serve only their own maker's models.
const FIRST_PARTY = { claude: 'anthropic', codex: 'openai', gemini: 'google', qwen: 'alibaba', kimi: 'moonshot', grok: 'xai', vibe: 'mistral' };

/** The maker of a model, or null when the name doesn't say. */
export function vendorOf(model) {
  // "openrouter/anthropic/claude-x" → look at every part, the most specific (last) first.
  const words = `${model?.id || ''} ${model?.label || ''}`.toLowerCase().replace(/[_:]/g, ' ').replace(/(\d)\.(\d)/g, '$1$2');
  const parts = words.split(/[\s/]+/).filter(Boolean).reverse();
  for (const part of parts) {
    const text = part.replace(/-/g, ' ');
    for (const [id, label, pattern] of VENDORS) if (pattern.test(text)) return { id, label };
  }
  for (const [id, label, pattern] of VENDORS) if (pattern.test(words.replace(/-/g, ' '))) return { id, label };
  return null;
}

/** The maker an agent itself belongs to, when it only serves its own models. */
export function hostVendor(agentId) { return FIRST_PARTY[agentId] || null; }

/** Whether this model is another maker's, served through this agent. */
export function isHosted(agentId, model) {
  const vendor = vendorOf(model);
  return !!vendor && vendor.id !== hostVendor(agentId);
}

/** An agent's models grouped by maker, makers in order of first appearance; unknown makers last. */
export function byVendor(models) {
  const groups = new Map();
  for (const model of models) {
    const vendor = vendorOf(model) || { id: '', label: 'Other' };
    if (!groups.has(vendor.id)) groups.set(vendor.id, { vendor, models: [] });
    groups.get(vendor.id).models.push(model);
  }
  return [...groups.values()].sort((a, b) => (a.vendor.id === '') - (b.vendor.id === ''));
}

/** "Anthropic model, served by Antigravity" for another maker's model; '' otherwise. */
export function hostedLine(agent, model) {
  const vendor = vendorOf(model);
  return vendor && vendor.id !== hostVendor(agent.id) ? `${vendor.label} model, served by ${agent.label}` : '';
}

/** "from Google, Anthropic" when an agent serves models from makers other than its own; '' otherwise. */
export function makersLine(agent, models) {
  const makers = byVendor(models).map(group => group.vendor).filter(vendor => vendor.id);
  const own = hostVendor(agent.id);
  if (!makers.length || (makers.length === 1 && makers[0].id === own)) return '';
  return `from ${makers.map(vendor => vendor.label).join(', ')}`;
}
