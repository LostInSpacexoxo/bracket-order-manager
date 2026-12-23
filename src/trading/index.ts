import { exchanges, type Exchange, type Market } from '../types.js';
import type { BracketPlan } from '../plan.js';
import type { Gateway } from './order.js';

export function rejectTrace() {
  if (
    ['GATETRACE', 'KUCOINTRACE', 'CBTRACE', 'KRAKENTRACE', 'HTXTRACE', 'NODE_DEBUG'].some(
      (k) => process.env[k],
    )
  )
    throw new Error('Disable SDK and Node network tracing before using exchange clients');
}

function env(name: string) {
  const value = process.env[name];
  if (!value?.trim()) throw new Error('Missing environment variable ' + name);
  return value;
}
export function credentials(exchange: Exchange, market: Market) {
  if (!exchanges.includes(exchange) || !['spot', 'perp'].includes(market))
    throw new Error('Invalid venue or market');
  rejectTrace();
  if (exchange === 'hyperliquid') {
    env('HYPERLIQUID_PRIVATE_KEY');
    env('HYPERLIQUID_ACCOUNT_ADDRESS');
    return;
  }
  const prefix = exchange === 'kraken' && market === 'perp' ? 'KRAKEN_FUTURES' : exchange.toUpperCase();
  env(prefix + '_API_KEY');
  env(prefix + '_API_SECRET');
  if (exchange === 'kucoin') env('KUCOIN_API_PASSPHRASE');
  if (exchange === 'htx' && market === 'spot') env('HTX_SPOT_ACCOUNT_ID');
}

export async function connect(p: BracketPlan): Promise<Gateway> {
  credentials(p.exchange, p.market);
  if (p.exchange === 'hyperliquid')
    return (await import('./hyperliquid.js')).hyperliquid(
      p,
      env('HYPERLIQUID_PRIVATE_KEY'),
      env('HYPERLIQUID_ACCOUNT_ADDRESS'),
    );
  const prefix = p.exchange === 'kraken' && p.market === 'perp' ? 'KRAKEN_FUTURES' : p.exchange.toUpperCase();
  const auth = { apiKey: env(prefix + '_API_KEY'), apiSecret: env(prefix + '_API_SECRET') };
  switch (p.exchange) {
    case 'gateio':
      return (await import('./gate.js')).gate(p, auth);
    case 'kucoin':
      return (await import('./kucoin.js')).kucoin(p, {
        ...auth,
        apiPassphrase: env('KUCOIN_API_PASSPHRASE'),
      });
    case 'coinbase':
      return (await import('./coinbase.js')).coinbase(p, auth);
    case 'kraken':
      return (await import('./kraken.js')).kraken(p, auth);
    case 'htx':
      return (await import('./htx.js')).htx(p, auth);
  }
}
