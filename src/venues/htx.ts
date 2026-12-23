import { increment, match, records, rules, type Pair } from './shared.js';

export function htx(p: Pair, data: unknown) {
  if (p.market === 'spot') {
    const r = match(
      records(data),
      (r) => r.bc === p.base.toLowerCase() && r.qc === p.quote.toLowerCase() && r.state === 'online',
    );
    return rules(p, r.symbol, {
      tick: increment(r.pp, 'pp'),
      step: increment(r.ap, 'ap'),
      notional: r.minov,
      min: r.minoa,
      max: r.maxoa,
    });
  }
  const r = match(
    records(data),
    (r) =>
      r.contract_code === `${p.base}-${p.quote}` &&
      r.symbol === p.base &&
      r.business_type === 'swap' &&
      r.contract_status === 1,
  );
  // Linear swap volume is a positive integer contract count.
  return rules(p, r.contract_code, { tick: r.price_tick, step: '1', min: '1', contract: r.contract_size });
}
