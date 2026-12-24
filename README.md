# bracket-order-manager

```sh
npm install bracket-order-manager
# or run directly:
npx bracket-order-manager --help
# or install from GitHub:
npm install github:LostInSpacexoxo/bracket-order-manager
```

Plan, size and supervise a limit entry with take-profit and protective stop-loss exits on six crypto exchanges. Node.js 22+ and TypeScript ESM. The CLI and library default to dry-run.

## Plan a bracket

This offline example risks 1 USDT on a 500 USDT stop distance. A full fill of 0.002 BTC at the planned entry would put 100 USDT to work.

```sh
npx bracket-order-manager plan --exchange gateio --market spot --symbol BTC/USDT --side buy --entry-price 50000 --risk-quote 1 --stop-loss-bps 100 --risk-reward 2 --fixture --format table
```

```text
exchange                gateio
market                  spot
symbol                  BTC/USDT
instrument              BTC_USDT
side                    buy
stopMode                native
midpoint                50000
entryPrice              50000
takeProfitPrice         51000
stopLossPrice           49500
baseQuantity            0.002
nativeQuantity          0.002
entryNotional           100
riskQuote               1
rewardQuote             2
riskRewardRatio         2
stopDistanceBps         100
takeProfitDistanceBps   200
maxOrderNotional        100
maxRiskQuote            25
maxOpenOrders           3
```

Omit `--fixture` for current keyless market data. Choose one sizing input, one stop and one target. All prices, amounts and basis points are decimal strings in the API.

| Choice | CLI options | Meaning |
| --- | --- | --- |
| Entry | `--entry-price` or `--entry-offset-bps` | Defaults to 10 bps passive from the bid/ask midpoint. A negative offset crosses toward the other side. |
| Size | `--quote-amount`, `--base-amount` or `--risk-quote` | Fixed quote budget, base units or quote loss budget. |
| Stop | `--stop-loss-price` or `--stop-loss-bps` | Below a buy entry or above a sell entry. |
| Target | `--take-profit-price`, `--take-profit-bps` or `--risk-reward` | Above a buy entry or below a sell entry. A ratio of 2 requests twice the rounded stop distance. |

The planner rounds the entry down for buys and up for sells, and rounds exits toward the entry. It rejects collapsed or inverted brackets. It floors size in native lots after rounding prices, including the base units per contract for linear perps. Risk sizing divides the budget by the rounded loss per lot and limits lots to the entry notional cap. The three legs must all satisfy venue minima. The notional and quote P&L values use decimal.js. Terminating distance and ratio values are exact. Recurring decimals display 48 significant digits. Hyperliquid uses its significant-figure and decimal-place price grids. [Hyperliquid tick and lot sizes](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)

## Run, inspect and cancel

```sh
npx bracket-order-manager run --exchange gateio --market spot --symbol BTC/USDT --side buy --risk-quote 10 --stop-loss-bps 100 --risk-reward 2 --fixture --journal ./preview.jsonl --format json
npx bracket-order-manager status --journal ./preview.jsonl --format json
```

The following commands use the configured exchange account. Run the first command in a foreground process that can stay online through the exit fill.

```sh
npx bracket-order-manager run --exchange gateio --market spot --symbol BTC/USDT --side buy --risk-quote 1 --stop-loss-bps 100 --risk-reward 2 --live --journal ./bracket.jsonl --entry-timeout-ms 15000 --cancel-on-exit
npx bracket-order-manager status --journal ./bracket.jsonl
npx bracket-order-manager cancel --journal ./bracket.jsonl --live
```

**Safety caps.** The defaults are 100 quote units of entry notional, 25 quote units of planned loss at the stop and three simultaneous managed orders. Override them with `--max-order-notional`, `--max-risk-quote` and `--max-open-orders`. Live supervision needs room for two exits. A fixed-size order above the notional or risk cap is refused. The manager checks the planned exposure and available order slots before each submission. Fixture prices are for offline planning and dry runs.

**Lifecycle.** After a full entry fill, the manager places the protective stop first, followed by the take-profit limit. Perp exits request reduce-only. The process polls once per second by default and cancels the surviving sibling on a full exit fill. SIGINT, SIGTERM and entry timeout request targeted cleanup. `--cancel-on-exit` also requests cleanup after a supervision error. Each cancellation checks the tracked identity and verifies the terminal state. Cancellation releases outstanding orders and can leave an acquired position open.

