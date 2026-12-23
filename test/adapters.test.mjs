import test from 'node:test';
import assert from 'node:assert/strict';
import { RestClient as Gate } from 'gateio-api';
import { SpotClient as KS, FuturesClient as KF } from 'kucoin-api';
import { CBAdvancedTradeClient as CS, CBAdvancedTradeGlobalClient as CF } from 'coinbase-api';
import { SpotClient as RS, DerivativesClient as RF } from '@siebly/kraken-api';
import { SpotClient as HS, FuturesClient as HF } from '@siebly/htx-api';
import { RestClient as HL } from '@siebly/hyperliquid-api';
import { fetchVenueContext, planBracket } from '../dist/index.js';
import { fixtures } from '../dist/fixtures.js';
import { clientId } from '../dist/trading/order.js';
import { gate } from '../dist/trading/gate.js';
import { kucoin } from '../dist/trading/kucoin.js';
import { coinbase } from '../dist/trading/coinbase.js';
import { kraken } from '../dist/trading/kraken.js';
import { htx } from '../dist/trading/htx.js';
import { hyperliquid } from '../dist/trading/hyperliquid.js';

const bid = '49999.00000000000001',
  ask = '50000.99999999999999';
const row = (x) => x,
  data = (x) => ({ data: x }),
  result = (x) => ({ result: x });
const cases = [
  [
    'gateio',
    'spot',
    'BTC/USDT',
    Gate,
    'getSpotCurrencyPair',
    row,
    'getSpotTicker',
    [{ highest_bid: bid, lowest_ask: ask }],
  ],
  [
    'gateio',
    'perp',
    'BTC/USDT',
    Gate,
    'getFuturesContract',
    row,
    'getFuturesOrderBook',
    { bids: [{ p: bid }], asks: [{ p: ask }] },
  ],
  ['kucoin', 'spot', 'BTC/USDT', KS, 'getSymbol', data, 'getTicker', data({ bestBid: bid, bestAsk: ask })],
  [
    'kucoin',
    'perp',
    'BTC/USDT',
    KF,
    'getSymbols',
    data,
    'getTicker',
    data({ bestBidPrice: bid, bestAskPrice: ask }),
  ],
  [
    'coinbase',
    'spot',
    'BTC/USD',
    CS,
    'getPublicProduct',
    row,
    'getPublicProductBook',
    { pricebook: { bids: [{ price: bid }], asks: [{ price: ask }] } },
  ],
  [
    'coinbase',
    'perp',
    'BTC/USDC',
    CF,
    'getInstruments',
    row,
    'getTicker',
    { best_bid_price: bid, best_ask_price: ask },
  ],
  [
    'kraken',
    'spot',
    'BTC/USD',
    RS,
    'getAssetPairs',
    result,
    'getTicker',
    result({ XXBTZUSD: { b: [bid], a: [ask] } }),
  ],
  [
    'kraken',
    'perp',
    'BTC/USD',
    RF,
    'getInstruments',
    (x) => ({ instruments: x }),
    'getTicker',
    { ticker: { bid, ask } },
  ],
  [
    'htx',
    'spot',
    'BTC/USDT',
    HS,
    'getMarketSymbolsSettings',
    data,
    'getTicker',
    { tick: { bid: [bid], ask: [ask] } },
  ],
  [
    'htx',
    'perp',
    'BTC/USDT',
    HF,
    'getLinearSwapContractInfo',
    data,
    'getLinearSwapTicker',
    { tick: { bid: [bid], ask: [ask] } },
  ],
  [
    'hyperliquid',
    'spot',
    'UBTC/USDC',
    HL,
    'getSpotMetadata',
    row,
    'getOrderBook',
    { levels: [[{ px: bid }], [{ px: ask }]] },
  ],
  [
    'hyperliquid',
    'perp',
    'BTC/USDC',
    HL,
    'getPerpMetadata',
    row,
    'getOrderBook',
    { levels: [[{ px: bid }], [{ px: ask }]] },
  ],
];
for (const [exchange, market, symbol, Client, meta, wrap, book, prices] of cases) {
  test(exchange + ' ' + market + ' keyless SDK market reads', async (t) => {
    t.mock.method(Client.prototype, meta, () => wrap(fixtures[exchange][market]));
    t.mock.method(Client.prototype, book, () => prices);
    const ctx = await fetchVenueContext({ exchange, market, symbol });
    assert.equal(ctx.midpoint, '50000');
    assert.equal(ctx.bid, bid);
    assert.equal(ctx.ask, ask);
    t.mock.method(Client.prototype, book, () => {
      throw Error('private-error-body-marker');
    });
    await assert.rejects(
      fetchVenueContext({ exchange, market, symbol }),
      (e) => !String(e).includes('marker'),
    );
  });
}

