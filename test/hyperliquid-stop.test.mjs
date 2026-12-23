import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestClient } from '@siebly/hyperliquid-api';
import { executeBracket, journalStatus } from '../dist/index.js';
import { fixtures } from '../dist/fixtures.js';

for (const partial of [false, true])
  test('supervised spot stop with ' + (partial ? 'partially filled' : 'unfilled') + ' target', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'bracket-spot-stop-')),
      journal = join(dir, 'run.jsonl');
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // Disposable in-memory SDK constructor inputs. All client methods are mocked.
    for (const [k, v] of [
      ['HYPERLIQUID_PRIVATE_KEY', randomBytes(32)],
      ['HYPERLIQUID_ACCOUNT_ADDRESS', randomBytes(20)],
    ]) {
      const previous = process.env[k];
      process.env[k] = '0x' + v.toString('hex');
      t.after(() => (previous === undefined ? delete process.env[k] : (process.env[k] = previous)));
    }
    const orders = [],
      actions = [];
    let transient = true;
    const mock = (name, fn) => t.mock.method(RestClient.prototype, name, fn);
    mock('getSpotMetadata', () => fixtures.hyperliquid.spot);
    mock('getOrderBook', () => ({
      levels: [[{ px: orders.length >= 2 ? '49500' : '49999' }], [{ px: '50001' }]],
    }));
    mock('submitOrder', ({ orders: [o] }) => {
      assert.equal(o.t.limit?.tif, 'Gtc');
      const oid = orders.length + 1;
      orders.push({
        oid,
        coin: '@142',
        cloid: o.c,
        origSz: o.s,
        sz: oid === 2 ? o.s : '0',
        state: oid === 2 ? 'open' : 'filled',
      });
      actions.push('place ' + o.p);
      return { status: 'ok', response: { data: { statuses: [{ resting: { oid } }] } } };
    });
    mock('getOrderStatus', ({ oid }) => {
      const order = orders.find((o) => o.cloid === oid);
      return { status: 'order', order: { order, status: order.state } };
    });
    mock('cancelOrdersByClientOrderId', ({ cancels: [{ cloid }] }) => {
      assert.equal(orders[1].cloid, cloid);
      if (transient) {
        transient = false;
        throw Error('mock transport interrupted');
      }
      actions.push('cancel target');
      orders[1].state = 'canceled';
      if (partial) orders[1].sz = '0.001';
    });
    const i = {
      exchange: 'hyperliquid',
      market: 'spot',
      symbol: 'UBTC/USDC',
      side: 'buy',
      riskQuote: '1',
      entryPrice: '50000',
      stopLossBps: '100',
      riskReward: '2',
    };
    const opts = { live: true, journal, pollIntervalMs: 1 };
    await assert.rejects(executeBracket(i, opts), /reconciliation/);
    assert.deepEqual(journalStatus(journal).openManagedOrderIds, ['2']);
    if (partial) {
      await assert.rejects(executeBracket(i, opts), /reconciliation/);
      assert.deepEqual(actions, ['place 50000', 'place 51000', 'cancel target']);
    } else {
      assert.equal((await executeBracket(i, opts)).state, 'sl_filled');
      assert.deepEqual(actions, ['place 50000', 'place 51000', 'cancel target', 'place 49500']);
    }
  });
