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
  if (!price || !Number.isFinite(price.i) || !Number.isFinite(price.o)) return null;
  const input = Math.max(0, row.inputTokens || 0);
  const rates = price.t && input > price.t.above ? price.t : price;
  const read = Math.min(input, Math.max(0, row.cacheReadTokens || 0));
  const written = Math.min(input - read, Math.max(0, row.cacheWriteTokens || 0));
  const fresh = input - read - written;
  return (fresh * rates.i + read * (rates.cr ?? rates.i) + written * (rates.cw ?? rates.i) + Math.max(0, row.outputTokens || 0) * rates.o) / 1e6;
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
  const amount = entry?.kind === 'priced' ? estimateCost(row, entry.price) : null;
  return amount === null ? { kind: 'unpriced', amount: 0 } : { kind: 'estimated', amount };
}

/** "$1,234.56", "$0.42", or "<$0.01" for tiny amounts. */
export function formatCost(amount) {
  if (amount > 0 && amount < 0.01) return '<$0.01';
  return `$${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
