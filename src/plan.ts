import type { Decimal } from 'decimal.js';
import { D, decimal } from './decimal.js';
import { fetchVenueContext } from './context.js';
import type { BracketInput, VenueContext } from './types.js';

export class CapError extends Error {}

function positive(value: unknown, name: string) {
  const n = decimal(value, name);
  if (!n.gt(0)) throw new Error(name + ' must be positive');
  return n;
}
function exactlyOne(...values: unknown[]) {
  if (values.filter(v => v !== undefined).length !== 1) throw new Error('Choose exactly one method for sizing, stop and target respectively');
}
function snap(r: VenueContext, price: Decimal, up: boolean) {
  if (!price.gt(0)) throw new Error('Prices must be positive');
  const direction = up ? D.ROUND_CEIL : D.ROUND_FLOOR;
  if (r.priceTick) return price.toNearest(r.priceTick, direction);
  return price.toDecimalPlaces(Math.max(0, Math.min(r.priceDecimals, 4 - price.e)), direction);
}

export async function planBracket(i: BracketInput) {
  const buy = i.side === 'buy';
  if (!buy && i.side !== 'sell') throw new Error('Invalid side');
  exactlyOne(i.baseAmount, i.quoteAmount, i.riskQuote);
  exactlyOne(i.takeProfitPrice, i.takeProfitBps, i.riskReward);
  exactlyOne(i.stopLossPrice, i.stopLossBps);
  if (i.entryPrice !== undefined && i.entryOffsetBps !== undefined) throw new Error('Choose one entry method');
  const maxN = positive(i.maxOrderNotional ?? '100', 'maxOrderNotional');
  const maxR = positive(i.maxRiskQuote ?? '25', 'maxRiskQuote');
  const maxOpenOrders = i.maxOpenOrders ?? 3;
  if (!Number.isSafeInteger(maxOpenOrders) || maxOpenOrders < 1) throw new CapError('maxOpenOrders must be a positive integer');
  const r = await fetchVenueContext(i);
  const sign = buy ? 1 : -1;
  const rawEntry = i.entryPrice !== undefined ? positive(i.entryPrice, 'entryPrice') :
    new D(r.midpoint).times(new D(1).minus(decimal(i.entryOffsetBps ?? '10', 'entryOffsetBps').times(sign).div(10000)));
  const entry = snap(r, rawEntry, !buy);
  const rawStop = i.stopLossPrice !== undefined ? positive(i.stopLossPrice, 'stopLossPrice') :
    entry.minus(entry.times(positive(i.stopLossBps, 'stopLossBps')).times(sign).div(10000));
  const stop = snap(r, rawStop, buy);
  const distance = entry.minus(stop).times(sign);
  const rawTP = i.takeProfitPrice !== undefined ? positive(i.takeProfitPrice, 'takeProfitPrice') :
    entry.plus((i.riskReward !== undefined ? distance.times(positive(i.riskReward, 'riskReward')) :
      entry.times(positive(i.takeProfitBps, 'takeProfitBps')).div(10000)).times(sign));
  const tp = snap(r, rawTP, !buy);
  const reward = tp.minus(entry).times(sign);
  if (!entry.gt(0) || !distance.gt(0) || !reward.gt(0)) throw new Error('Invalid directional geometry after tick rounding');

  const step = new D(r.qtyStep).times(r.contractSize);
  let lots: Decimal;
  if (i.riskQuote !== undefined) {
    lots = D.min(positive(i.riskQuote, 'riskQuote').divToInt(distance.times(step)), maxN.divToInt(entry.times(step)));
  } else if (i.quoteAmount !== undefined) {
    lots = positive(i.quoteAmount, 'quoteAmount').divToInt(entry.times(step));
  } else {
    lots = positive(i.baseAmount, 'baseAmount').divToInt(step);
  }
  const native = lots.times(r.qtyStep), base = lots.times(step);
  const notional = base.times(entry), risk = base.times(distance);
  if (notional.gt(maxN)) throw new CapError('maxOrderNotional exceeded');
  if (risk.gt(maxR)) throw new CapError('maxRiskQuote exceeded');
  if (lots.isZero() || native.lt(r.minQty ?? 0) || (r.maxQty !== null && native.gt(r.maxQty)) ||
      base.times(D.min(stop, tp, entry)).lt(r.minNotional ?? 0)) throw new Error('Bracket violates venue size or notional limits');
  function ratio(a: Decimal, b: Decimal) {
    const quotient = a.div(b).toSignificantDigits(512);
    return quotient.times(b).eq(a) ? quotient.toFixed() : quotient.toSignificantDigits(48).toFixed();
  }
  return {
    exchange: r.exchange, market: r.market, symbol: r.symbol, instrument: r.instrument, side: i.side,
    stopMode: r.exchange === 'hyperliquid' && r.market === 'spot' ? 'supervised' as const : 'native' as const,
    midpoint: r.midpoint, entryPrice: entry.toFixed(), takeProfitPrice: tp.toFixed(), stopLossPrice: stop.toFixed(),
    baseQuantity: base.toFixed(), nativeQuantity: native.toFixed(), entryNotional: notional.toFixed(),
    riskQuote: risk.toFixed(), rewardQuote: base.times(reward).toFixed(), riskRewardRatio: ratio(reward, distance),
    stopDistanceBps: ratio(distance.times(10000), entry), takeProfitDistanceBps: ratio(reward.times(10000), entry),
    maxOrderNotional: maxN.toFixed(), maxRiskQuote: maxR.toFixed(), maxOpenOrders
  };
}
export type BracketPlan = Awaited<ReturnType<typeof planBracket>>;
