// Estimated cost at API list prices. Prices come from LiteLLM's public price
// list, the one ccusage uses, through `get_model_prices` (src-tauri/src/pricing.rs):
// USD per million tokens as { i, o, cr?, cw?, t?: { above, i, o, cr?, cw? } }.

/** The key `get_model_prices` answers under. */
export const priceKey = (harness, model) => `${harness}/${model || ''}`;

/**
 * USD for one usage row. `inputTokens` counts all input (cache reads and writes
 * included); a request over the long-context threshold is billed at those rates
 * throughout. Missing cache prices cost the same as input.
 */
export function estimateCost(row, price) {
  const parts = costParts(row, price);
  return parts && parts.input + parts.cacheRead + parts.cacheWrite + parts.output;
}

/** The same estimate split by kind of token (USD): { input, cacheRead, cacheWrite, output }. */
export function costParts(row, price) {
  if (!price || !Number.isFinite(price.i) || !Number.isFinite(price.o)) return null;
  const input = Math.max(0, row.inputTokens || 0);
  const rates = price.t && input > price.t.above ? price.t : price;
  const read = Math.min(input, Math.max(0, row.cacheReadTokens || 0));
  const written = Math.min(input - read, Math.max(0, row.cacheWriteTokens || 0));
  const fresh = input - read - written;
  return {
    input: fresh * rates.i / 1e6,
    cacheRead: read * (rates.cr ?? rates.i) / 1e6,
    cacheWrite: written * (rates.cw ?? rates.i) / 1e6,
    output: Math.max(0, row.outputTokens || 0) * rates.o / 1e6,
  };
}

/**
 * What a reported usage row cost: `recorded` when the agent said, otherwise an
 * `estimated` amount at list prices, `free` for models on this computer, or
 * `unpriced` when the model isn't in the price list.
 */
export function rowCost(row, prices, recorded) {
  if (recorded !== null && recorded !== undefined) return { kind: 'recorded', amount: recorded };
  const entry = prices?.[priceKey(row.harness, row.model)];
  if (entry?.kind === 'free') return { kind: 'free', amount: 0 };
  const parts = entry?.kind === 'priced' ? costParts(row, entry.price) : null;
  return parts === null ? { kind: 'unpriced', amount: 0 } : { kind: 'estimated', amount: parts.input + parts.cacheRead + parts.cacheWrite + parts.output, parts };
}

/** "$1,234.56", "$0.42", or "<$0.01" for tiny amounts. `short` (tiles): "$1,235", "$12.3K". */
export function formatCost(amount, { short = false } = {}) {
  if (amount > 0 && amount < 0.01) return '<$0.01';
  if (short && amount >= 10000) return `$${Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(amount)}`;
  if (short && amount >= 100) return `$${Math.round(amount).toLocaleString()}`;
  return `$${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ---- One price cache for every view -----------------------------------------
// The Dashboard, Insights and the session and job panels share it, so a model
// is asked for once. `main.js` sets the source (`get_model_prices`).

let priceSource = null, cachedPrices = {}, pricesFetchedAt = 0;
/** Where prices come from: `models => ({ models, fetched })`. */
export function setPriceSource(fetchPrices) { priceSource = fetchPrices; }
/** The prices known so far, by `priceKey`. */
export const knownPrices = () => cachedPrices;
/** Asks for the models in `rows` not yet priced; true when anything new arrived. */
export async function loadPrices(rows) {
  if (!priceSource) return false;
  const wanted = [...new Map(rows.filter(row => row.reported).map(row => [priceKey(row.harness, row.model), { harness: row.harness, model: row.model || '' }])).entries()]
    .filter(([key]) => !(key in cachedPrices)).map(([, value]) => value);
  if (!wanted.length) return false;
  try {
    const answer = await priceSource(wanted);
    cachedPrices = { ...cachedPrices, ...answer.models };
    pricesFetchedAt = answer.fetched || pricesFetchedAt;
    return true;
  } catch { return false; }
}

/** A Cost tile's value: "≈ $12.34" when any of it is estimated, "—" without a cost. */
export const costValue = report => report.cost === null ? '—' : `${report.costKinds?.estimated ? '≈ ' : ''}${formatCost(report.cost, { short: true })}`;

/** A Cost tile's note line. */
export function costNote(report) {
  if (report.cost === null) return report.usageReports ? 'No prices for these models' : 'Waiting for CLI usage data';
  const { estimated, unpriced, free } = report.costKinds;
  const parts = [estimated ? 'At API prices · estimated from tokens' : `${report.costReports} / ${report.usageReports} reports priced · USD`];
  if (unpriced) parts.push(`${unpriced.toLocaleString()} ${unpriced === 1 ? 'report' : 'reports'} without a price`);
  else if (free && !estimated) parts.push('local models are free');
  return parts.join(' · ');
}

/** A Cost tile's tooltip: the exact amount and where the estimate comes from. */
export function costTitle(report) {
  if (report.cost === null) return '';
  if (!report.costKinds?.estimated) return `${formatCost(report.cost)} reported by your agents.`;
  const when = pricesFetchedAt ? new Date(pricesFetchedAt * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  return `${formatCost(report.cost)}. Estimated from the token counts your agents reported, at API list prices from LiteLLM${when ? ` (updated ${when})` : ''}. On a subscription you don't pay this: it's what the same use would cost on the API. Costs your agents report themselves are used as they are. Models on this computer count as free.`;
}

/** One group's (agent, model, session) cost as table text. */
export function groupCostText({ reported = true, cost = 0, costKinds: kinds }) {
  if (!reported) return '—';
  if (kinds.unpriced && !kinds.recorded && !kinds.estimated && !kinds.free) return 'No price';
  if (kinds.free && !cost) return 'Free (local)';
  return `${kinds.estimated ? '≈ ' : ''}${formatCost(cost)}`;
}

/** Under a cost chart: how many usage reports had no price and were left out. */
export function unpricedNote(report) {
  const count = report.costKinds?.unpriced || 0;
  return count ? `${count.toLocaleString()} ${count === 1 ? 'report has' : 'reports have'} no price and ${count === 1 ? 'isn’t' : 'aren’t'} counted.` : '';
}
