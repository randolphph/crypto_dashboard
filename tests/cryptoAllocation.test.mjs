import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTsLoader } from './helpers/loadTs.mjs';

const load = createTsLoader();
const { CRYPTO_SECTORS, deriveCryptoHoldings, selectCryptoCategoryAssets } = load('lib/accumulation/cryptoHoldings.ts');
const { rollupSectors, sectorSliceValue } = load('lib/accumulation/derive.ts');
const { DEFAULT_ASSET_CATEGORIES, aggregateAssetCategories, balanceCategoryKey, buildClassificationAssets, stockCategoryKey } = load('lib/portfolio/assetCategories.ts');
const config = () => ({
  categories: DEFAULT_ASSET_CATEGORIES, assignments: {}, redirects: {}, defaultCategoryId: 'cash',
  cryptoSymbols: {}, usStockSymbols: {},
});
const getHoldings = (input, settings = config()) => deriveCryptoHoldings(
  selectCryptoCategoryAssets({ banks: [], ...input }, settings), input.deribit,
);

test('crypto totals use dashboard valuations, merge venues, and count each DeFi net position once', () => {
  const cfg = config();
  const rows = getHoldings({
    binance: { totalUsdValue: 550, accounts: [{ label: '现货', balances: [
      { asset: 'BTC', amount: 2, usdValue: 400, acquisitionCost: { source: 'manual', quantity: 2, costUsd: 300, updatedAt: 1 } },
      { asset: 'USDC', amount: 100, usdValue: 100 },
    ] }, { label: 'U 本位合约', balances: [{ asset: 'USDT', amount: 20, usdValue: 20 }] }] },
    okx: { totalUsdValue: 200, balances: [{ asset: 'BTC', amount: 1, usdValue: 200 }] },
    deribit: { totalUsdValue: -50 },
    onchain: [{
      walletId: 'w', walletName: '冷钱包', totalUsdValue: 390, balances: [
        { asset: 'BTC(Bitcoin)', amount: 1, usdValue: 200 },
        { asset: 'aBTC', amount: 1, usdValue: 190, dedupedToDefi: true },
      ],
      defiPositions: [{
        platformId: 'aave', platformName: 'Aave', chainId: '1', network: 'Ethereum', totalUsdValue: 190,
        positions: [{ type: 'save', totalUsdValue: 190, tokens: [{ symbol: 'BTC', amount: 1, usdValue: 190 }] }],
      }],
    }],
    customAssets: [],
  }, cfg);
  const btc = rows.find(row => row.target.symbol === 'BTC');
  assert.equal(btc.currentValue, 800);
  assert.equal(btc.livePrice, 200);
  assert.deepEqual(btc.quantities, [{ unit: '枚', amount: 4, label: undefined }]);
  assert.deepEqual(btc.holdingSources, ['Binance 现货', 'OKX', '冷钱包']);
  assert.equal(btc.pnlUsd, null, 'one account cost cannot stand in for all held coins');
  assert.equal(rows.find(row => row.target.symbol === 'Aave · Ethereum').currentValue, 190);
  assert.equal(rows.find(row => row.target.symbol === 'Aave · Ethereum').target.sector, 'BTC');
  assert.equal(btc.target.sector, 'BTC');
  assert.equal(rows.find(row => row.target.symbol === 'Deribit').currentValue, -50);
  assert.equal(rows.find(row => row.target.symbol === 'Deribit').target.sector, '山寨币');
  assert.equal(rows.some(row => ['USDC', 'aBTC'].includes(row.target.symbol)), false);
  assert.equal(rows.find(row => row.target.symbol === 'Binance · 账户余额调整').currentValue, 30);
  assert.equal(rows.find(row => row.target.symbol === 'USDT').currentValue, 20);
  assert.equal(rows.reduce((sum, row) => sum + row.currentValue, 0), 990);
});

