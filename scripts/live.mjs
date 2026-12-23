// Explicit keyless public-market smoke check. No authenticated client is created.
import { executeBracket, exchanges } from '../dist/index.js';

const symbols = {
  gateio: ['BTC/USDT', 'BTC/USDT'],
  kucoin: ['BTC/USDT', 'BTC/USDT'],
  coinbase: ['BTC/USD', 'BTC/USDC'],
  kraken: ['BTC/USD', 'BTC/USD'],
  htx: ['BTC/USDT', 'BTC/USDT'],
  hyperliquid: ['UBTC/USDC', 'BTC/USDC'],
};
for (const exchange of exchanges) {
  for (const market of ['spot', 'perp']) {
    const symbol = symbols[exchange][market === 'spot' ? 0 : 1];
    try {
      // Allow at least one whole BTC contract lot across a wide range of prices.
      const { state, plan } = await executeBracket({
        exchange,
        market,
        symbol,
        side: 'buy',
        quoteAmount: '2000',
        maxOrderNotional: '2000',
        maxRiskQuote: '25',
        stopLossBps: '100',
        riskReward: '2',
      });
      if (state !== 'dry_run') throw new Error('Unexpected state');
      console.log(JSON.stringify({ state, plan }));
    } catch (e) {
      console.error(exchange, market, symbol, e.message);
      process.exitCode = 1;
    }
  }
}
