import type { Exchange, Market } from './types.js';

// Illustrative SDK response payloads, trimmed to fields used by the normalizers.
export const fixtures: Record<Exchange, Record<Market, unknown>> = {
  gateio: {
    spot: {
      id: 'BTC_USDT',
      base: 'BTC',
      quote: 'USDT',
      trade_status: 'tradable',
      precision: 1,
      amount_precision: 5,
      min_base_amount: '0.0001',
      max_base_amount: '100',
      min_quote_amount: '5',
    },
    perp: {
      name: 'BTC_USDT',
      type: 'direct',
      order_price_round: '0.1',
      quanto_multiplier: '0.0001',
      order_size_min: '1',
      order_size_max: '100000',
      enable_decimal: false,
    },
  },
  kucoin: {
    spot: {
      symbol: 'BTC-USDT',
      baseCurrency: 'BTC',
      quoteCurrency: 'USDT',
      enableTrading: true,
      priceIncrement: '0.01',
      baseIncrement: '0.00000001',
      baseMinSize: '0.00001',
      baseMaxSize: '100',
      minFunds: '1',
    },
    perp: [
      {
        symbol: 'XBTUSDTM',
        baseCurrency: 'XBT',
        quoteCurrency: 'USDT',
        settleCurrency: 'USDT',
        expireDate: null,
        isInverse: false,
        status: 'Open',
        tickSize: '0.1',
        lotSize: 1,
        multiplier: '0.001',
        maxOrderQty: 10000,
      },
    ],
  },
  coinbase: {
    spot: {
      product_id: 'BTC-USD',
      product_type: 'SPOT',
      base_currency_id: 'BTC',
      quote_currency_id: 'USD',
      price_increment: '0.01',
      base_increment: '0.00000001',
      base_min_size: '0.00001',
      base_max_size: '100',
      quote_min_size: '1',
    },
    perp: [
      {
        instrument_name: 'BTC_USDC-PERPETUAL',
        kind: 'future',
        settlement_period: 'perpetual',
        instrument_type: 'linear',
        is_active: true,
        base_currency: 'BTC',
        quote_currency: 'USDC',
        tick_size: '0.1',
        min_trade_amount: '0.0002',
        contract_size: '0.0001',
        qty_tick_size: '0.0001',
        tick_size_steps: [],
      },
    ],
  },
  kraken: {
    spot: {
      XXBTZUSD: {
        altname: 'XBTUSD',
        wsname: 'XBT/USD',
        lot_decimals: 8,
        lot_multiplier: 1,
        tick_size: '0.1',
        ordermin: '0.00005',
        costmin: '0.5',
        status: 'online',
      },
    },
    perp: [
      {
        symbol: 'PF_XBTUSD',
        base: 'XBT',
        quote: 'USD',
        type: 'flexible_futures',
        tradeable: true,
        tickSize: '0.5',
        contractSize: 1,
        contractValueTradePrecision: 4,
      },
    ],
  },
  htx: {
    spot: [
      { symbol: 'btcusdt', bc: 'btc', qc: 'usdt', state: 'online', pp: 2, ap: 6, maxoa: '500', minov: '5' },
    ],
    perp: [
      {
        symbol: 'BTC',
        contract_code: 'BTC-USDT',
        business_type: 'swap',
        contract_status: 1,
        contract_size: '0.001',
        price_tick: '0.1',
      },
    ],
  },
  hyperliquid: {
    spot: {
      tokens: [
        { name: 'USDC', index: 0, szDecimals: 2 },
        { name: 'UBTC', index: 197, szDecimals: 5 },
      ],
      universe: [{ name: '@142', tokens: [197, 0] }],
    },
    perp: { universe: [{ name: 'BTC', szDecimals: 5 }], collateralToken: 0 },
  },
};