const wire = [
  [
    gate,
    'submitSpotOrder',
    'submitSpotPriceTriggerOrder',
    (a) => a.put?.text ?? a.text,
    () => ({ id: '123' }),
  ],
  [
    gate,
    'submitFuturesOrder',
    'submitFuturesPriceTriggeredOrder',
    (a) => a.initial?.text ?? a.text,
    () => ({ id: 123 }),
  ],
  [kucoin, 'submitHFOrder', 'submitStopOrder', (a) => a.clientOid, () => data({ orderId: '123' })],
  [kucoin, 'submitOrder', 'submitOrder', (a) => a.clientOid, () => data({ orderId: '123' })],
  [
    coinbase,
    'submitOrder',
    'submitOrder',
    (a) => a.client_order_id,
    () => ({ success: true, success_response: { order_id: '123' } }),
  ],
  [
    coinbase,
    'submitBuy',
    'submitSell',
    (a) => a.label,
    (a) => ({ order: { order_id: '123', label: a.label } }),
  ],
  [kraken, 'submitOrder', 'submitOrder', (a) => a.cl_ord_id, () => result({ txid: ['123'] })],
  [
    kraken,
    'submitOrder',
    'submitOrder',
    (a) => a.cliOrdId,
    () => ({ sendStatus: { status: 'placed', order_id: '123' } }),
  ],
  [htx, 'submitOrder', 'submitOrder', (a) => a['client-order-id'], () => data('123')],
  [
    htx,
    'submitMultiAssetOrder',
    'submitMultiAssetAlgoOrder',
    (a) => a.client_order_id ?? a.algo_client_order_id,
    () => data({ order_id: '123', algo_id: '123' }),
  ],
  [
    hyperliquid,
    'submitOrder',
    'submitOrder',
    (a) => a.orders[0].c,
    () => ({ status: 'ok', response: { data: { statuses: [{ resting: { oid: 123 } }] } } }),
  ],
  [
    hyperliquid,
    'submitOrder',
    'submitOrder',
    (a) => a.orders[0].c,
    () => ({ status: 'ok', response: { data: { statuses: [{ resting: { oid: 123 } }] } } }),
  ],
];
for (const [idx, [exchange, market, symbol, Client]] of cases.entries()) {
  test(exchange + ' ' + market + ' native entry, TP and protective requests', async (t) => {
    const p = await planBracket({
      exchange,
      market,
      symbol,
      side: 'buy',
      fixture: true,
      entryPrice: '50000',
      baseAmount: '0.002',
      riskReward: '2',
      stopLossBps: '100',
    });
    const [factory, limit, trigger, tag, ack] = wire[idx];
    const args = [];
    for (const method of new Set([limit, trigger]))
      t.mock.method(Client.prototype, method, (a) => {
        args.push(a);
        return ack(a);
      });
    const old = process.env.HTX_SPOT_ACCOUNT_ID;
    process.env.HTX_SPOT_ACCOUNT_ID = '123';
    t.after(() =>
      old === undefined ? delete process.env.HTX_SPOT_ACCOUNT_ID : (process.env.HTX_SPOT_ACCOUNT_ID = old),
    );
    // SDK methods are intercepted before signing or transport.
    const gw = factory === hyperliquid ? factory(p, undefined, undefined) : factory(p, {});
    for (const leg of ['entry', 'tp', 'sl']) {
      const cid = clientId(p, 'a'.repeat(32), leg);
      assert.equal(await gw.place({ leg, clientId: cid }), '123');
      assert.equal(tag(args.at(-1)), cid);
    }
    const [entry, tp, sl] = args;
    const slJSON = JSON.stringify(sl);
    assert.match(slJSON, /49500/);
    assert.match(JSON.stringify(tp), /51000/);
    assert.match(JSON.stringify(entry), /50000/);
    if (market === 'perp') {
      const reduced = (a) => a.reduce_only ?? a.reduceOnly ?? a.initial?.reduce_only ?? a.orders?.[0].r;
      assert(reduced(tp));
      assert(reduced(sl));
      assert(!reduced(entry));
    }
  });
}
test('Gate recovers a tagged trigger and cancels its full-width ID exactly', async (t) => {
  const p = await planBracket({
    exchange: 'gateio',
    market: 'perp',
    symbol: 'BTC/USDT',
    side: 'buy',
    fixture: true,
    entryPrice: '50000',
    riskQuote: '1',
    stopLossBps: '100',
    riskReward: '2',
  });
  const ref = { leg: 'sl', clientId: clientId(p, 'a'.repeat(32), 'sl') };
  const id = '2100000000000000001';
  const trigger = { id_string: id, initial: { contract: p.instrument, text: ref.clientId }, status: 'open' };
  t.mock.method(Gate.prototype, 'getFuturesAutoOrders', () => [
    { ...trigger, id_string: '111', initial: { contract: p.instrument, text: 'unrelated' } },
    trigger,
  ]);
  t.mock.method(Gate.prototype, 'getFuturesPriceTriggeredOrder', ({ order_id }) => {
    assert.equal(order_id, id);
    return trigger;
  });
  const cancel = t.mock.method(Gate.prototype, 'cancelFuturesPriceTriggeredOrder', ({ order_id }) =>
    assert.equal(order_id, id),
  );
  const g = gate(p, {});
  const o = await g.inspect(ref);
  assert.deepEqual(o, { id, state: 'open' });
  await g.cancel(ref, o);
  assert.equal(cancel.mock.callCount(), 1);
});
