import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTsLoader } from './helpers/loadTs.mjs';
const load = createTsLoader();
const { normalizeCryptoSymbol, knownCryptoSymbol } = load('lib/portfolio/cryptoAssets.ts');
const { aggregateAssetCategories, buildClassificationAssets, DEFAULT_ASSET_CATEGORIES, resolveCryptoSymbol, balanceCategoryKey, defiCategoryKey } = load('lib/portfolio/assetCategories.ts');
const config = () => ({ categories: structuredClone(DEFAULT_ASSET_CATEGORIES), assignments: {}, redirects: {}, defaultCategoryId: 'cash', cryptoSymbols: {}, usStockSymbols: {} });
function withStore(seed, run) {
  const beforeWindow = global.window, beforeStorage = global.localStorage, values = new Map();
  global.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  global.window = { localStorage: global.localStorage };
  if (seed) values.set('crypto-dashboard-asset-categories', JSON.stringify(seed));
  const fresh = () => createTsLoader()('stores/assetCategoryStore.ts').useAssetCategoryStore;
  try { run(fresh(), fresh); } finally { global.window = beforeWindow;global.localStorage = beforeStorage; }
}

test('crypto association normalizes tickers, recognizes native assets and rejects malformed input', () => {
  assert.equal(normalizeCryptoSymbol(' btc '), 'BTC');assert.equal(normalizeCryptoSymbol('1000pepe'), '1000PEPE');
  assert.equal(knownCryptoSymbol('ETH(Arbitrum)'), 'ETH');assert.equal(knownCryptoSymbol('WBTC'), 'WBTC');assert.equal(knownCryptoSymbol('my custom asset'), undefined);
  for (const value of ['', '<script>', 'BTC ETH', 'a'.repeat(31)]) assert.throws(() => normalizeCryptoSymbol(value));
});

test('v3 categories migrate without losing stock links, assignments, renamed categories or preferences', () => withStore({ version: 3, state: { ...config(), categories: DEFAULT_ASSET_CATEGORIES.map(category => category.id === 'crypto' ? { ...category, name: 'Crypto' } : category), assignments: { 'custom:stock': 'us-stocks' }, usStockSymbols: { 'custom:stock': 'NVDA' }, defaultCategoryId: 'stocks' } }, (store, fresh) => {
  const state = store.getState();assert.deepEqual(state.cryptoSymbols, {});assert.equal(state.usStockSymbols['custom:stock'], 'NVDA');assert.equal(state.categories.find(category => category.id === 'crypto').name, 'Crypto');assert.equal(state.defaultCategoryId, 'stocks');
  state.assignCryptoAsset('custom:btc', ' btc ');
  assert.equal(fresh().getState().cryptoSymbols['custom:btc'], 'BTC');assert.equal(fresh().getState().assignments['custom:btc'], 'crypto');
}));

test('associations are optional, isolated by location, inactive in other categories and reset cleanly', () => withStore(null, (store, fresh) => {
  const state = () => store.getState();
  state().assignCryptoAsset('custom:a', 'BTC');state().assignCryptoAsset('custom:b', 'ETH');
  assert.equal(resolveCryptoSymbol(state(), 'custom:a'), 'BTC');assert.equal(resolveCryptoSymbol(state(), 'custom:b'), 'ETH');
  const before = structuredClone(state().cryptoSymbols);assert.throws(() => state().assignCryptoAsset('custom:a', '<script>'));assert.deepEqual(state().cryptoSymbols, before);
  state().assignCategory('custom:a', 'cash');assert.equal(resolveCryptoSymbol(state(), 'custom:a'), undefined);
  state().assignCategory('custom:a', 'crypto');assert.equal(resolveCryptoSymbol(state(), 'custom:a'), 'BTC');
  state().assignCryptoAsset('custom:a');assert.equal(resolveCryptoSymbol(state(), 'custom:a'), undefined);
  state().assignCryptoAsset('custom:a', 'SOL');state().resetAssignment('custom:a');assert.equal(state().cryptoSymbols['custom:a'], undefined);assert.equal(state().assignments['custom:a'], undefined);
  assert.equal(fresh().getState().cryptoSymbols['custom:b'], 'ETH');
}));

test('manual BTC and DeFi associations merge with native BTC once, retaining source values and canonical icon', () => {
  const cfg = config(), wallet = { walletId: 'wallet', walletName: '钱包', totalUsdValue: 400, balances: [{ asset: 'WBTC', amount: 1, usdValue: 100 }], defiPositions: [{ platformId: 'pendle', chainId: '1', network: 'Ethereum', platformName: 'Pendle', totalUsdValue: 300, positions: [] }] };
  const id = defiCategoryKey('wallet', 'pendle', '1');cfg.assignments[id] = 'crypto';cfg.cryptoSymbols[id] = 'BTC';cfg.assignments['custom:cold'] = 'crypto';cfg.cryptoSymbols['custom:cold'] = 'BTC';
  const input = { banks: [], customAssets: [{ id: 'cold', name: '冷钱包', value: 200 }], onchain: [wallet], okx: { balances: [{ asset: 'BTC', amount: 1, usdValue: 500 }], totalUsdValue: 500 } };
  const original = structuredClone(input), assets = buildClassificationAssets(input), buckets = aggregateAssetCategories(assets, cfg);
  const crypto = buckets.find(category => category.id === 'crypto'), btc = crypto.details.find(detail => detail.id === '["crypto","BTC"]');
  assert.equal(btc.value, 1000);assert.equal(crypto.value, 1100);assert.equal(crypto.details.length, 2);assert.deepEqual(btc.icon, { symbol: 'BTC' });
  assert.deepEqual(btc.locations, ['OKX', '链上', '自定义资产']);assert.equal(btc.sources.find(source => source.label === '自定义资产').value, 200);assert.deepEqual(input, original);
});

test('explicit associations override a token/protocol icon, while unassociated contracts and wrapped assets remain distinct', () => {
  const cfg = config(), token = { asset: 'wrapped', amount: 1, usdValue: 100, tokenAddress: '0xAA', chainId: '1', logo: 'protocol.png' };
  const id = balanceCategoryKey({ source: 'onchain', walletId: 'w' }, token);cfg.assignments[id] = 'crypto';cfg.cryptoSymbols[id] = 'eth';
  const rows = buildClassificationAssets({ banks: [], customAssets: [], onchain: [{ walletId: 'w', walletName: '钱包', totalUsdValue: 100, balances: [token] }] });
  const detail = aggregateAssetCategories(rows, cfg).find(category => category.id === 'crypto').details[0];
  assert.equal(detail.assetLabel, 'ETH');assert.equal(detail.displayLabel, 'ETH');assert.deepEqual(detail.icon, { symbol: 'ETH' });assert.equal(detail.value, 100);
  cfg.assignments[id] = 'cash';assert.equal(resolveCryptoSymbol(cfg, id), undefined);
  cfg.cryptoSymbols[id] = '<bad>';cfg.assignments[id] = 'crypto';assert.equal(resolveCryptoSymbol(cfg, id), undefined);
});
