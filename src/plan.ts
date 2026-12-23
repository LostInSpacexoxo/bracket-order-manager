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
  if (values.filter((v) => v !== undefined).length !== 1)
    throw new Error('Choose exactly one method for sizing, stop and target respectively');
}
function snap(context: VenueContext, price: Decimal, up: boolean) {
  if (!price.gt(0)) throw new Error('Prices must be positive');
  const direction = up ? D.ROUND_CEIL : D.ROUND_FLOOR;
  if (context.priceTick) return price.toNearest(context.priceTick, direction);
  return price.toDecimalPlaces(Math.max(0, Math.min(context.priceDecimals, 4 - price.e)), direction);
}

export async function planBracket(requested: BracketInput) {
  const input = { ...requested };
  const buy = input.side === 'buy';
  if (!buy && input.side !== 'sell') throw new Error('Invalid side');
  exactlyOne(input.baseAmount, input.quoteAmount, input.riskQuote);
  exactlyOne(input.takeProfitPrice, input.takeProfitBps, input.riskReward);
  exactlyOne(input.stopLossPrice, input.stopLossBps);
  if (input.entryPrice !== undefined && input.entryOffsetBps !== undefined)
    throw new Error('Choose one entry method');
  const notionalCap = positive(input.maxOrderNotional ?? '100', 'maxOrderNotional');
  const riskCap = positive(input.maxRiskQuote ?? '25', 'maxRiskQuote');
  const maxOpenOrders = input.maxOpenOrders ?? 3;
  if (!Number.isSafeInteger(maxOpenOrders) || maxOpenOrders < 1)
    throw new CapError('maxOpenOrders must be a positive integer');
  const context = await fetchVenueContext(input);
  const sign = buy ? 1 : -1;
  const rawEntry =
    input.entryPrice !== undefined
      ? positive(input.entryPrice, 'entryPrice')
      : new D(context.midpoint).times(
          new D(1).minus(
            decimal(input.entryOffsetBps ?? '10', 'entryOffsetBps')
              .times(sign)
              .div(10000),
          ),
        );
  const entry = snap(context, rawEntry, !buy);
  const rawStop =
    input.stopLossPrice !== undefined
      ? positive(input.stopLossPrice, 'stopLossPrice')
      : entry.minus(entry.times(positive(input.stopLossBps, 'stopLossBps')).times(sign).div(10000));
  const stop = snap(context, rawStop, buy);
  const distance = entry.minus(stop).times(sign);
  const rawTP =
    input.takeProfitPrice !== undefined
      ? positive(input.takeProfitPrice, 'takeProfitPrice')
      : entry.plus(
          (input.riskReward !== undefined
            ? distance.times(positive(input.riskReward, 'riskReward'))
            : entry.times(positive(input.takeProfitBps, 'takeProfitBps')).div(10000)
          ).times(sign),
        );
  const tp = snap(context, rawTP, !buy);
  const reward = tp.minus(entry).times(sign);
  if (!entry.gt(0) || !distance.gt(0) || !reward.gt(0))
    throw new Error('Invalid directional geometry after tick rounding');

  const step = new D(context.qtyStep).times(context.contractSize);
  let lots: Decimal;
  if (input.riskQuote !== undefined) {
    lots = D.min(
      positive(input.riskQuote, 'riskQuote').divToInt(distance.times(step)),
      notionalCap.divToInt(entry.times(step)),
    );
  } else if (input.quoteAmount !== undefined) {
    lots = positive(input.quoteAmount, 'quoteAmount').divToInt(entry.times(step));
  } else {
    lots = positive(input.baseAmount, 'baseAmount').divToInt(step);
  }
  const native = lots.times(context.qtyStep),
    base = lots.times(step);
  const notional = base.times(entry),
    risk = base.times(distance);
  if (notional.gt(notionalCap)) throw new CapError('maxOrderNotional exceeded');
  if (risk.gt(riskCap)) throw new CapError('maxRiskQuote exceeded');
  if (
    lots.isZero() ||
    native.lt(context.minQty ?? 0) ||
    (context.maxQty !== null && native.gt(context.maxQty)) ||
    base.times(D.min(stop, tp, entry)).lt(context.minNotional ?? 0)
  )
    throw new Error('Bracket violates venue size or notional limits');
  function ratio(a: Decimal, b: Decimal) {
    const quotient = a.div(b).toSignificantDigits(512);
    return quotient.times(b).eq(a) ? quotient.toFixed() : quotient.toSignificantDigits(48).toFixed();
  }
  return {
    exchange: context.exchange,
    market: context.market,
    symbol: context.symbol,
    instrument: context.instrument,
    side: input.side,
    stopMode:
      context.exchange === 'hyperliquid' && context.market === 'spot'
        ? ('supervised' as const)
        : ('native' as const),
    midpoint: context.midpoint,
    entryPrice: entry.toFixed(),
    takeProfitPrice: tp.toFixed(),
    stopLossPrice: stop.toFixed(),
    baseQuantity: base.toFixed(),
    nativeQuantity: native.toFixed(),
    entryNotional: notional.toFixed(),
    riskQuote: risk.toFixed(),
    rewardQuote: base.times(reward).toFixed(),
    riskRewardRatio: ratio(reward, distance),
    stopDistanceBps: ratio(distance.times(10000), entry),
    takeProfitDistanceBps: ratio(reward.times(10000), entry),
    maxOrderNotional: notionalCap.toFixed(),
    maxRiskQuote: riskCap.toFixed(),
    maxOpenOrders,
  };
}
export type BracketPlan = Awaited<ReturnType<typeof planBracket>>;
