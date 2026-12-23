import { amount, increment, requireMatch, row, rules, type Pair } from './shared.js';

export function gate(p: Pair, data: unknown) {
  const r = row(data);
  const id = `${p.base}_${p.quote}`;
  if (p.market === 'spot') {
    requireMatch(r.id === id && r.base === p.base && r.quote === p.quote && r.trade_status === 'tradable');
    return rules(p, r.id, {
      tick: increment(r.precision, 'precision'),
      step: increment(r.amount_precision, 'amount_precision'),
      min: r.min_base_amount,
      max: r.max_base_amount,
      notional: r.min_quote_amount,
    });
  }
  requireMatch(p.quote === 'USDT' && r.name === id && r.type === 'direct' && r.in_delisting !== true);
  const min = amount(r.order_size_min, 'order_size_min');
  return rules(p, r.name, {
    tick: r.order_price_round,
    step: r.enable_decimal === true ? min.toFixed() : '1',
    contract: r.quanto_multiplier,
    min: min.toFixed(),
    max: r.order_size_max,
  });
}
