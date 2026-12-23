import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpotClient } from 'kucoin-api';
import { executeBracket, cancelManagedBracket, journalStatus } from '../dist/index.js';
import { fixtures } from '../dist/fixtures.js';

const input = {
  exchange: 'kucoin',
  market: 'spot',
  symbol: 'BTC/USDT',
  side: 'buy',
  quoteAmount: '80',
  stopLossBps: '100',
  riskReward: '2',
  entryPrice: '50000',
};
function setup(t, winner) {
  const dir = mkdtempSync(join(tmpdir(), 'bracket-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const journal = join(dir, 'run.jsonl');
  const secret = 'fixture-only-' + process.pid;
  for (const k of ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE']) {
    const original = process.env[k];
    process.env[k] = secret;
    t.after(() => (original === undefined ? delete process.env[k] : (process.env[k] = original)));
  }
  const opts = { live: true, pollIntervalMs: 1, journal };
  const rows = new Map(),
    canceled = [],
    placed = [];
  let stopTriggered = false;
  const mock = (name, fn) => t.mock.method(SpotClient.prototype, name, fn);
  mock('getSymbol', () => ({ data: fixtures.kucoin.spot }));
  mock('getTicker', () => ({ data: { bestBid: '49999', bestAsk: '50001' } }));
  function put(a, leg) {
    assert(!rows.has(a.clientOid));
    assert.equal(a.symbol, 'BTC-USDT');
    assert.equal(a.side, leg === 'entry' ? 'buy' : 'sell');
    assert.equal(a.size, '0.0016');
    assert.match(a.clientOid, /^brk-/);
    const id = leg + '-id';
    placed.push(leg);
    rows.set(a.clientOid, { ...a, id, dealSize: '0', active: true, leg });
    assert(journalStatus(journal).unconfirmedClientOrderIds.includes(a.clientOid));
    return { data: { orderId: id } };
  }
  mock('submitHFOrder', (a) => put(a, a.side === 'buy' ? 'entry' : 'tp'));
  mock('submitStopOrder', (a) => {
    assert.equal(a.stopPrice, '49500');
    return put(a, 'sl');
  });
  const control = { fillEntry: true, onInspect() {} };
  mock('getHFOrderDetailsByClientOid', ({ clientOid }) => {
    const row = rows.get(clientOid);
    control.onInspect(row);
    if (
      row.active &&
      ((row.leg === 'entry' && control.fillEntry) || (row.leg === winner && placed.length === 3))
    ) {
      row.active = false;
      row.dealSize = row.size;
    }
    return { data: row };
  });
  function stopInfo(row) {
    if (placed.length === 3 && winner === 'sl' && row.active) stopTriggered = true;
    return { ...row, status: stopTriggered ? 'TRIGGERED' : row.active ? 'NEW' : 'CANCELLED' };
  }
  mock('getStopOrderByOrderId', ({ orderId }) => ({
    data: stopInfo([...rows.values()].find((r) => r.id === orderId)),
  }));
  mock('getStopOrderByClientOid', ({ clientOid }) => ({ data: [stopInfo(rows.get(clientOid))] }));
  function cancel({ orderId }) {
    const owned = [...rows.values()].find((v) => v.id === orderId);
    assert(owned, 'cancellation must identify an order created in this run');
    canceled.push(orderId);
    owned.active = false;
    return { data: { orderId } };
  }
  mock('cancelHFOrder', cancel);
  mock('cancelStopOrderById', cancel);
  return { journal, opts, rows, canceled, placed, control, secret };
}
for (const winner of ['sl', 'tp']) {
  test(winner + ' full fill cancels only the sibling and replays idempotently', async (t) => {
    const h = setup(t, winner);
    const result = await executeBracket(input, h.opts);
    assert.equal(result.state, 'sibling_canceled');
    assert.deepEqual(result.openManagedOrderIds, []);
    assert.deepEqual(h.placed, ['entry', 'sl', 'tp']);
    assert.deepEqual(h.canceled, [winner === 'tp' ? 'sl-id' : 'tp-id']);
    assert.deepEqual(await executeBracket(input, h.opts), result);
    assert.deepEqual(await cancelManagedBracket(h.journal, { live: true }), result);
    const events = readFileSync(h.journal, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).event.state);
    for (const state of [
      'planned',
      'entry_submitted',
      'entry_filled',
      'exits_placed',
      winner + '_filled',
      'sibling_canceled',
    ])
      assert(events.includes(state), state);
    assert(!readFileSync(h.journal, 'utf8').includes(h.secret));
  });
}
test('dry default and live credential/fixture guards', async (t) => {
  const h = setup(t, 'tp');
  const r = await executeBracket(input, { journal: h.journal });
  assert.equal(r.state, 'dry_run');
  assert.deepEqual(h.placed, []);
  await assert.rejects(executeBracket({ ...input, fixture: true }, h.opts), /Fixture/);
  delete process.env.KUCOIN_API_KEY;
  await assert.rejects(executeBracket(input, h.opts), /Missing environment/);
  await assert.rejects(cancelManagedBracket(h.journal), /explicit live/);
});
test('caps are durable and block the first private call', async (t) => {
  const h = setup(t, 'tp');
  for (const [k, v] of [
    ['maxOpenOrders', 1],
    ['maxOrderNotional', '50'],
    ['maxRiskQuote', '0.1'],
  ]) {
    const journal = h.journal + k;
    await assert.rejects(executeBracket({ ...input, [k]: v }, { ...h.opts, journal }), new RegExp(k));
    assert.equal(journalStatus(journal).state, 'cap_blocked');
  }
  assert.deepEqual(h.placed, []);
});
for (const mode of ['timeout', 'abort', 'cancel-on-exit']) {
  test(mode + ' scopes cleanup to tracked orders', async (t) => {
    const h = setup(t, 'tp'),
      controller = new AbortController();
    h.control.fillEntry = false;
    if (mode === 'abort') h.control.onInspect = () => controller.abort();
    if (mode === 'cancel-on-exit')
      h.control.onInspect = () => {
        h.control.onInspect = () => {};
        throw Error(h.secret);
      };
    const run = executeBracket(input, {
      ...h.opts,
      entryTimeoutMs: 10,
      signal: controller.signal,
      cancelOnExit: true,
    });
    if (mode === 'cancel-on-exit') await assert.rejects(run, /reconciliation/);
    else assert.equal((await run).state, 'canceled');
    assert.deepEqual(h.canceled, ['entry-id']);
    assert.deepEqual(journalStatus(h.journal).openManagedOrderIds, []);
  });
}
test('lost acknowledgement survives torn tail, resumes by client ID, and never resubmits', async (t) => {
  const h = setup(t, 'sl');
  const put = SpotClient.prototype.submitHFOrder;
  const fail = t.mock.method(SpotClient.prototype, 'submitHFOrder', (a) => {
    put(a);
    throw Error(h.secret);
  });
  await assert.rejects(
    executeBracket(input, h.opts),
    (e) => !String(e).includes(h.secret) && /reconciliation/.test(String(e)),
  );
  const before = journalStatus(h.journal);
  assert.equal(before.unconfirmedClientOrderIds.length, 1);
  appendFileSync(h.journal, '{"event":');
  assert.deepEqual(journalStatus(h.journal), before);
  fail.mock.restore();
  assert.equal((await executeBracket(input, h.opts)).state, 'sibling_canceled');
  assert.deepEqual(h.placed, ['entry', 'sl', 'tp']);
  assert(!readFileSync(h.journal, 'utf8').includes(h.secret));
});
test('cancel reconciles unconfirmed ID and rejects an unrelated venue response', async (t) => {
  const h = setup(t, 'sl');
  h.control.fillEntry = false;
  const put = SpotClient.prototype.submitHFOrder;
  t.mock.method(SpotClient.prototype, 'submitHFOrder', (a) => {
    put(a);
    throw Error(h.secret);
  });
  await assert.rejects(executeBracket(input, h.opts));
  const mismatch = t.mock.method(SpotClient.prototype, 'getHFOrderDetailsByClientOid', () => ({
    data: { id: 'foreign-id', clientOid: 'another-order', symbol: 'BTC-USDT', active: true },
  }));
  await assert.rejects(cancelManagedBracket(h.journal, { live: true }), /could not be confirmed/);
  assert.deepEqual(h.canceled, []);
  mismatch.mock.restore();
  assert.equal((await cancelManagedBracket(h.journal, { live: true })).state, 'canceled');
  assert.deepEqual(h.canceled, ['entry-id']);
});
test('concurrent writer refuses the same journal before another private call', async (t) => {
  const h = setup(t, 'tp');
  h.control.fillEntry = false;
  let entered;
  const ready = new Promise((ok) => {
    entered = ok;
  });
  h.control.onInspect = () => entered();
  const controller = new AbortController();
  const active = executeBracket(input, { ...h.opts, signal: controller.signal });
  await ready;
  await assert.rejects(cancelManagedBracket(h.journal, { live: true }), /lock/);
  controller.abort();
  await active;
  assert.deepEqual(h.placed, ['entry']);
});
test('live mode cannot disable durable tracking with an empty journal path', async (t) => {
  const h = setup(t, 'tp');
  await assert.rejects(executeBracket(input, { ...h.opts, journal: '' }), /journal path/);
  assert.deepEqual(h.placed, []);
});
test('a linked journal shares the single-writer lock', async (t) => {
  const h = setup(t, 'tp');
  const { linkSync } = await import('node:fs');
  h.control.fillEntry = false;
  const controller = new AbortController();
  const ready = new Promise((ok) => {
    h.control.onInspect = ok;
  });
  const active = executeBracket(input, { ...h.opts, signal: controller.signal });
  await ready;
  try {
    linkSync(h.journal, h.journal + '.alias');
    await assert.rejects(cancelManagedBracket(h.journal + '.alias', { live: true }), /lock/);
  } finally {
    controller.abort();
    await active;
  }
  assert.deepEqual(h.canceled, ['entry-id']);
});
