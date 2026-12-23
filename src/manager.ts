import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { D } from './decimal.js';
import { CapError, planBracket, type BracketPlan } from './plan.js';
import { Journal, digest, withJournal, type ManagedOrder } from './journal.js';
import { connect, credentials } from './trading/index.js';
import { clientId, orderId, type Gateway, type Leg } from './trading/order.js';
import type { BracketInput } from './types.js';

class LifecycleError extends Error {}

export interface RunOptions {
  live?: boolean;
  journal?: string;
  cancelOnExit?: boolean;
  entryTimeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

function requestKey(input: BracketInput) {
  const keys: (keyof BracketInput)[] = [
    'exchange',
    'market',
    'symbol',
    'side',
    'fixture',
    'entryPrice',
    'entryOffsetBps',
    'quoteAmount',
    'baseAmount',
    'riskQuote',
    'takeProfitPrice',
    'takeProfitBps',
    'riskReward',
    'stopLossPrice',
    'stopLossBps',
    'maxOrderNotional',
    'maxRiskQuote',
    'maxOpenOrders',
  ];
  return digest(JSON.stringify(keys.map((k) => input[k] ?? null)));
}

function caps(plan: BracketPlan, count: number) {
  const quantity = new D(plan.baseQuantity);
  const notional = quantity.times(plan.entryPrice);
  const risk = quantity.times(new D(plan.entryPrice).minus(plan.stopLossPrice).abs());
  if (!notional.gt(0) || !notional.lte(plan.maxOrderNotional))
    throw new CapError('maxOrderNotional exceeded');
  if (!risk.gt(0) || !risk.lte(plan.maxRiskQuote)) throw new CapError('maxRiskQuote exceeded');
  if (count > plan.maxOpenOrders) throw new CapError('maxOpenOrders cannot accommodate the exit pair');
}

async function submit(journal: Journal, gateway: Gateway, leg: Leg) {
  const plan = journal.plan!;
  caps(plan, journal.active.length + 1);
  const ref = { leg, clientId: clientId(plan, journal.nonce, leg) };
  journal.record({ state: 'submitting', order: { ...ref, state: 'unconfirmed' } });
  const id = orderId(await gateway.place(ref));
  journal.record({
    state: leg === 'entry' ? 'entry_submitted' : 'exit_submitted',
    order: { ...ref, id, state: 'open' },
  });
}

async function inspect(journal: Journal, gateway: Gateway, ref: ManagedOrder) {
  const observed = await gateway.inspect(ref);
  if (ref.id && observed.id !== ref.id) throw new Error('Managed order mismatch');
  const order = { ...ref, ...observed, id: orderId(observed.id) };
  if (order.state !== ref.state || order.id !== ref.id || order.childId !== ref.childId) {
    const state =
      order.state === 'filled'
        ? (`${ref.leg}_filled` as const)
        : order.state === 'canceled'
          ? 'order_canceled'
          : ref.leg === 'entry'
            ? 'entry_submitted'
            : 'exit_submitted';
    journal.record({ state, order });
  }
  return order;
}

async function cancelOne(journal: Journal, gateway: Gateway, ref: ManagedOrder) {
  let order = await inspect(journal, gateway, ref);
  if (order.state === 'open') {
    await gateway.cancel(ref, { ...order, state: 'open' });
    // Cancellation acceptance may race a fill. Retain the ID until terminal.
    for (let n = 0; n < 8; n++) {
      order = await inspect(journal, gateway, order);
      if (order.state !== 'open') break;
      await sleep(250);
    }
    if (order.state === 'open') throw new Error('Pending cancellation');
  }
  return order;
}

async function cleanup(journal: Journal, gateway: Gateway) {
  if (!journal.canceling) journal.record({ state: 'cancel_requested' });
  let failed = false;
  for (const ref of journal.active) {
    try {
      await cancelOne(journal, gateway, ref);
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error('Cancellation remains unconfirmed');
  const partial = Object.values(journal.orders).some((order) => order.partial);
  journal.record({
    state: 'canceled',
    ...(partial ? { reason: 'Order canceled after a partial fill. Review the remaining position.' } : {}),
  });
}

async function closeExit(journal: Journal, gateway: Gateway, leg: 'tp' | 'sl') {
  const sibling = journal.orders[leg === 'sl' ? 'tp' : 'sl'];
  if (!sibling) return;
  const result =
    sibling.state === 'canceled' || sibling.state === 'filled'
      ? sibling
      : await cancelOne(journal, gateway, sibling);
  if (result.state !== 'canceled' || result.partial) throw new LifecycleError('Both exits traded');
  journal.record({ state: 'sibling_canceled' });
}

// Hyperliquid spot cannot hold a native trigger. Persist the crossing before
// releasing the TP reservation, so a restart never loses or repeats the decision.
async function superviseSpotStop(journal: Journal, gateway: Gateway, signal?: AbortSignal) {
  if (!gateway.stopReached) throw new Error('Missing supervised stop price feed');
  if (!journal.stopArmed) journal.record({ state: 'stop_armed' });
  let target = journal.orders.tp;
  if (target && (target.state === 'open' || target.state === 'unconfirmed'))
    target = await inspect(journal, gateway, target);
  if (target?.state === 'filled') {
    journal.record({ state: 'sibling_canceled' });
    return true;
  }
  if (!journal.stopTriggered && (await gateway.stopReached())) journal.record({ state: 'stop_triggered' });
  if (signal?.aborted) return false;
  if (!journal.stopTriggered) {
    if (target?.state === 'canceled') throw new LifecycleError('Target canceled before trigger');
    if (!target) {
      await submit(journal, gateway, 'tp');
      journal.record({ state: 'exits_placed' });
    }
    return false;
  }
  if (target && target.state !== 'canceled') target = await cancelOne(journal, gateway, target);
  if (target?.state === 'filled') {
    journal.record({ state: 'sibling_canceled' });
    return true;
  }
  if (target?.partial) throw new LifecycleError('Partial target requires size reconciliation');
  if (signal?.aborted) return false;
  if (!journal.orders.sl) await submit(journal, gateway, 'sl');
  const stop = await inspect(journal, gateway, journal.orders.sl!);
  if (stop.state === 'canceled') throw new LifecycleError('Protective order canceled');
  return stop.state === 'filled';
}

async function supervise(journal: Journal, gateway: Gateway, options: RunOptions, interval: number) {
  if (!journal.orders.entry && !options.signal?.aborted && !journal.canceling)
    await submit(journal, gateway, 'entry');
  while (true) {
    if (options.signal?.aborted || journal.canceling) {
      await cleanup(journal, gateway);
      return;
    }
    const entry = journal.orders.entry!;
    if (entry.state !== 'filled') {
      if (entry.state === 'canceled') throw new LifecycleError('Entry canceled');
      const current = await inspect(journal, gateway, entry);
      if (current.state === 'filled') continue;
      if (current.state === 'canceled') throw new LifecycleError('Entry canceled');
      if (options.entryTimeoutMs !== undefined && Date.now() >= journal.entrySince + options.entryTimeoutMs) {
        await cleanup(journal, gateway);
        return;
      }
    } else if (journal.plan!.stopMode === 'supervised') {
      if (await superviseSpotStop(journal, gateway, options.signal)) return;
    } else {
      const winner = (['sl', 'tp'] as const).find((leg) => journal.orders[leg]?.state === 'filled');
      if (winner) {
        await closeExit(journal, gateway, winner);
        return;
      }
      for (const leg of ['sl', 'tp'] as const) {
        if (options.signal?.aborted) break;
        if (!journal.orders[leg]) {
          await submit(journal, gateway, leg);
          if (leg === 'tp') journal.record({ state: 'exits_placed' });
        }
        const ref = journal.orders[leg]!;
        const observed =
          ref.state === 'open' || ref.state === 'unconfirmed' ? await inspect(journal, gateway, ref) : ref;
        if (observed.state === 'filled') {
          await closeExit(journal, gateway, leg);
          return;
        }
        if (observed.state === 'canceled') throw new LifecycleError('Exit canceled before full fill');
      }
      if (!options.signal?.aborted && journal.last !== 'exits_placed')
        journal.record({ state: 'exits_placed' });
    }
    const timeoutLeft =
      entry.state !== 'filled' && options.entryTimeoutMs !== undefined
        ? Math.max(0, journal.entrySince + options.entryTimeoutMs - Date.now())
        : interval;
    try {
      await sleep(Math.min(interval, timeoutLeft), undefined, { signal: options.signal });
    } catch (e) {
      if (!options.signal?.aborted) throw e;
    }
  }
}

export async function executeBracket(requested: BracketInput & RunOptions, opts: RunOptions = {}) {
  const input = { ...requested };
  const options = { ...input, ...opts },
    live = options.live === true;
  const interval = options.pollIntervalMs ?? 1000;
  for (const v of [interval, options.entryTimeoutMs ?? 1])
    if (!Number.isSafeInteger(v) || v < 1 || v > 2147483647)
      throw new Error('Timeouts must be positive 32-bit integers');
  if (live) {
    credentials(input.exchange, input.market);
    if (input.fixture) throw new Error('Fixture prices cannot be submitted live');
  }
  return withJournal(options.journal ?? (live ? './bracket.jsonl' : undefined), async (journal) => {
    const request = requestKey(input);
    if (journal.plan && (journal.request !== request || journal.live !== live))
      throw new Error('Journal belongs to a different bracket or mode');
    if (!journal.plan) {
      let plan: BracketPlan;
      try {
        plan = await planBracket(input);
      } catch (e) {
        journal.record({ state: e instanceof CapError ? 'cap_blocked' : 'error', live });
        throw e;
      }
      journal.record({ state: 'planned', plan, live, nonce: randomBytes(16).toString('hex'), request });
    }
    if (
      ['dry_run', 'sibling_canceled', 'canceled'].includes(journal.last!) ||
      (journal.last === 'sl_filled' && !journal.active.length)
    )
      return journal.status();
    let gateway: Gateway | undefined;
    try {
      caps(journal.plan!, 2);
      if (live) {
        gateway = await connect(journal.plan!);
        await supervise(journal, gateway, options, interval);
      } else journal.record({ state: 'dry_run' });
    } catch (e) {
      if (gateway && (options.cancelOnExit || options.signal?.aborted) && !journal.canceling) {
        try {
          await cleanup(journal, gateway);
        } catch {
          /* Durably retained pending orders. */
        }
      }
      const reason =
        e instanceof CapError || e instanceof LifecycleError
          ? e.message
          : 'Order outcome needs reconciliation. Check journal and venue.';
      journal.record({ state: e instanceof CapError ? 'cap_blocked' : 'error', reason });
      throw new Error(reason);
    }
    return journal.status();
  });
}

export async function cancelManagedBracket(file: string, options: Pick<RunOptions, 'live'> = {}) {
  if (options.live !== true) throw new Error('Managed cancellation requires explicit live mode');
  return withJournal(file, async (journal) => {
    if (!journal.plan) throw new Error('No bracket in journal');
    if (!journal.live || journal.last === 'canceled' || journal.last === 'sibling_canceled')
      return journal.status();
    credentials(journal.plan.exchange, journal.plan.market);
    try {
      await cleanup(journal, await connect(journal.plan));
    } catch {
      const reason = 'Managed cancellation could not be confirmed. Check journal and venue.';
      journal.record({ state: 'error', reason });
      throw new Error(reason);
    }
    return journal.status();
  });
}
