# Bracket order manager 0.1.0

## Goal
Plan and supervise a risk-sized spot or linear perpetual bracket on Gate, KuCoin, Coinbase, Kraken, HTX and Hyperliquid through their Siebly SDKs.

## Decisions
Use decimal strings throughout the ESM API. Normalize public books and instrument metadata into base units, retaining the native unit for execution. Apply tick rounding before sizing. Bound risk-sized positions by the notional budget and reject unsafe fixed orders. Dry-run is the default. Live execution uses a single-writer journal, durable submission intents, scoped cancellation and supervised exits. Keep credentials inside the SDK boundary. Provide an offline fixture and explicit keyless public smoke script.

## Acceptance criteria
- Twelve market integrations, strict directional prices, conservative lot rounding, explicit budgets and reproducible metrics.
- Live gating and caps before submission, OCO supervision after fill, durable IDs and targeted cleanup after interruption or failure.
- CLI plan, run, status and cancel, typed ESM exports, GitHub installation, reproducible example and credential documentation.

## Test plan
Use isolated mocked SDKs and block network during tests. Cover normalization and sizing, invalid inputs, caps, live gates, both exit paths, interruption and timeout, replay, ambiguous submissions and redaction. Verify typecheck, build, offline tests and CLI/import from tarball and local Git installations. Leave public live checks to the maintainer.

## Venue-specific execution
Hyperliquid spot requires a supervised stop. Persist the armed stop and trigger decision, watch the executable side of the public book, cancel and confirm the resting target, then submit a tagged spot limit at the planned stop. Expose the stop mode in the plan. Recovery must never send a full-size stop after a partially filled target.
