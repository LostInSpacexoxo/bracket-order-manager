import { increment, match, precision, records, requireMatch, row, rules, type Pair } from './shared.js';

function named(name: unknown, symbol: string) {
  return typeof name === 'string' && name.toUpperCase() === symbol;
}

export function hyperliquid(p: Pair, data: unknown) {
  const meta = row(data);
  const universe = records(meta.universe);
  let name: unknown;
  let size: unknown;
  if (p.market === 'spot') {
    const tokens = records(meta.tokens);
    const base = match(tokens, (t) => named(t.name, p.base));
    const quote = match(tokens, (t) => named(t.name, p.quote));
    requireMatch(Number.isSafeInteger(base.index) && Number.isSafeInteger(quote.index));
    const pair = match(
      universe,
      (u) => Array.isArray(u.tokens) && u.tokens[0] === base.index && u.tokens[1] === quote.index,
    );
    name = pair.name;
    size = base.szDecimals;
  } else {
    // The default perp DEX (no dex parameter) is USDC margined.
    requireMatch(p.quote === 'USDC');
    const asset = match(universe, (u) => named(u.name, p.base) && u.isDelisted !== true);
    name = asset.name;
    size = asset.szDecimals;
  }
  const places = precision(size, 'szDecimals');
  const sigDecimals = (p.market === 'spot' ? 8 : 6) - places;
  if (sigDecimals < 0) throw new Error('Unsupported szDecimals');
  const step = increment(places, 'szDecimals');
  return rules(p, name, { sigDecimals, step, contract: '1', min: step, notional: '10' });
}
