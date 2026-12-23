import { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { network } from '../network.js';
import type { BracketPlan } from '../plan.js';
import { check, fields, numeric, observation, orderId, requireMatch, type Gateway } from './order.js';

export function coinbase(p: BracketPlan, auth: { apiKey: string; apiSecret: string }): Gateway {
  const product_id = p.instrument;
  if (p.market === 'spot') {
    const c = new CBAdvancedTradeClient(auth, network);
    async function findOrder(tag: string) {
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const batch = await c.getOrders({
          product_ids: [product_id],
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        const matches = batch.orders.filter((o) => o.product_id === product_id && o.client_order_id === tag);
        if (matches.length) {
          requireMatch(matches.length === 1);
          return matches[0];
        }
        if (!batch.has_next || !batch.cursor || batch.cursor === cursor) break;
        cursor = batch.cursor;
      }
      throw new Error('Unconfirmed Coinbase order');
    }
    return {
      async place(ref) {
        const { price, side, stop } = fields(p, ref.leg);
        const limit = { base_size: p.baseQuantity, limit_price: price };
        const o = await c.submitOrder({
          product_id,
          client_order_id: ref.clientId,
          side: side === 'buy' ? 'BUY' : 'SELL',
          order_configuration: stop
            ? {
                stop_limit_stop_limit_gtc: {
                  ...limit,
                  stop_price: price,
                  stop_direction: side === 'buy' ? 'STOP_DIRECTION_STOP_UP' : 'STOP_DIRECTION_STOP_DOWN',
                },
              }
            : { limit_limit_gtc: limit },
        });
        requireMatch(o.success);
        return orderId(o.success_response?.order_id);
      },
      async inspect(ref) {
        const o = ref.id ? (await c.getOrder({ order_id: ref.id })).order : await findOrder(ref.clientId);
        const id = check(ref, o.order_id, o.client_order_id);
        requireMatch(o.product_id === product_id);
        return observation(
          id,
          o.status,
          ['OPEN', 'PENDING', 'QUEUED', 'CANCEL_QUEUED'],
          ['FILLED'],
          ['CANCELLED', 'CANCELED', 'EXPIRED', 'FAILED'],
          o.filled_size,
        );
      },
      async cancel(_, o) {
        const { results } = await c.cancelOrders({ order_ids: [o.id] });
        requireMatch(results.length === 1 && results[0].success && results[0].order_id === o.id);
      },
    };
  }
  const c = new CBAdvancedTradeGlobalClient(auth, network);
  return {
    async place(ref) {
      const { side, price, stop, exit } = fields(p, ref.leg);
      const params = {
        instrument_name: product_id,
        label: ref.clientId,
        amount: numeric(p.baseQuantity),
        reduce_only: exit,
        ...(stop
          ? { type: 'stop_market' as const, trigger: 'last_price' as const, trigger_price: numeric(price) }
          : { type: 'limit' as const, price: numeric(price) }),
      };
      const { order } = side === 'buy' ? await c.submitBuy(params) : await c.submitSell(params);
      return check(ref, order.order_id, order.label);
    },
    async inspect(ref) {
      const rows = ref.id
        ? [await c.getOrderState({ order_id: ref.id })]
        : await c.getOrderStateByLabel({ currency: p.symbol.split('/')[1], label: ref.clientId });
      const o = rows.find((o) => o.label === ref.clientId && (!ref.id || o.order_id === ref.id));
      requireMatch(o && o.instrument_name === product_id);
      const id = check(ref, o.order_id, o.label);
      if (o.order_state === 'triggered') {
        const children = await c.getOrderStateByLabel({
          currency: p.symbol.split('/')[1],
          label: ref.clientId,
        });
        const child = children.find(
          (k) => k.trigger_order_id === id && k.instrument_name === product_id && k.label === ref.clientId,
        );
        requireMatch(child);
        return {
          ...observation(
            id,
            child.order_state,
            ['open'],
            ['filled'],
            ['cancelled', 'rejected'],
            child.filled_amount,
          ),
          childId: orderId(child.order_id),
        };
      }
      return observation(
        id,
        o.order_state,
        ['open', 'untriggered'],
        ['filled'],
        ['cancelled', 'rejected'],
        o.filled_amount,
      );
    },
    cancel: (_, o) => c.cancelOrder({ order_id: o.childId ?? o.id }),
  };
}
