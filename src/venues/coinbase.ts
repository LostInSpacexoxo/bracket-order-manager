import { amount, match, records, requireMatch, row, rules, type Pair } from './shared.js';

export function coinbase(p: Pair, data: unknown) {
  if (p.market === 'spot') {
    const r = row(data);
    requireMatch(
      r.base_currency_id === p.base &&
        r.quote_currency_id === p.quote &&
        r.product_type === 'SPOT' &&
        !r.trading_disabled &&
        !r.is_disabled &&
        !r.cancel_only,
    );
    return rules(p, r.product_id, {
      tick: r.price_increment,
      step: r.base_increment,
      min: amount(r.base_min_size, 'base_min_size', true).toFixed(),
      max: amount(r.base_max_size, 'base_max_size').toFixed(),
      notional: amount(r.quote_min_size, 'quote_min_size', true).toFixed(),
    });
  }
  const r = match(
    records(data),
    (r) =>
      r.base_currency === p.base &&
      r.quote_currency === p.quote &&
      r.kind === 'future' &&
      r.settlement_period === 'perpetual' &&
      r.is_active === true &&
      (r.instrument_type ?? r.future_type) === 'linear',
  );
  if (r.tick_size_steps != null && !(Array.isArray(r.tick_size_steps) && !r.tick_size_steps.length)) {
    throw new Error('Tiered price ticks are unsupported');
  }
  const contract = amount(r.contract_size, 'contract_size');
  const min = amount(r.min_trade_amount, 'min_trade_amount');
  // Linear amount is in base coin. One contract is the base lot if there is no finer quantity tick.
  const baseStep = r.qty_tick_size == null ? contract : amount(r.qty_tick_size, 'qty_tick_size');
  const step = baseStep.div(contract);
  const minContracts = min.div(contract);
  if (!step.times(contract).eq(baseStep) || !minContracts.times(contract).eq(min)) {
    throw new Error('Cannot express base lot in decimal contracts');
  }
  return rules(p, r.instrument_name, {
    tick: r.tick_size,
    step: step.toFixed(),
    min: minContracts.toFixed(),
    contract: contract.toFixed(),
  });
}
