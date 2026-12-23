// CLI child-process fixture. Only the single submitted ID can be canceled.
import { RestClient } from 'gateio-api';
import { fixtures } from '../dist/fixtures.js';

let order;
Object.assign(RestClient.prototype, {
  getSpotCurrencyPair: () => fixtures.gateio.spot,
  getSpotTicker: () => [{ highest_bid: '49999', lowest_ask: '50001' }],
  submitSpotOrder(params) {
    order = { ...params, id: 'managed-entry', status: 'open', left: params.amount };
    return order;
  },
  getSpotOrder() {
    return order;
  },
  cancelSpotOrder({ order_id }) {
    if (order_id !== order?.id) throw Error('Unexpected cancel target');
    order = { ...order, status: 'cancelled', finish_as: 'cancelled' };
    return order;
  },
});
