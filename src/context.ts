import { exchanges, type Lookup, type VenueContext } from './types.js';
import { amount, type Pair } from './venues/shared.js';
import { gate as gateio } from './venues/gate.js';
import { kucoin } from './venues/kucoin.js';
import { coinbase } from './venues/coinbase.js';
import { kraken } from './venues/kraken.js';
import { htx } from './venues/htx.js';
import { hyperliquid } from './venues/hyperliquid.js';
import { rejectTrace } from './trading/index.js';
import { gateNetwork, network } from './network.js';
import { fixtures } from './fixtures.js';

const parsers = { gateio, kucoin, coinbase, kraken, htx, hyperliquid };

function context(rules: ReturnType<typeof gateio>, bid: unknown, ask: unknown): VenueContext {
  const b = amount(bid, 'bid'),
    a = amount(ask, 'ask');
  if (b.gt(a)) throw new Error('Crossed book');
  return { ...rules, bid: b.toFixed(), ask: a.toFixed(), midpoint: b.plus(a).div(2).toFixed() };
}

async function live(p: Pair) {
  const spot = p.market === 'spot';
  const dash = p.base + '-' + p.quote;
  switch (p.exchange) {
    case 'gateio': {
      const { RestClient } = await import('gateio-api');
      const c = new RestClient({}, gateNetwork);
      const contract = p.base + '_' + p.quote;
      if (spot) {
        const r = gateio(p, await c.getSpotCurrencyPair({ currency_pair: contract }));
        const [t] = await c.getSpotTicker({ currency_pair: r.instrument });
        return context(r, t.highest_bid, t.lowest_ask);
      }
      const params = { settle: 'usdt' as const, contract };
      const r = gateio(p, await c.getFuturesContract(params));
      const b = await c.getFuturesOrderBook({ ...params, limit: 1 });
      return context(r, b.bids[0].p, b.asks[0].p);
    }
    case 'kucoin': {
      const { SpotClient, FuturesClient } = await import('kucoin-api');
      if (spot) {
        const c = new SpotClient({}, network);
        const r = kucoin(p, (await c.getSymbol({ symbol: dash })).data);
        const { data } = await c.getTicker({ symbol: r.instrument });
        return context(r, data.bestBid, data.bestAsk);
      }
      const c = new FuturesClient({}, network);
      const r = kucoin(p, (await c.getSymbols()).data);
      const { data } = await c.getTicker({ symbol: r.instrument });
      return context(r, data.bestBidPrice, data.bestAskPrice);
    }
    case 'coinbase': {
      const { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } = await import('coinbase-api');
      if (spot) {
        const c = new CBAdvancedTradeClient({}, network);
        const r = coinbase(p, await c.getPublicProduct({ product_id: dash }));
        const { pricebook } = await c.getPublicProductBook({ product_id: r.instrument, limit: 1 });
        return context(r, pricebook.bids[0].price, pricebook.asks[0].price);
      }
      const c = new CBAdvancedTradeGlobalClient({}, network);
      const r = coinbase(p, await c.getInstruments({ currency: 'any', kind: 'future', expired: false }));
      const t = await c.getTicker({ instrument_name: r.instrument });
      return context(r, t.best_bid_price, t.best_ask_price);
    }
    case 'kraken': {
      const { SpotClient, DerivativesClient } = await import('@siebly/kraken-api');
      if (spot) {
        const c = new SpotClient({}, network);
        const r = kraken(p, (await c.getAssetPairs()).result);
        const [t] = Object.values((await c.getTicker({ pair: r.instrument })).result);
        return context(r, t.b[0], t.a[0]);
      }
      const c = new DerivativesClient({}, network);
      const r = kraken(p, (await c.getInstruments()).instruments);
      const { ticker } = await c.getTicker({ symbol: r.instrument });
      return context(r, ticker.bid, ticker.ask);
    }
    case 'htx': {
      const { SpotClient, FuturesClient } = await import('@siebly/htx-api');
      if (spot) {
        const c = new SpotClient({}, network);
        const r = htx(
          p,
          (await c.getMarketSymbolsSettings({ symbols: (p.base + p.quote).toLowerCase() })).data,
        );
        const { tick } = await c.getTicker({ symbol: r.instrument });
        return context(r, tick.bid[0], tick.ask[0]);
      }
      const c = new FuturesClient({}, network);
      const r = htx(p, (await c.getLinearSwapContractInfo({ contract_code: dash })).data);
      const { tick } = await c.getLinearSwapTicker({ contract_code: r.instrument });
      return context(r, tick.bid[0], tick.ask[0]);
    }
    case 'hyperliquid': {
      const { RestClient } = await import('@siebly/hyperliquid-api');
      const c = new RestClient({}, network);
      const r = hyperliquid(p, spot ? await c.getSpotMetadata() : await c.getPerpMetadata());
      const { levels } = await c.getOrderBook({ coin: r.instrument });
      return context(r, levels[0][0].px, levels[1][0].px);
    }
  }
}

export async function fetchVenueContext({ exchange, market, symbol, fixture }: Lookup) {
  if (!exchanges.includes(exchange) || !['spot', 'perp'].includes(market))
    throw new Error('Invalid venue or market');
  if (typeof symbol !== 'string' || !/^[A-Z0-9._-]{1,32}\/[A-Z0-9._-]{1,32}$/.test(symbol))
    throw new Error('Expected symbol BASE/QUOTE');
  const [base, quote] = symbol.split('/');
  const p = { exchange, market, symbol, base, quote };
  if (fixture === true) return context(parsers[exchange](p, fixtures[exchange][market]), '49999', '50001');
  rejectTrace();
  try {
    return await live(p);
  } catch {
    throw new Error('Public order book or instrument lookup failed for ' + exchange + ' ' + market);
  }
}
