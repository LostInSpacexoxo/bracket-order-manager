import { SpotClient, FuturesClient } from '@siebly/htx-api';
import type { BracketPlan } from '../plan.js';
import { network } from '../network.js';
import { check, fields, observation, orderId, requireMatch, type Gateway } from './order.js';

export function htx(p: BracketPlan, auth: { apiKey: string; apiSecret: string }): Gateway {
  const contract_code = p.instrument;
  if (p.market === 'spot') {
    const c = new SpotClient(auth, network);
    const account = process.env.HTX_SPOT_ACCOUNT_ID;
    requireMatch(account && /^\d+$/.test(account));
    return {
      async place(ref) {
        const { side, price, stop } = fields(p, ref.leg);
        const { data } = await c.submitOrder({
          'account-id': account,
          symbol: contract_code,
          'client-order-id': ref.clientId,
          type: stop ? `${side}-stop-limit` : `${side}-limit`,
          price,
          amount: p.baseQuantity,
          ...(stop ? { 'stop-price': price, operator: side === 'sell' ? 'lte' : 'gte' } : {}),
        });
        return orderId(data);
      },
      async inspect(ref) {
        const { data: o } = await c.getOrderByClientId({ clientOrderId: ref.clientId });
        requireMatch(o.symbol === contract_code);
        return observation(
          check(ref, o.id, o['client-order-id']),
          o.state,
          ['pre-submitted', 'submitting', 'submitted', 'partial-filled', 'canceling'],
          ['filled'],
          ['partial-canceled', 'canceled'],
          o['field-amount'],
        );
      },
      cancel: (_, o) => c.cancelOrderById({ orderId: o.id }),
    };
  }
  const c = new FuturesClient(auth, network);
  const scope = { contract_code, position_side: 'both' as const, margin_mode: 'cross' as const };
  function standard(id: string, state: unknown, filled?: string) {
    return observation(
      id,
      String(state).toLowerCase(),
      ['1', '2', '3', '4', '11', 'submitted', 'partial_filled', 'new', 'partially_filled'],
      ['6', 'filled'],
      ['5', '7', 'canceled', 'cancelled', 'partial_canceled'],
      filled,
    );
  }
  return {
    async place(ref) {
      const { side, price, stop, exit } = fields(p, ref.leg);
      const volume = p.nativeQuantity;
      if (stop) {
        const { data } = await c.submitMultiAssetAlgoOrder({
          ...scope,
          type: 'sl',
          side,
          volume,
          reduce_only: true,
          algo_client_order_id: ref.clientId,
          sl_type: 'market',
          sl_trigger_price: price,
          sl_trigger_price_type: 'last',
        });
        return orderId(data.algo_id);
      }
      const { data } = await c.submitMultiAssetOrder({
        ...scope,
        type: 'limit',
        side,
        volume,
        price,
        client_order_id: ref.clientId,
        reduce_only: exit ? 1 : 0,
      });
      return orderId(data.order_id);
    },
    async inspect(ref) {
      if (ref.leg === 'sl') {
        const { data: o } = await c.getMultiAssetAlgoOrder({
          type: 'sl',
          algo_client_order_id: ref.clientId,
        });
        const id = check(ref, o.algo_id, o.algo_client_order_id);
        requireMatch(o.contract_code === contract_code);
        if (o.relation_order_id && o.relation_order_id !== '0') {
          const childId = orderId(o.relation_order_id);
          const { data: child } = await c.getMultiAssetOrderInfo({ contract_code, order_id: childId });
          requireMatch(child.order_id === childId && child.contract_code === contract_code);
          return { ...standard(id, child.state, child.trade_volume), childId };
        }
        return observation(
          id,
          String(o.state).toLowerCase(),
          ['1', '2', '3', 'live', 'submitted', 'open', 'created'],
          [],
          ['5', '6', 'canceled', 'cancelled', 'failed'],
        );
      }
      const { data: o } = await c.getMultiAssetOrderInfo({ contract_code, client_order_id: ref.clientId });
      requireMatch(o.contract_code === contract_code);
      return standard(check(ref, o.order_id, o.client_order_id), o.state, o.trade_volume);
    },
    cancel: (ref, o) =>
      ref.leg === 'sl' && !o.childId
        ? c.cancelMultiAssetAlgoOrders([{ contract_code, algo_id: o.id }])
        : c.cancelMultiAssetOrder({ contract_code, order_id: o.childId ?? o.id }),
  };
}
