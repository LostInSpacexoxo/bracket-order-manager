import { RestClient } from '@siebly/hyperliquid-api';
import { network } from '../network.js';
import type { BracketPlan } from '../plan.js';
import { check, fields, observation, orderId, requireMatch, type Gateway } from './order.js';
import { D } from '../decimal.js';

export function hyperliquid(p: BracketPlan, privateKey: string, user: string): Gateway {
  const c = new RestClient(
    { privateKey, accountAddress: user },
    {
      ...network,
      // Limit this SDK instance to market/account reads and the two managed writes.
      // In particular, its background referral and fee-approval actions cannot leave the process.
      transformRequest: [
        (body: { action?: { type: string } }) => {
          if (body.action && !['order', 'cancelByCloid'].includes(body.action.type))
            throw new Error('Unmanaged action');
          return JSON.stringify(body);
        },
      ],
    },
  );
  const asset = p.instrument;
  return {
    ...(p.market === 'spot'
      ? {
          async stopReached() {
            const { levels } = await c.getOrderBook({ coin: asset });
            const bid = new D(levels[0][0].px),
              ask = new D(levels[1][0].px);
            requireMatch(bid.gt(0) && ask.gte(bid));
            return p.side === 'buy' ? bid.lte(p.stopLossPrice) : ask.gte(p.stopLossPrice);
          },
        }
      : {}),
    async place(ref) {
      const { side, price, stop, exit } = fields(p, ref.leg);
      const response = await c.submitOrder({
        orders: [
          {
            a: asset,
            b: side === 'buy',
            p: price,
            s: p.baseQuantity,
            r: p.market === 'perp' && exit,
            c: ref.clientId,
            t:
              stop && p.market === 'perp'
                ? { trigger: { triggerPx: price, isMarket: false, tpsl: 'sl' } }
                : { limit: { tif: 'Gtc' } },
          },
        ],
      });
      requireMatch(response.status === 'ok');
      const status = response.response.data.statuses[0];
      if (typeof status === 'object' && 'filled' in status) return orderId(status.filled.oid);
      if (typeof status === 'object' && 'resting' in status) return orderId(status.resting.oid);
      // A conditional order can be acknowledged without an oid. Resolve the persisted cloid.
      const o = await c.getOrderStatus({ user, oid: ref.clientId });
      requireMatch(o.status === 'order');
      return check(ref, o.order.order.oid, o.order.order.cloid);
    },
    async inspect(ref) {
      const o = await c.getOrderStatus({ user, oid: ref.clientId });
      requireMatch(o.status === 'order');
      const detail = o.order.order,
        id = check(ref, detail.oid, detail.cloid);
      requireMatch(detail.coin === asset);
      const state = o.order.status;
      const canceled = /cancel|reject/i.test(state) ? [state] : [];
      return observation(
        id,
        state,
        ['open', 'triggered'],
        ['filled'],
        canceled,
        new D(detail.origSz).minus(detail.sz),
      );
    },
    cancel: (ref) => c.cancelOrdersByClientOrderId({ cancels: [{ asset, cloid: ref.clientId }] }),
  };
}
