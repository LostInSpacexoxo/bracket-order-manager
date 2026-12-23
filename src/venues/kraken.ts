import { amount, increment, match, records, row, rules, type Pair } from './shared.js';
import { D } from '../decimal.js';

const asset = (code: unknown) => (code === 'XBT' ? 'BTC' : code === 'XDG' ? 'DOGE' : code);

export function kraken(p: Pair, data: unknown) {
  if (p.market === 'spot') {
    const r = match(Object.values(row(data)).map(row), (r) => {
      const pair = typeof r.wsname === 'string' ? r.wsname.split('/') : [];
      return asset(pair[0]) === p.base && asset(pair[1]) === p.quote && r.status === 'online';
    });
    const step = new D(increment(r.lot_decimals, 'lot_decimals')).times(
      amount(r.lot_multiplier, 'lot_multiplier'),
    );
    return rules(p, r.altname, {
      tick: r.tick_size ?? increment(r.pair_decimals, 'pair_decimals'),
      step: step.toFixed(),
      min: amount(r.ordermin, 'ordermin').toFixed(),
      notional: r.costmin,
    });
  }
  const r = match(
    records(data),
    (r) =>
      r.type === 'flexible_futures' &&
      r.tradeable === true &&
      typeof r.symbol === 'string' &&
      r.symbol.startsWith('PF_') &&
      asset(r.base) === p.base &&
      asset(r.quote) === p.quote,
  );
  const step = increment(r.contractValueTradePrecision, 'contractValueTradePrecision', -47);
  return rules(p, r.symbol, { tick: r.tickSize, contract: r.contractSize, step, min: step });
}
