import test from 'node:test';
import assert from 'node:assert/strict';
import { Decimal as D } from 'decimal.js';
import { planBracket } from '../dist/plan.js';
import { fetchVenueContext } from '../dist/context.js';

const defaults = {
  exchange: 'gateio',
  market: 'spot',
  symbol: 'BTC/USDT',
  side: 'buy',
  entryPrice: '50000',
  riskQuote: '1',
  stopLossBps: '100',
  riskReward: '2',
  fixture: true,
};
const matrix = [
  ['gateio', 'BTC/USDT', 'BTC/USDT', '0.00001', '0.0001'],
  ['kucoin', 'BTC/USDT', 'BTC/USDT', '0.00000001', '0.001'],
  ['coinbase', 'BTC/USD', 'BTC/USDC', '0.00000001', '0.0001'],
  ['kraken', 'BTC/USD', 'BTC/USD', '0.00000001', '0.0001'],
  ['htx', 'BTC/USDT', 'BTC/USDT', '0.000001', '0.001'],
  ['hyperliquid', 'UBTC/USDC', 'BTC/USDC', '0.00001', '0.00001'],
];
for (const [exchange, spot, perp, spotStep, perpStep] of matrix) {
  for (const [market, symbol, step] of [
    ['spot', spot, spotStep],
    ['perp', perp, perpStep],
  ]) {
    test(exchange + ' ' + market + ' rounds down in native lots', async () => {
      const i = { ...defaults, exchange, market, symbol, riskQuote: '0.97', entryPrice: '49999.9999' };
      const r = await fetchVenueContext(i),
        p = await planBracket(i);
      assert.equal(new D(r.qtyStep).times(r.contractSize).toFixed(), step);
      assert(new D(p.baseQuantity).mod(step).isZero());
      assert(new D(p.entryPrice).lte(i.entryPrice));
      assert(new D(p.riskQuote).lte(i.riskQuote));
      assert(
        new D(p.riskQuote)
          .plus(new D(step).times(new D(p.entryPrice).minus(p.stopLossPrice)))
          .gt(i.riskQuote),
      );
    });
  }
}
test('exact buy and sell geometry and metrics', async () => {
  for (const side of ['buy', 'sell']) {
    const p = await planBracket({ ...defaults, side });
    assert.equal(p.baseQuantity, '0.002');
    assert.equal(p.entryNotional, '100');
    assert.equal(p.riskQuote, '1');
    assert.equal(p.rewardQuote, '2');
    assert.equal(p.riskRewardRatio, '2');
    assert.equal(p.takeProfitDistanceBps, '200');
    assert.equal(p.stopDistanceBps, '100');
    assert.equal(p.stopLossPrice, side === 'buy' ? '49500' : '50500');
    await assert.rejects(
      planBracket({ ...defaults, side, stopLossBps: undefined, stopLossPrice: '50000' }),
      /geometry/,
    );
    await assert.rejects(
      planBracket({
        ...defaults,
        side,
        riskReward: undefined,
        takeProfitPrice: side === 'buy' ? '49999' : '50001',
      }),
      /geometry/,
    );
  }
});
test('caps, exclusive inputs, minima, and signed entry offsets', async () => {
  const sized = { ...defaults, riskQuote: undefined };
  await assert.rejects(planBracket({ ...sized, quoteAmount: '110' }), /maxOrderNotional/);
  await assert.rejects(planBracket({ ...sized, baseAmount: '0.002', maxRiskQuote: '0.9' }), /maxRiskQuote/);
  assert.equal((await planBracket({ ...defaults, riskQuote: '20' })).entryNotional, '100');
  for (const override of [
    { quoteAmount: '5' },
    { riskQuote: undefined },
    { riskQuote: '0.0001' },
    { stopLossPrice: '1' },
    { takeProfitPrice: '100' },
    { entryOffsetBps: '1' },
    { maxOpenOrders: 0 },
    { entryPrice: NaN },
  ])
    await assert.rejects(planBracket({ ...defaults, ...override }));
  assert.equal((await planBracket({ ...defaults, entryPrice: undefined })).entryPrice, '49950');
  assert.equal(
    (await planBracket({ ...defaults, entryPrice: undefined, entryOffsetBps: '-10' })).entryPrice,
    '50050',
  );
});
test('terminating reward/risk ratios retain more than 48 significant digits', async () => {
  const exact = D.clone({ precision: 256 });
  const stop = new exact(2).pow(156),
    entry = stop.times(2);
  const p = await planBracket({
    ...defaults,
    riskQuote: undefined,
    baseAmount: '0.0001',
    entryPrice: entry.toFixed(),
    stopLossBps: undefined,
    stopLossPrice: stop.toFixed(),
    riskReward: undefined,
    takeProfitPrice: entry.plus(1).toFixed(),
    maxOrderNotional: '1e47',
    maxRiskQuote: '1e47',
  });
  assert.equal(p.riskRewardRatio, new exact(1).div(stop).toFixed());
});
