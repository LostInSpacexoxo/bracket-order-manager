import type { FuturesPriceTriggeredOrder } from 'gateio-api';
import { RestClient } from 'gateio-api';
import { gateNetwork } from '../network.js';
import { D } from '../decimal.js';
import type { BracketPlan } from '../plan.js';
import {
  check,
  fields,
  numeric,
  observation,
  orderId,
  requireMatch,
  type Gateway,
  type Ref,
} from './order.js';

export function gate(p: BracketPlan, auth: { apiKey: string; apiSecret: string }): Gateway {
  const c = new RestClient(auth, gateNetwork);
  const spot = p.market === 'spot',
    contract = p.instrument,
    settle = 'usdt';
  // The SDK interpolates these IDs directly into a URL. Its declarations use
  // number, but venue IDs can be wider than JavaScript's safe integer range.
  function getTrigger(id: string): Promise<FuturesPriceTriggeredOrder> {
    // @ts-expect-error gateio-api 1.8.0 narrows this path parameter to number
    return c.getFuturesPriceTriggeredOrder({ settle, order_id: id });
  }
  async function triggerId(ref: Ref) {
    if (ref.id) return ref.id;
    for (const status of ['open', 'finished'] as const) {
      for (let offset = 0; offset < 1000; offset += 100) {
        const page = spot
          ? (await c.getSpotAutoOrders({ status, market: contract, limit: 100, offset }))
              .filter((o) => o.market === contract)
              .map((o) => ({ id: o.id, text: o.put.text }))
          : (await c.getFuturesAutoOrders({ settle, status, contract, limit: 100, offset }))
              .filter((o) => o.initial.contract === contract)
              .map((o) => ({ id: o.id_string ?? o.id, text: o.initial.text }));
        const matches = page.filter((o) => o.text === ref.clientId);
        if (matches.length) {
          requireMatch(matches.length === 1);
          return orderId(matches[0].id);
        }
        if (page.length < 100) break;
      }
    }
    throw new Error('Unconfirmed trigger order');
  }
  async function regular(ref: Ref, id: string, child = false) {
    const o = spot
      ? await c.getSpotOrder({ order_id: id, currency_pair: contract })
      : await c.getFuturesOrder({ settle, order_id: id });
    const actual = child ? orderId(o.id) : check(ref, o.id, o.text);
    requireMatch(!child || actual === id);
    requireMatch(('currency_pair' in o ? o.currency_pair : o.contract) === contract);
    const state = o.finish_as ?? o.status ?? '';
    const executed =
      o.left == null ? undefined : new D('amount' in o ? o.amount : o.size).minus(o.left).abs();
    return observation(
      actual,
      state,
      ['open'],
      ['filled', ...(state === 'closed' && new D(o.left ?? -1).isZero() ? ['closed'] : [])],
      ['cancelled', 'ioc', 'poc', 'stp', 'reduce_only', 'position_closed', 'liquidated', 'auto_deleveraged'],
      executed,
    );
  }
  return {
    async place(ref) {
      const { side, price, exit, stop } = fields(p, ref.leg);
      const text = ref.clientId,
        amount = p.baseQuantity;
      if (spot) {
        if (stop)
          return orderId(
            (
              await c.submitSpotPriceTriggerOrder({
                market: contract,
                trigger: { price, rule: side === 'sell' ? '<=' : '>=' },
                put: { text, amount, side, price, type: 'limit', account: 'normal', time_in_force: 'gtc' },
              })
            ).id,
          );
        return orderId(
          (
            await c.submitSpotOrder({
              text,
              currency_pair: contract,
              side,
              amount,
              price,
              type: 'limit',
              account: 'spot',
            })
          ).id,
        );
      }
      const size = numeric((side === 'sell' ? '-' : '') + p.nativeQuantity);
      if (stop)
        return orderId(
          (
            await c.submitFuturesPriceTriggeredOrder({
              settle,
              trigger: { price, rule: side === 'sell' ? 2 : 1, price_type: 0 },
              initial: { contract, size, price: '0', tif: 'ioc', text, reduce_only: true },
            })
          ).id,
        );
      return orderId(
        (await c.submitFuturesOrder({ settle, contract, text, size, price, reduce_only: exit })).id,
      );
    },
    async inspect(ref) {
      if (ref.leg !== 'sl') return regular(ref, ref.id ?? ref.clientId);
      const id = await triggerId(ref);
      if (spot) {
        const o = await c.getPriceTriggeredOrder({ order_id: id });
        requireMatch(String(o.id) === id && o.market === contract);
        if (o.status === 'finish' && o.fired_order_id) {
          const childId = orderId(o.fired_order_id);
          return { ...(await regular(ref, childId, true)), id, childId };
        }
        return observation(id, o.status ?? '', ['open'], [], ['cancelled', 'failed', 'expired']);
      }
      const o = await getTrigger(id);
      requireMatch(String(o.id_string ?? o.id) === id && o.initial.contract === contract);
      if (o.finish_as === 'succeeded') {
        const childId = orderId(o.trade_id);
        return { ...(await regular(ref, childId, true)), id, childId };
      }
      return observation(
        id,
        o.finish_as ?? o.status ?? '',
        ['open'],
        [],
        ['cancelled', 'failed', 'expired', 'invalid'],
      );
    },
    async cancel(ref, o) {
      const order_id = o.childId ?? o.id;
      if (ref.leg === 'sl' && !o.childId) {
        if (spot) return c.cancelSpotTriggeredOrder({ order_id });
        // @ts-expect-error preserve the exact URL path ID as in getTrigger()
        return c.cancelFuturesPriceTriggeredOrder({ settle, order_id });
      }
      return spot
        ? c.cancelSpotOrder({ order_id, currency_pair: contract })
        : c.cancelFuturesOrder({ order_id, settle });
    },
  };
}
