import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTsLoader } from './helpers/loadTs.mjs';
const load = createTsLoader();
const { reconstructSpotCost, valueAcquisitionCost, formatCostPriceUsd } = load('lib/portfolio/acquisitionCost.ts');
const { attachExchangeCosts } = load('lib/portfolio/exchangeCost.ts');
const { balanceCategoryKey } = load('lib/portfolio/assetCategories.ts');
const { buildSnapshot } = load('lib/portfolio/snapshot.ts');
const trade = (id, qty, gross, patch = {}) => ({ id, time: id * 1000, symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', qty: String(qty), quoteQty: String(gross), commission: '0', commissionAsset: 'USDT', isBuyer: true, ...patch });
const cost = (quantity, costUsd, patch = {}) => ({ quantity, costUsd, source: 'okx', updatedAt: 1000, ...patch });
const balance = (amount, usdValue, acquisitionCost) => ({ asset: 'BTC', amount, usdValue, ...(acquisitionCost ? { acquisitionCost } : {}) });

test('Binance uses the moving average of remaining holdings across buys, sells and a new buy', () => {
  // 2 BTC @100, sell 1 at 300, buy another @200 -> 2 BTC costing 300, not net invested 100.
  const result = reconstructSpotCost('BTC', 2, [trade(3, 1, 200), trade(1, 2, 200), trade(2, 1, 300, { isBuyer: false })], 2000);
  assert.equal(result.costUsd, 300);assert.equal(result.source, 'binance-trades');assert.equal(result.quantity, 2);
  const value = valueAcquisitionCost(balance(2, 400, result));
  assert.equal(value.averagePriceUsd, 150);assert.equal(value.pnlUsd, 100);assert.ok(Math.abs(value.pnlPct - 100 / 3) < 1e-10);
});

test('base and quote fees, duplicate fills and fees paid in a third currency are handled explicitly', () => {
  const baseFee = trade(1, 1, 100, { commission: '.01', commissionAsset: 'BTC' });
  assert.equal(reconstructSpotCost('BTC', .99, [baseFee, baseFee], 1).costUsd, 100);
  assert.equal(reconstructSpotCost('BTC', 1, [trade(1, 1, 100, { commission: '2' })], 1).costUsd, 102);
  assert.match(reconstructSpotCost('BTC', 1, [trade(1, 1, 100, { commission: '.001', commissionAsset: 'BNB' })], 1).note, /未计入其他币种/);
  assert.equal(reconstructSpotCost('BTC', .49, [trade(1, 1, 100), trade(2, .5, 200, { isBuyer: false, commission: '.01', commissionAsset: 'BTC' })], 1).costUsd, 49);
});

test('missing history, non-USD quotes, transfer mismatches and malformed fills never fabricate a cost', () => {
  assert.equal(reconstructSpotCost('BTC', 2, [trade(1, 1, 100)], 1), undefined);
  assert.equal(reconstructSpotCost('BTC', 1, [], 1), undefined);
  assert.equal(reconstructSpotCost('BTC', 1, [trade(1, 1, 2, { quoteAsset: 'ETH' })], 1), undefined);
  assert.equal(reconstructSpotCost('BTC', .5, [trade(1, 1, 100), trade(2, 2, 200, { isBuyer: false })], 1), undefined);
  assert.equal(reconstructSpotCost('BTC', 1, [trade(1, 1, 100, { qty: 'bad' })], 1), undefined);
  // Selling an unknown-cost lot completely permits a new known-cost position.
  assert.equal(reconstructSpotCost('BTC', 1, [trade(1, 1, 2, { quoteAsset: 'ETH' }), trade(2, 1, 100, { isBuyer: false }), trade(3, 1, 200)], 1).costUsd, 200);
});

test('partial OKX coverage and missing quotes do not produce full-position PnL', () => {
  const partial = valueAcquisitionCost(balance(3, 900, cost(1, 200)));
  assert.equal(partial.averagePriceUsd, 200);assert.equal(partial.complete, false);assert.equal(partial.pnlUsd, null);
  assert.equal(valueAcquisitionCost({ ...balance(1, 0, cost(1, 200)), valuationIncomplete: true }).pnlUsd, null);
  assert.equal(valueAcquisitionCost(balance(1, 300, cost(2, 400))), undefined);
  assert.equal(valueAcquisitionCost(balance(1, 300, cost(1, NaN))), undefined);
  assert.equal(valueAcquisitionCost(balance(1, 300, cost(1, 0))).pnlPct, null);
  assert.equal(formatCostPriceUsd(.000025), '$0.000025');
});

test('Binance shares a matched unit cost across spot/earn/funding while excluding derivatives', () => {
  const input = { accounts: [{ label: '现货', balances: [balance(1, 300)] }, { label: '理财', balances: [balance(.5, 150)] }, { label: '资金账户', balances: [balance(.5, 150)] }, { label: 'U本位合约', balances: [balance(10, 3000)] }], totalUsdValue: 3600 };
  const result = attachExchangeCosts(input, 'binance', null, {}, new Map([['BTC', { cost: cost(2, 400, { source: 'binance-trades' }) }]]));
  assert.deepEqual(result.accounts.slice(0, 3).map(a => a.balances[0].acquisitionCost.costUsd), [200, 100, 100]);
  assert.equal(result.accounts[3].balances[0].acquisitionCost, undefined);
  assert.equal(result.balances[0].acquisitionCost.costUsd, 200);assert.equal(result.totalUsdValue, 3600);
  assert.equal(input.accounts[0].balances[0].acquisitionCost, undefined);
  const mismatch = attachExchangeCosts(input, 'binance', null, {}, new Map([['BTC', { cost: cost(1, 400) }]]));
  assert.equal(mismatch.accounts[0].balances[0].acquisitionCost, undefined);
});

test('manual costs override automatic data per wallet and venue; removal restores automatic costs', () => {
  const item = balance(2, 600, cost(2, 400)), input = { balances: [item] };
  const id = balanceCategoryKey({ source: 'okx' }, item), key = JSON.stringify(['0xabc', id]);
  const manual = { [key]: { asset: 'BTC', averagePriceUsd: 250 } };
  const result = attachExchangeCosts(input, 'okx', '0xABC', manual);
  assert.equal(result.balances[0].acquisitionCost.source, 'manual');assert.equal(result.balances[0].acquisitionCost.costUsd, 500);
  assert.equal(attachExchangeCosts(input, 'okx', '0xdef', manual).balances[0].acquisitionCost.source, 'okx');
  assert.equal(attachExchangeCosts(input, 'okx', '0xABC', {}).balances[0].acquisitionCost.costUsd, 400);
});

test('snapshots retain source and complete costs, but omit partial costs for a merged position', () => {
  const snapshot = buildSnapshot({ wallet: '0xabc', binance: { accounts: [{ label: '现货', balances: [balance(2, 600, cost(2, 400, { source: 'binance-trades' }))] }] }, okx: { balances: [balance(3, 900, cost(1, 200))] }, portfolio: { totalUsd: 1500 } });
  const bn = snapshot.positions.find(p => p.source === 'binance'), okx = snapshot.positions.find(p => p.source === 'okx');
  assert.equal(bn.entryPrice, 200);assert.equal(bn.costSource, 'binance-trades');assert.equal(bn.costUsd, 400);assert.equal(bn.pnlUsd, 200);
  assert.equal(okx.entryPrice, undefined);assert.equal(okx.pnlUsd, undefined);
  const exported = load('lib/snapshot/export.ts').snapshotToAiJson(snapshot);
  assert.equal(exported.venues.binance.spotNonStable[0].costSource, 'binance-trades');
  assert.equal(exported.venues.binance.spotNonStable[0].costUsd, 400);
});


test('unavailable Binance futures and grid APIs do not suppress valid spot cost queries', () => {
  const { selectBinanceCostAssets } = load('lib/portfolio/exchangeCost.ts');
  const data = { accounts: [
    { label: '现货', balances: [balance(1, 90000)] },
    { label: '理财', balances: [balance(.5, 45000)] },
    { label: 'U本位合约', balances: [], error: 'Invalid API-key, IP, or permissions for action' },
    { label: '币本位合约', balances: [], error: '该账户尚未开通' },
    { label: '合约网格', balances: [], error: '查询失败' },
  ] };
  assert.deepEqual(selectBinanceCostAssets(data), [['BTC', { amount: 1.5, value: 135000 }]]);
  data.accounts.push({ label: '资金账户', balances: [], error: '资金余额不可用' });
  assert.deepEqual(selectBinanceCostAssets(data), [], 'incomplete spot-like balances cannot be reconciled');
});
