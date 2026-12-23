import { SpotClient, DerivativesClient } from '@siebly/kraken-api';
import type { BracketPlan } from '../plan.js';
import { network } from '../network.js';
import { check, fields, numeric, observation, orderId, requireMatch, type Gateway } from './order.js';

export function kraken(p: BracketPlan, auth: { apiKey: string; apiSecret: string }): Gateway {
  const symbol = p.instrument;
  if (p.market === 'spot') {
    const c = new SpotClient(auth, network);
    return {
      async place(ref) {
        const { side, price, stop } = fields(p, ref.leg);
        const { result } = await c.submitOrder({
          pair: symbol,
          cl_ord_id: ref.clientId,
          type: side,
          volume: p.baseQuantity,
          ordertype: stop ? 'stop-loss' : 'limit',
          price,
        });
        requireMatch(result.txid?.length === 1);
        return orderId(result.txid[0]);
      },
      async inspect(ref) {
        const orders = ref.id
          ? (await c.getOrders({ txid: ref.id })).result
          : (await c.getOpenOrders()).result.open;
        const found = Object.entries(orders).find(
          ([id, o]) => (!ref.id || id === ref.id) && o.cl_ord_id === ref.clientId,
        );
        requireMatch(found);
        const [id, o] = found;
        return observation(
          id,
          o.status,
          ['open', 'pending'],
          ['closed'],
          ['expired', 'canceled'],
          o.vol_exec,
        );
      },
      cancel: (_, o) => c.cancelOrder({ txid: o.id }),
    };
  }
  const c = new DerivativesClient(auth, network);
  return {
    async place(ref) {
      const { side, price, stop, exit } = fields(p, ref.leg);
      const { sendStatus } = await c.submitOrder({
        symbol,
        side,
        cliOrdId: ref.clientId,
        size: numeric(p.nativeQuantity),
        reduceOnly: exit,
        ...(stop
          ? { orderType: 'stp', stopPrice: numeric(price), triggerSignal: 'last' }
          : { orderType: 'lmt', limitPrice: numeric(price) }),
      });
      requireMatch(['placed', 'filled', 'partiallyFilled'].includes(sendStatus.status));
      return orderId(sendStatus.order_id);
    },
    async inspect(ref) {
      const { orders } = await c.getOrderStatus({ cliOrdIds: [ref.clientId] });
      const row = orders.find(
        (o) => o.order.cliOrdId === ref.clientId && o.order.symbol.toUpperCase() === symbol.toUpperCase(),
      );
      requireMatch(row);
      const id = check(ref, row.order.orderId, row.order.cliOrdId);
      return observation(
        id,
        row.status,
        ['ENTERED_BOOK', 'TRIGGER_PLACED'],
        ['FULLY_EXECUTED'],
        ['REJECTED', 'CANCELLED', 'TRIGGER_ACTIVATION_FAILURE'],
        row.order.filled,
      );
    },
    cancel: (_, o) => c.cancelOrder({ order_id: o.id }),
  };
}