test('the dashboard MSTR association groups equity and token while its option stays a separate contract', () => {
  const stock = { id: 'mstr', broker: 'ibkr', market: 'US', currency: 'USD', kind: 'stock', symbol: 'MSTR.US',
    shares: 2, price: 100, marketValueUsd: 200, costBasis: 70, pnlUsd: 60, changePct: 1, priceUpdatedAt: '2026-12-04T21:00:00Z' };
  const call = { ...stock, id: 'option', kind: 'option', symbol: 'MSTR260619C00110000', price: 2,
    shares: -1, costBasis: 3, marketValueUsd: -200, pnlUsd: 100, multiplier: 100 };
  const cfg = config();
  for (const id of [stock.id, call.id]) cfg.assignments[stockCategoryKey('ibkr', id)] = 'crypto';
  const token = { asset: 'xMSTR', amount: 5, usdValue: 50, stockCost: { underlyingShares: .5, costUsd: 25, pnlUsd: 25 } };
  const input = {
    stocks: { brokers: [{ broker: 'ibkr', positions: [stock, call, { ...stock, id: 'nvda', symbol: 'NVDA' }], cash: [], totalUsdValue: 200 }] },
    okx: { totalUsdValue: 50, balances: [token] },
    customAssets: [],
  };
  assert.equal(getHoldings(input, cfg).length, 3);
  cfg.cryptoSymbols[balanceCategoryKey({ source: 'okx' }, token)] = 'MSTR';
  cfg.cryptoSymbols[stockCategoryKey('ibkr', stock.id)] = 'MSTR';
  const rows = getHoldings(input, cfg);
  const dashboard = aggregateAssetCategories(buildClassificationAssets({ ...input, banks: [] }), cfg).find(bucket => bucket.id === 'crypto');
  assert.deepEqual(rows.map(row => [row.target.symbol, row.currentValue]), dashboard.details.map(row => [row.assetLabel, row.value]));
  const equity = rows.find(row => row.target.symbol === 'MSTR');
  assert.equal(rows.length, 2);
  assert.equal(equity.currentValue, 250);
  assert.equal(equity.livePrice, 100);
  assert.equal(equity.priceUpdatedAt, stock.priceUpdatedAt);
  assert.equal(equity.costBasisLocal, 66);
  assert.equal(equity.pnlUsd, 85);
  assert.deepEqual(equity.quantities.map(q => [q.amount, q.unit]), [[5, '枚'], [2, '股']]);
  assert.deepEqual(equity.holdingSources, ['OKX', 'IBKR']);
  assert.equal(equity.target.sector, 'BTC');
  const option = rows.find(row => row.target.symbol !== 'MSTR');
  assert.equal(option.target.sector, 'BTC');
  assert.equal(option.target.iconSymbol, 'MSTR');
  assert.equal(option.livePrice, 2);
  assert.equal(option.currentValue, -200);
});

test('wrapped BTC stays in the BTC category and position sizes remain in the original units', () => {
  const rows = getHoldings({
    customAssets: [],
    okx: { totalUsdValue: 1450, balances: [
      { asset: 'BTC', amount: .1, usdValue: 1000 },
      { asset: 'cbBTC(Base)', amount: .02, usdValue: 200 },
      { asset: 'ETH', amount: .1, usdValue: 250 },
    ] },
  }, config());
  assert.deepEqual(rows.map(row => [row.target.symbol, row.target.sector, row.currentValue]), [
    ['BTC', 'BTC', 1000], ['CBBTC', 'BTC', 200], ['ETH', '山寨币', 250],
  ]);
});

test('Deribit BTC collateral and options categorize its net equity once', () => {
  const rows = getHoldings({
    customAssets: [],
    deribit: { totalUsdValue: 75000, accountSummaries: [{ currency: 'BTC', balance: .8, equity: .75 }],
      positions: [{ kind: 'option', instrument_name: 'BTC-18DEC26-95000-P', direction: 'sell', size: .5, delta: .27 }],
    },
  }, config());
  assert.deepEqual(rows.map(row => [row.target.symbol, row.target.sector, row.currentValue]), [['Deribit', 'BTC', 75000]]);
});