**Hyperliquid spot.** Plans show `stopMode: supervised`. The process arms a local stop after the entry fills and polls the native spot book. When the best bid reaches a long stop, or the best ask reaches a short stop, it records the trigger, confirms cancellation of the target and submits a tagged limit at the stop price. A partial target requires reconciliation before the remaining quantity can be closed. This protection depends on the supervisor staying online. [Hyperliquid spot order capabilities](https://docs.lrvx.dev/how-to/hyperliquid/)

**Execution risk.** Risk and reward use planned prices, before fees, funding and slippage. Stop-limit orders can remain open through a gap. Partial entry fills wait for the full fill before exits are placed. A timeout after a partial fill can leave unprotected inventory. Spot venues can reserve balances for each exit, so the second leg may require additional available inventory. OCO is supervised by this process. Concurrent fills or a disconnected supervisor can leave residual exposure. Review positions and order status after any interruption or error.

**Recovery.** Use one trusted local journal per bracket, per account. The default live path is `./bracket.jsonl`. Each intent is flushed before sending an order, each acknowledgement before sending the next. Run `status` at any time for the plan, last transition, order IDs, triggered children and unconfirmed client IDs. Rerun the same live command with the same account and planning inputs to resume from the recorded prices. A completed journal is idempotent. Use a fresh path for a new bracket. The manager holds a local single-writer lock. Stop the active supervisor before issuing a separate cancel command.

An unknown outcome keeps its client ID in the journal. Recovery looks it up where the venue supports client-ID queries. If an order cannot be verified (for example, its native client tag is absent from the venue’s available history), the manager reports an error and preserves the intent. Inspect that client tag on the venue before starting another bracket. On macOS, an ungraceful exit can leave the journal's IPC lock socket in the temporary directory.

## ESM library

```js
import {
  fetchVenueContext, planBracket, executeBracket, journalStatus, cancelManagedBracket
} from 'bracket-order-manager';

const market = { exchange: 'kucoin', market: 'perp', symbol: 'BTC/USDT', fixture: true };
const context = await fetchVenueContext(market);
const input = { ...market, side: 'sell', entryPrice: '50000', riskQuote: '1',
  stopLossBps: '100', riskReward: '2' };
const plan = await planBracket(input);
const preview = await executeBracket(input, { journal: './preview-perp.jsonl' });
console.log(context.contractSize, plan.baseQuantity, preview.state);
console.log(journalStatus('./preview-perp.jsonl'));
```

For live supervision use public market data, environment credentials and `executeBracket(input, { live: true, journal, signal })`. An AbortSignal requests cleanup. `pollIntervalMs`, `entryTimeoutMs` and `cancelOnExit` are optional. To clean up after the supervisor stops, use `await cancelManagedBracket(journal, { live: true })`.

## Exchanges and credentials

This package uses the Siebly TypeScript SDKs because they are easy to use. They provide typed request/response models, request signing and WebSocket reconnects. This manager uses REST polling. The examples below are also the supported fixture symbols.

| Exchange | Spot / linear perp example | Environment variables for live execution | SDK |
| --- | --- | --- | --- |
| Gate (`gateio`) | BTC/USDT · BTC/USDT | `GATEIO_API_KEY`, `GATEIO_API_SECRET` | [npm](https://www.npmjs.com/package/gateio-api) · [GitHub](https://github.com/sieblyio/gateio-api) |
| KuCoin | BTC/USDT · BTC/USDT | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` | [npm](https://www.npmjs.com/package/kucoin-api) · [GitHub](https://github.com/sieblyio/kucoin-api) |
| Coinbase | BTC/USD · BTC/USDC (Global Derivatives) | `COINBASE_API_KEY`, `COINBASE_API_SECRET` (CDP key name and private key) | [npm](https://www.npmjs.com/package/coinbase-api) · [GitHub](https://github.com/sieblyio/coinbase-api) |
| Kraken | BTC/USD · BTC/USD | Spot uses `KRAKEN_API_KEY`, `KRAKEN_API_SECRET`. Derivatives use `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET`. | [npm](https://www.npmjs.com/package/@siebly/kraken-api) · [GitHub](https://github.com/sieblyio/kraken-api) |
| HTX | BTC/USDT · BTC/USDT (linear swap) | `HTX_API_KEY`, `HTX_API_SECRET`, plus `HTX_SPOT_ACCOUNT_ID` for spot. Perps use V5 cross margin, one-way position mode. | [npm](https://www.npmjs.com/package/@siebly/htx-api) · [GitHub](https://github.com/sieblyio/htx-api) |
| Hyperliquid | UBTC/USDC · BTC/USDC (main perp DEX) | `HYPERLIQUID_PRIVATE_KEY`, `HYPERLIQUID_ACCOUNT_ADDRESS` (trading account to query) | [npm](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |

Use lowercase exchange names in the API and CLI. Keep credentials in the environment. Public plans and dry runs work keyless. Order tags use a random bracket identifier, encoded in native client-ID formats where required. Journals contain order metadata and planned exposure. The package has no telemetry or postinstall hook.

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
npm run verify:package
```

Package verification installs the tarball and current Git commit into separate temporary consumers with npm offline. It needs a cache populated with dependency tarballs and registry metadata, including development dependencies for Git preparation. Set `npm_config_cache` to select that cache. `npm run test:live` is a separate, keyless smoke test for all twelve public markets. It generates dry-run plans and reports failures per market.

MIT license. The venue rule normalizers and decimal input validation derive from the [order-rounding-helper](https://github.com/LostInSpacexoxo/order-rounding-helper) project under the same license.
