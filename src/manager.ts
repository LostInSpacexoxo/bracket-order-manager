import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { D } from './decimal.js';
import { CapError, planBracket, type BracketPlan } from './plan.js';
import { Journal, digest, withJournal, type ManagedOrder } from './journal.js';
import { connect, credentials } from './trading/index.js';
import { clientId, orderId, type Gateway, type Leg } from './trading/order.js';
import type { BracketInput } from './types.js';

export interface RunOptions {
  live?: boolean;
  journal?: string;
  cancelOnExit?: boolean;
  entryTimeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

function requestKey(i: BracketInput) {
  const keys: (keyof BracketInput)[] = ['exchange','market','symbol','side','fixture','entryPrice','entryOffsetBps',
    'quoteAmount','baseAmount','riskQuote','takeProfitPrice','takeProfitBps','riskReward','stopLossPrice','stopLossBps',
    'maxOrderNotional','maxRiskQuote','maxOpenOrders'];
  return digest(JSON.stringify(keys.map(k => i[k] ?? null)));
}

function caps(plan: BracketPlan, count: number) {
  const quantity = new D(plan.baseQuantity);
  const notional = quantity.times(plan.entryPrice);
  const risk = quantity.times(new D(plan.entryPrice).minus(plan.stopLossPrice).abs());
  if (!notional.gt(0) || !notional.lte(plan.maxOrderNotional)) throw new CapError('maxOrderNotional exceeded');
  if (!risk.gt(0) || !risk.lte(plan.maxRiskQuote)) throw new CapError('maxRiskQuote exceeded');
  if (count > plan.maxOpenOrders) throw new CapError('maxOpenOrders cannot accommodate the exit pair');
}

async function submit(j: Journal, g: Gateway, leg: Leg) {
  const plan = j.plan!;
  caps(plan,j.active.length + 1);
  const ref = { leg, clientId: clientId(plan,j.nonce,leg) };
  j.record({ state: 'submitting', order: { ...ref, state: 'unconfirmed' } });
  const id = orderId(await g.place(ref));
  j.record({ state: leg === 'entry' ? 'entry_submitted' : 'exit_submitted', order: { ...ref, id, state: 'open' } });
}

async function inspect(j: Journal, g: Gateway, ref: ManagedOrder) {
  const o = await g.inspect(ref);
  if (ref.id && o.id !== ref.id) throw new Error('Managed order mismatch');
  const order = { ...ref, ...o, id: orderId(o.id) };
  if (order.state !== ref.state || order.id !== ref.id || order.childId !== ref.childId) {
    const state = order.state === 'filled' ? (`${ref.leg}_filled` as const) :
      order.state === 'canceled' ? 'order_canceled' : ref.leg === 'entry' ? 'entry_submitted' : 'exit_submitted';
    j.record({ state, order });
  }
  return order;
}

async function cancelOne(j: Journal, g: Gateway, ref: ManagedOrder) {
  let order = await inspect(j,g,ref);
  if (order.state === 'open') {
    await g.cancel(ref, { ...order, state: 'open' });
    // Cancellation acceptance may race a fill. Retain the ID until terminal.
    for (let n = 0; n < 8; n++) {
      order = await inspect(j,g,order);
      if (order.state !== 'open') break;
      await sleep(250);
    }
    if (order.state === 'open') throw new Error('Pending cancellation');
  }
  return order;
}

async function cleanup(j: Journal, g: Gateway) {
  if (!j.canceling) j.record({ state: 'cancel_requested' });
  let failed = false;
  for (const ref of j.active) {
    try { await cancelOne(j,g,ref); }
    catch { failed = true; }
  }
  if (failed) throw new Error('Cancellation remains unconfirmed');
  j.record({ state: 'canceled' });
}

async function closeExit(j: Journal, g: Gateway, leg: 'tp' | 'sl') {
  const sibling = j.orders[leg === 'sl' ? 'tp' : 'sl'];
  if (!sibling) return;
  const result = sibling.state === 'canceled' || sibling.state === 'filled' ? sibling : await cancelOne(j,g,sibling);
  if (result.state !== 'canceled' || result.partial) throw new Error('Both exits traded');
  j.record({ state: 'sibling_canceled' });
}

// Hyperliquid spot cannot hold a native trigger. Persist the crossing before
// releasing the TP reservation, so a restart never loses or repeats the decision.
async function superviseSpotStop(j: Journal, g: Gateway, signal?: AbortSignal) {
  if (!g.stopReached) throw new Error('Missing supervised stop price feed');
  if (!j.stopArmed) j.record({ state: 'stop_armed' });
  let target = j.orders.tp;
  if (target && (target.state === 'open' || target.state === 'unconfirmed')) target = await inspect(j,g,target);
  if (target?.state === 'filled') {
    j.record({ state: 'sibling_canceled' });
    return true;
  }
  if (!j.stopTriggered && await g.stopReached()) j.record({ state: 'stop_triggered' });
  if (signal?.aborted) return false;
  if (!j.stopTriggered) {
    if (target?.state === 'canceled') throw new Error('Target canceled before trigger');
    if (!target) {
      await submit(j,g,'tp');
      j.record({ state: 'exits_placed' });
    }
    return false;
  }
  if (target && target.state !== 'canceled') target = await cancelOne(j,g,target);
  if (target?.state === 'filled') {
    j.record({ state: 'sibling_canceled' });
    return true;
  }
  if (target?.partial) throw new Error('Partial target requires size reconciliation');
  if (signal?.aborted) return false;
  if (!j.orders.sl) await submit(j,g,'sl');
  const stop = await inspect(j,g,j.orders.sl!);
  if (stop.state === 'canceled') throw new Error('Protective order canceled');
  return stop.state === 'filled';
}

async function supervise(j: Journal, g: Gateway, options: RunOptions, interval: number) {
  if (!j.orders.entry && !options.signal?.aborted && !j.canceling) await submit(j,g,'entry');
  while (true) {
    if (options.signal?.aborted || j.canceling) { await cleanup(j,g); return; }
    const entry = j.orders.entry!;
    if (entry.state !== 'filled') {
      if (entry.state === 'canceled') throw new Error('Entry canceled');
      const current = await inspect(j,g,entry);
      if (current.state === 'filled') continue;
      if (current.state === 'canceled') throw new Error('Entry canceled');
      if (options.entryTimeoutMs !== undefined && Date.now() >= j.entrySince + options.entryTimeoutMs) {
        await cleanup(j,g); return;
      }
    } else if (j.plan!.stopMode === 'supervised') {
      if (await superviseSpotStop(j,g,options.signal)) return;
    } else {
      const winner = (['sl','tp'] as const).find(leg => j.orders[leg]?.state === 'filled');
      if (winner) { await closeExit(j,g,winner); return; }
      for (const leg of ['sl','tp'] as const) {
        if (options.signal?.aborted) break;
        if (!j.orders[leg]) {
          await submit(j,g,leg);
          if (leg === 'tp') j.record({ state: 'exits_placed' });
        }
        const ref = j.orders[leg]!;
        const o = ref.state === 'open' || ref.state === 'unconfirmed' ? await inspect(j,g,ref) : ref;
        if (o.state === 'filled') {
          await closeExit(j,g,leg);
          return;
        }
        if (o.state === 'canceled') throw new Error('Exit canceled before full fill');
      }
      if (!options.signal?.aborted && j.last !== 'exits_placed') j.record({ state: 'exits_placed' });
    }
    const timeoutLeft = entry.state !== 'filled' && options.entryTimeoutMs !== undefined ?
      Math.max(0, j.entrySince + options.entryTimeoutMs - Date.now()) : interval;
    try { await sleep(Math.min(interval,timeoutLeft), undefined, { signal: options.signal }); }
    catch (e) { if (!options.signal?.aborted) throw e; }
  }
}

export async function executeBracket(i: BracketInput & RunOptions, opts: RunOptions = {}) {
  const options = { ...i, ...opts }, live = options.live === true;
  const interval = options.pollIntervalMs ?? 1000;
  for (const v of [interval, options.entryTimeoutMs ?? 1])
    if (!Number.isSafeInteger(v) || v < 1 || v > 2147483647) throw new Error('Timeouts must be positive 32-bit integers');
  if (live) {
    credentials(i.exchange,i.market);
    if (i.fixture) throw new Error('Fixture prices cannot be submitted live');
  }
  return withJournal(options.journal ?? (live ? './bracket.jsonl' : undefined), async j => {
    const request = requestKey(i);
    if (j.plan && (j.request !== request || j.live !== live)) throw new Error('Journal belongs to a different bracket or mode');
    if (!j.plan) {
      let plan: BracketPlan;
      try { plan = await planBracket(i); }
      catch (e) {
        j.record({ state: e instanceof CapError ? 'cap_blocked' : 'error', live });
        throw e;
      }
      j.record({ state: 'planned', plan, live, nonce: randomBytes(16).toString('hex'), request });
    }
    if (['dry_run','sibling_canceled','canceled'].includes(j.last!) ||
        (j.last === 'sl_filled' && !j.active.length)) return j.status();
    let gateway: Gateway | undefined;
    try {
      caps(j.plan!,2);
      if (live) {
        gateway = await connect(j.plan!);
        await supervise(j,gateway,options,interval);
      } else j.record({ state: 'dry_run' });
    } catch (e) {
      if (gateway && (options.cancelOnExit || options.signal?.aborted) && !j.canceling) {
        try { await cleanup(j,gateway); } catch { /* Durably retained pending orders. */ }
      }
      const reason = e instanceof CapError ? e.message : 'Order outcome needs reconciliation. Check journal and venue.';
      j.record({ state: e instanceof CapError ? 'cap_blocked' : 'error', reason });
      throw new Error(reason);
    }
    return j.status();
  });
}

export async function cancelManagedBracket(file: string, options: Pick<RunOptions,'live'> = {}) {
  if (options.live !== true) throw new Error('Managed cancellation requires explicit live mode');
  return withJournal(file, async j => {
    if (!j.plan) throw new Error('No bracket in journal');
    if (!j.live || j.last === 'canceled' || j.last === 'sibling_canceled') return j.status();
    credentials(j.plan.exchange,j.plan.market);
    try { await cleanup(j,await connect(j.plan)); }
    catch {
      const reason = 'Managed cancellation could not be confirmed. Check journal and venue.';
      j.record({ state: 'error', reason });
      throw new Error(reason);
    }
    return j.status();
  });
}
