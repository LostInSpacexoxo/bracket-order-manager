import { FuturesClient, SpotClient } from 'kucoin-api';
import { D } from '../decimal.js';
import { network } from '../network.js';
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

export function kucoin(
  p: BracketPlan,
  auth: { apiKey: string; apiSecret: string; apiPassphrase: string },
): Gateway {
  const symbol = p.instrument;
  if (p.market === 'perp') {
    const c = new FuturesClient(auth, network);
    return {
      async place(ref) {
        const { side, price, stop, exit } = fields(p, ref.leg);
        const { data } = await c.submitOrder({
          symbol,
          clientOid: ref.clientId,
          side,
          size: numeric(p.nativeQuantity),
          leverage: 1,
          reduceOnly: exit,
          ...(stop
            ? { type: 'market', stop: side === 'sell' ? 'down' : 'up', stopPriceType: 'TP', stopPrice: price }
            : { type: 'limit', price }),
        });
        return orderId(data.orderId);
      },
      async inspect(ref) {
        const { data: o } = await c.getOrderByClientOrderId({ clientOid: ref.clientId });
        const id = check(ref, o.id, o.clientOid);
        requireMatch(o.symbol === symbol);
        const full = new D(String(o.dealSize)).eq(p.nativeQuantity);
        return observation(id, full ? 'filled' : o.status, ['open'], ['filled'], ['done'], o.dealSize);
      },
      cancel: (_, o) => c.cancelOrderById({ orderId: o.id }),
    };
  }
  const c = new SpotClient(auth, network);
  async function regular(ref: Ref, child = false) {
    const { data: o } = await c.getHFOrderDetailsByClientOid({ clientOid: ref.clientId, symbol });
    const id = check(child ? { ...ref, id: undefined } : ref, o.id, o.clientOid);
    requireMatch(o.symbol === symbol);
    return observation(
      id,
      o.active ? 'open' : new D(o.dealSize).eq(p.baseQuantity) ? 'filled' : 'done',
      ['open'],
      ['filled'],
      ['done'],
      o.dealSize,
    );
  }
  return {
    async place(ref) {
      const { price, side, stop } = fields(p, ref.leg);
      const args = {
        price,
        side,
        symbol,
        size: p.baseQuantity,
        clientOid: ref.clientId,
        type: 'limit' as const,
      };
      const result = stop
        ? await c.submitStopOrder({ ...args, stopPrice: price })
        : await c.submitHFOrder(args);
      return orderId(result.data.orderId);
    },
    async inspect(ref) {
      if (ref.leg !== 'sl') return regular(ref);
      const o = ref.id
        ? (await c.getStopOrderByOrderId({ orderId: ref.id })).data
        : (await c.getStopOrderByClientOid({ symbol, clientOid: ref.clientId })).data[0];
      const id = check(ref, o.id, o.clientOid);
      requireMatch(o.symbol === symbol);
      if (o.status === 'TRIGGERED') {
        const child = await regular(ref, true);
        return { ...child, id, childId: child.id };
      }
      return observation(id, o.status ?? '', ['NEW'], [], ['CANCELLED', 'CANCELED']);
    },
    cancel: (ref, o) =>
      ref.leg === 'sl' && !o.childId
        ? c.cancelStopOrderById({ orderId: o.id })
        : c.cancelHFOrder({ orderId: o.childId ?? o.id, symbol }),
  };
}
