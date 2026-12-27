const say = (text) => ({ text });
const run = (text, command) => ({ text, command });
const link = (text, url) => ({ text, url });
const section = (title, summary, steps) => ({ title, summary, steps });

// Usage sources that are not agents Noai runs. Agents come from runtime_status,
// each with its own account steps (Harness::account_guide).
export const USAGE_ONLY_PROVIDERS = Object.freeze([
  Object.freeze({ id: 'cursor', label: 'Cursor', harness: null, account: [
    section('Change account or sign out', 'Noai doesn\u2019t read your Cursor account. Cursor keeps it inside the app.', [
      say('In Cursor, open Cursor Settings \u203a Account to see who you\u2019re signed in as, sign out, or sign in with another account.'),
    ]),
    section('Configure', 'Cursor reports no usage to Noai.', [say('Use Change name on this card to show your plan here.')]),
  ] }),
  Object.freeze({ id: 'openrouter', label: 'OpenRouter', harness: null, usageSources: [
    run('Noai asks OpenRouter about your API key.', 'https://openrouter.ai/api/v1/key'),
    link('Compare them on your OpenRouter keys page.', 'https://openrouter.ai/settings/keys'),
  ], account: [
    section('Change account', 'Noai reads OpenRouter usage with the API key in OPENROUTER_API_KEY.', [
      say('Create a key for the account you want on openrouter.ai under Settings \u203a Keys.'),
      say('Set OPENROUTER_API_KEY in your user environment, then quit and reopen Noai.'),
      run('Check with Node.js. This prints true or false without revealing the key.', 'node -p "Boolean(process.env.OPENROUTER_API_KEY)"'),
    ]),
    section('Sign out', 'Removes OpenRouter from Noai.', [
      say('Remove OPENROUTER_API_KEY from your user environment, then quit and reopen Noai.'),
      say('To stop the key working anywhere, delete it on openrouter.ai under Settings \u203a Keys.'),
    ]),
  ] }),
]);

export function buildProviderCards(runtime = {}) {
  const detected = new Map((Array.isArray(runtime.harnesses) ? runtime.harnesses : [])
    .filter((entry) => entry && typeof entry.id === 'string')
    .map((entry) => [entry.id, entry]));
  const agents = [...detected.values()].map((entry) => ({ id: entry.id, label: entry.label || entry.id, harness: entry.id, account: Array.isArray(entry.account) ? entry.account : [], usageSources: Array.isArray(entry.usageSources) ? entry.usageSources : [], releases: entry.releases || null }));
  return [...agents, ...USAGE_ONLY_PROVIDERS].map((provider) => {
    const harness = provider.harness ? detected.get(provider.harness) : null;
    return {
      id: provider.id,
      label: provider.label,
      harness: provider.harness,
      account: provider.account || [],
      usageSources: provider.usageSources || [],
      releases: provider.releases || null,
      installed: harness ? harness.installed === true : null,
      version: harness?.installed ? cleanVersion(harness.version) : '',
      plan: null,
      remaining: null,
      resetAt: null,
      usageStatus: 'unknown',
      detail: harness?.detail ?? 'Usage is unavailable in this app.',
    };
  });
}

/** "v1.9.0" from whatever `--version` printed ("claude 2.1.3 (Claude Code)", "codex-cli 0.98.0"); '' when there's no number. */
export function cleanVersion(raw) {
  const match = String(raw || '').match(/\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.]+)?/);
  return match ? `v${match[0]}` : '';
}
