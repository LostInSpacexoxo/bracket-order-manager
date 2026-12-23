import { RestClient } from 'gateio-api';
import { network } from '../network.js';
import { D } from '../decimal.js';
import type { BracketPlan } from '../plan.js';
import { check, fields, numeric, observation, orderId, requireMatch, type Gateway, type Ref } from './order.js';

export function gate(p: BracketPlan, auth: { apiKey: string; apiSecret: string }): Gateway {
  const c = new RestClient(auth, { ...network, transformRequest: [(body, headers) => {
    headers.set('X-Gate-Size-Decimal','1');
    return typeof body === 'string' ? body : JSON.stringify(body);
  }] });
  const spot = p.market === 'spot', contract = p.instrument, settle = 'usdt';
  async function regular(ref: Ref, id: string, child = false) {
    const o = spot ? await c.getSpotOrder({ order_id: id, currency_pair: contract }) :
      await c.getFuturesOrder({ settle, order_id: id });
    const actual = child ? orderId(o.id) : check(ref, o.id, o.text);
    requireMatch(!child || actual === id);
    const state = o.finish_as ?? o.status ?? '';
    const executed = o.left == null ? undefined : new D('amount' in o ? o.amount : o.size).minus(o.left).abs();
    return observation(actual, state, ['open'], ['filled', ...(state === 'closed' && new D(o.left ?? -1).isZero() ? ['closed'] : [])],
      ['cancelled','ioc','poc','stp','reduce_only','position_closed','liquidated','auto_deleveraged'], executed);
  }
  return {
    async place(ref) {
      const { side, price, exit, stop } = fields(p, ref.leg);
      const text = ref.clientId, amount = p.baseQuantity;
      if (spot) {
        if (stop) return orderId((await c.submitSpotPriceTriggerOrder({ market: contract,
          trigger: { price, rule: side === 'sell' ? '<=' : '>=' },
          put: { text, amount, side, price, type: 'limit', account: 'normal', time_in_force: 'gtc' } })).id);
        return orderId((await c.submitSpotOrder({ text, currency_pair: contract, side, amount, price, type: 'limit', account: 'spot' })).id);
      }
      const size = numeric((side === 'sell' ? '-' : '') + p.nativeQuantity);
      if (stop) return orderId((await c.submitFuturesPriceTriggeredOrder({ settle,
        trigger: { price, rule: side === 'sell' ? 2 : 1, price_type: 0 },
        initial: { contract, size, price: '0', tif: 'ioc', text, reduce_only: true } })).id);
      return orderId((await c.submitFuturesOrder({ settle, contract, text, size, price, reduce_only: exit })).id);
    },
    async inspect(ref) {
      if (ref.leg !== 'sl') return regular(ref, ref.id ?? ref.clientId);
      const id = orderId(ref.id);
      if (spot) {
        const o = await c.getPriceTriggeredOrder({ order_id: id });
        requireMatch(String(o.id) === id && o.market === contract);
        if (o.status === 'finish' && o.fired_order_id) {
          const childId = orderId(o.fired_order_id);
          return { ...await regular(ref, childId, true), id, childId };
        }
        return observation(id, o.status ?? '', ['open'], [], ['cancelled','failed','expired']);
      }
      const o = await c.getFuturesPriceTriggeredOrder({ settle, order_id: numeric(id) });
      requireMatch(String(o.id_string ?? o.id) === id && o.initial.contract === contract);
      if (o.finish_as === 'succeeded') {
        const childId = orderId(o.trade_id || o.me_order_id);
        return { ...await regular(ref, childId, true), id, childId };
      }
      return observation(id, o.finish_as ?? o.status ?? '', ['open'], [], ['cancelled','failed','expired','invalid']);
    },
    async cancel(ref, o) {
      const order_id = o.childId ?? o.id;
      if (ref.leg === 'sl' && !o.childId) return spot ? c.cancelSpotTriggeredOrder({ order_id }) :
        c.cancelFuturesPriceTriggeredOrder({ settle, order_id: numeric(order_id) });
      return spot ? c.cancelSpotOrder({ order_id, currency_pair: contract }) : c.cancelFuturesOrder({ order_id, settle });
    }
  };
}