test('the BTC sector keeps MSTR visible when long stock and short option marks cancel', () => {
  const stock = { id: 'stock', broker: 'ibkr', market: 'US', currency: 'USD', kind: 'stock',
    symbol: 'MSTR', shares: 1, price: 200, marketValueUsd: 200 };
  const short = { ...stock, id: 'put', kind: 'option', symbol: 'MSTR261218P00205000',
    shares: -1, price: 2, multiplier: 100, marketValueUsd: -200 };
  const cfg = config();
  for (const id of [stock.id, short.id]) cfg.assignments[stockCategoryKey('ibkr', id)] = 'crypto';
  const holdings = getHoldings({
    customAssets: [],
    stocks: { brokers: [{ broker: 'ibkr', positions: [stock, short], cash: [], totalUsdValue: 0 }] },
  }, cfg);
  const [btc] = rollupSectors(holdings);
  assert.deepEqual(CRYPTO_SECTORS, ['BTC', '山寨币']);
  assert.equal(btc.sector, 'BTC');
  assert.equal(btc.currentValue, 0);
  assert.equal(sectorSliceValue(btc, 'absolute'), 400);
  assert.equal(sectorSliceValue(btc, 'net'), 0);
});

test('Crypto total uses the same dashboard bucket, including custom assets and exchange adjustments', () => {
  const btc = { asset: 'BTC', amount: 1, usdValue: 100 };
  const xmstr = { asset: 'xMSTR', amount: 2, usdValue: 40 };
  const stock = { id: 'stock', broker: 'ibkr', market: 'US', currency: 'USD', kind: 'stock', symbol: 'MSTR', shares: 1, price: 200, marketValueUsd: 200 };
  const input = {
    okx: { totalUsdValue: 145, balances: [btc, xmstr] },
    deribit: { totalUsdValue: 50 },
    stocks: { brokers: [{ broker: 'ibkr', positions: [stock], cash: [], totalUsdValue: 200 }] },
    banks: [], customAssets: [{ id: 'cold', name: '冷钱包余额', value: 75 }],
  };
  const cfg = config();
  cfg.assignments[balanceCategoryKey({ source: 'okx' }, btc)] = 'cash';
  cfg.assignments['deribit:equity'] = 'cash';
  cfg.assignments['custom:cold'] = 'crypto';
  const rows = getHoldings(input, cfg);
  const cryptoBucket = aggregateAssetCategories(buildClassificationAssets(input), cfg).find(bucket => bucket.id === 'crypto');
  assert.equal(rows.reduce((sum, row) => sum + row.currentValue, 0), cryptoBucket.value);
  assert.equal(cryptoBucket.value, 120);
  assert.deepEqual(rows.map(row => [row.target.symbol, row.currentValue]), [
    ['XMSTR', 40], ['OKX · 账户余额调整', 5], ['冷钱包余额', 75],
  ]);
  assert.equal(rows[0].target.sector, '山寨币');
  cfg.assignments[balanceCategoryKey({ source: 'okx' }, xmstr)] = 'us-stocks';
  cfg.usStockSymbols[balanceCategoryKey({ source: 'okx' }, xmstr)] = 'MSTR';
  assert.equal(getHoldings(input, cfg).some(row => row.target.symbol === 'XMSTR'), false);
});

test('Crypto allocation settings persist separately and reject caps above the total goal', () => {
  const storage = global.localStorage, window = global.window;
  const persisted = new Map();
  global.localStorage = { getItem: key => persisted.get(key) ?? null, setItem: (key, value) => persisted.set(key, value) };
  global.window = { localStorage: global.localStorage };
  try {
    const fresh = () => createTsLoader()('stores/cryptoAllocationStore.ts').useCryptoAllocationStore;
    const store = fresh();
    const target = { id: 'stock:US:MSTR', symbol: 'MSTR', market: 'US', sector: '加密相关股票' };
    store.getState().setAllocationPlan(.15, { [target.id]: .1 }, [target]);
    store.getState().setBetaMode('custom');
    store.getState().setCustomBeta(1.75);
    store.getState().setCustomBeta(-1);
    assert.throws(() => store.getState().setAllocationPlan(.05, {}, []), /超过 Crypto 总仓位/);
    assert.deepEqual(fresh().getState().limits, [{ ...target, positionLimitShare: .1 }]);
    assert.equal(fresh().getState().targetPortfolioShare, .15);
    assert.equal(fresh().getState().betaMode, 'custom');
    assert.equal(fresh().getState().customBeta, 1.75);
    assert.equal(persisted.has('crypto-dashboard-accumulation-plan'), false);
    store.getState().setAllocationPlan(0, { [target.id]: undefined }, [target]);
    assert.deepEqual(fresh().getState().limits, []);
  } finally {
    global.localStorage = storage;
    global.window = window;
  }
});
