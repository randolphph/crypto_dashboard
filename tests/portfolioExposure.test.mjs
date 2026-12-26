import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTsLoader } from './helpers/loadTs.mjs';

const load = createTsLoader();
const { calculatePortfolioExposure, estimateEquityOptionDelta } = load('lib/accumulation/calculatePortfolioExposure.ts');
const { buildPortfolioExposureInput } = load('lib/accumulation/portfolioExposureInput.ts');
const { selectCryptoCategoryAssets } = load('lib/accumulation/cryptoHoldings.ts');
const { DEFAULT_ASSET_CATEGORIES, balanceCategoryKey, stockCategoryKey } = load('lib/portfolio/assetCategories.ts');

const asOf = Date.UTC(2026, 11, 8);
const expiry = asOf + 365 * 864e5;
const longPut = { id: 'btc-put', account: 'Deribit', symbol: 'BTC-25DEC26-60000-P', kind: 'btc-option',
  sizeBtc: 1.4, unitDelta: -.95, markPrice: .1, markCurrency: 'BTC' };
const shortPut = { id: 'mstr-put', account: 'IBKR', symbol: 'MSTR 20270617 110P', kind: 'mstr-option',
  contracts: -1, optionType: 'put', unitDelta: -.8, bookValueUsd: -1400, strikeUsd: 110, expirationAt: expiry };
const mock = {
  asOf, btcPriceUsd: 100000, mstrPriceUsd: 200, totalAssetsUsd: 200000,
  positions: [
    { id: 'okx', account: 'OKX', symbol: 'BTC', kind: 'btc-spot', quantityBtc: .6 },
    { id: 'wallet', account: '钱包', symbol: 'BTC', kind: 'btc-spot', quantityBtc: .4 },
    { id: 'ibkr', account: 'IBKR', symbol: 'MSTR', kind: 'mstr-stock', shares: 230 },
    shortPut,
  ],
  deribitAccounts: [{ id: 'deribit', account: 'Deribit', symbol: 'BTC 现金', equityBtc: .64, optionsComplete: true, options: [longPut] }],
};

test('four asset classes net in BTC and USD with the Deribit marks backed out of equity', () => {
  const result = calculatePortfolioExposure(mock);
  const byId = Object.fromEntries(result.rows.map(row => [row.id, row]));
  assert.equal(byId.okx.bookValueUsd, 60000);
  assert.equal(byId.wallet.marketEquivalent.btc, .4);
  assert.equal(byId.deribit.quantity, .5);
  assert.equal(byId.deribit.bookValueUsd, 50000);
  assert.equal(byId['btc-put'].bookValueUsd, 14000);
  assert.equal(byId['btc-put'].marketEquivalent.btc, -1.33);
  assert.equal(byId.ibkr.bookValueUsd, 46000);
  assert.equal(byId.ibkr.marketEquivalent.btc, .46);
  assert.equal(byId.ibkr.betaAdjusted.btc, .69);
  assert.equal(byId['mstr-put'].equivalentShares, 80);
  assert.equal(byId['mstr-put'].bookValueUsd, -1400);
  assert.equal(byId['mstr-put'].marketEquivalent.btc, .16);
  assert.equal(byId['mstr-put'].betaAdjusted.btc, .24);
  assert.equal(byId['mstr-put'].deltaSource, 'api');
  assert.deepEqual(result.marketEquivalent, { btc: .79, usd: 79000, portfolioShare: .395 });
  assert.deepEqual(result.betaAdjusted, { btc: 1.1, usd: 110000, portfolioShare: .55 });
});

test('custom Beta, zero Beta and Beta off affect only MSTR exposure', () => {
  assert.equal(calculatePortfolioExposure({ ...mock, mstrBeta: 2 }).betaAdjusted.btc, 1.41);
  assert.equal(calculatePortfolioExposure({ ...mock, mstrBeta: 0 }).betaAdjusted.btc, .17);
  const off = calculatePortfolioExposure({ ...mock, mstrBeta: 2, betaEnabled: false });
  assert.equal(off.effectiveBeta, 1);
  assert.deepEqual(off.betaAdjusted, off.marketEquivalent);
});

test('Deribit short marks enlarge cash, while stablecoin-settled marks do not change BTC equity', () => {
  const short = { ...longPut, sizeBtc: -1.4 };
  const linear = { ...longPut, id: 'linear', markCurrency: 'USD', markPrice: 6000, sizeBtc: .2, unitDelta: .2 };
  const [cash, inverse, stable] = calculatePortfolioExposure({ ...mock, positions: [], deribitAccounts: [
    { ...mock.deribitAccounts[0], equityBtc: .36, options: [short, linear] },
  ] }).rows;
  assert.equal(cash.quantity, .5);
  assert.equal(inverse.bookValueUsd, -14000);
  assert.equal(inverse.marketEquivalent.btc, 1.33);
  assert.equal(stable.bookValueUsd, 1200);
  assert.equal(stable.marketEquivalent.btc, .04);
  const result = calculatePortfolioExposure({ ...mock, positions: [], deribitAccounts: [
    { ...mock.deribitAccounts[0], optionsValueBtc: .13 },
  ] });
  assert.equal(result.rows[0].quantity, .51);
});

test('Black–Scholes uses the given time and default 85% IV with valid live zero taking precedence', () => {
  const call = estimateEquityOptionDelta({ optionType: 'call', spotUsd: 200, strikeUsd: 200, expirationAt: expiry, asOf });
  assert.ok(Math.abs(call - .6645817) < 1e-6);
  const option = { ...shortPut, unitDelta: null, strikeUsd: 200 };
  const fallback = calculatePortfolioExposure({ ...mock, deribitAccounts: [], positions: [option] });
  const [row] = fallback.rows;
  assert.equal(row.deltaSource, 'estimate');
  assert.ok(Math.abs(row.delta - (call - 1)) < 1e-12);
  assert.ok(row.equivalentShares > 0);
  assert.equal(fallback.estimatedPositions, 1);
  const liveZero = calculatePortfolioExposure({ ...mock, positions: [{ ...option, unitDelta: 0 }] }).rows[0];
  assert.equal(liveZero.delta, 0);
  assert.equal(liveZero.deltaSource, 'api');
  assert.equal(estimateEquityOptionDelta({ optionType: 'put', spotUsd: 200, strikeUsd: 200, expirationAt: asOf, asOf }), null);
});

test('available positions are summed when a holding or account is unavailable', () => {
  const incomplete = calculatePortfolioExposure({ ...mock, deribitAccounts: [], positions: [mock.positions[0], { ...shortPut, unitDelta: null, strikeUsd: undefined }] });
  assert.equal(incomplete.rows[0].marketEquivalent.btc, .6);
  assert.equal(incomplete.rows[1].marketEquivalent.btc, null);
  assert.deepEqual(incomplete.marketEquivalent, { btc: .6, usd: 60000, portfolioShare: .3 });
  assert.equal(incomplete.unavailablePositions, 1);
  const interrupted = calculatePortfolioExposure({ ...mock, unavailableAccounts: ['OKX', '链上钱包', '长桥'],
    deribitAccounts: [{ ...mock.deribitAccounts[0], optionsComplete: false, optionsValueBtc: .14 }] });
  assert.equal(interrupted.rows.find(row => row.id === 'deribit').quantity, .5);
  assert.equal(interrupted.marketEquivalent.btc, .79);
  assert.equal(interrupted.betaAdjusted.btc, 1.1);
  assert.deepEqual(interrupted.unavailableAccounts, ['OKX', '链上钱包', '长桥', 'Deribit']);
  const invalidDenominator = calculatePortfolioExposure({ ...mock, totalAssetsUsd: 0 });
  assert.equal(invalidDenominator.marketEquivalent.usd, 79000);
  assert.equal(invalidDenominator.marketEquivalent.portfolioShare, null);
});

test('an unavailable portfolio differs from an empty portfolio, and equivalent USD follows the included BTC rows', () => {
  const noPositions = { ...mock, positions: [], deribitAccounts: [] };
  assert.equal(calculatePortfolioExposure(noPositions).marketEquivalent.btc, 0);
  assert.equal(calculatePortfolioExposure({ ...noPositions, unavailableAccounts: ['OKX'] }).marketEquivalent.btc, null);
  const noBtcPrice = calculatePortfolioExposure({ ...mock, btcPriceUsd: null, deribitAccounts: [] });
  assert.deepEqual(noBtcPrice.marketEquivalent, { btc: 1, usd: null, portfolioShare: null });
});

test('shared dashboard data retains distinct account rows and normalizes Deribit position Delta once', () => {
  const stock = { id: 'stock', symbol: 'MSTR.OQ', market: 'US', broker: 'ibkr', shares: 230, price: 199, marketValueUsd: 45770 };
  const option = { ...stock, id: 'option', symbol: 'MSTR 17JUN27 110 P', kind: 'option', shares: -1, price: 14, marketValueUsd: -1400, delta: -.8 };
  const input = {
    okx: { balances: [{ asset: 'BTC', amount: .6, usdValue: 54000 }] },
    onchain: [{ walletId: 'w', walletName: '钱包', balances: [
      { asset: 'BTC(Bitcoin)', amount: .4, usdValue: 36000 },
      { asset: 'WBTC', amount: .1, usdValue: 9000, dedupedToDefi: true },
    ], defiPositions: [] }],
    deribit: { prices: { BTC: 98000 }, totalUsdValue: 65000, accountSummaries: [{ currency: 'BTC', equity: .64, balance: .49, options_value: .14 }],
      positions: [{ kind: 'option', instrument_name: longPut.symbol, direction: 'buy', size: 1.4, mark_price: .1, delta: -1.33 }] },
    stocks: { underlyingQuotes: [{ market: 'US', symbol: 'MSTR', price: 200 }],
      brokers: [{ broker: 'ibkr', positions: [stock, option], cash: [], totalUsdValue: 44370 }] },
    banks: [], customAssets: [],
  };
  const config = { categories: DEFAULT_ASSET_CATEGORIES, assignments: {
    [stockCategoryKey('ibkr', stock.id)]: 'crypto', [stockCategoryKey('ibkr', option.id)]: 'crypto',
  }, redirects: {}, defaultCategoryId: 'cash' };
  const data = buildPortfolioExposureInput({
    assets: selectCryptoCategoryAssets(input, config), stocks: input.stocks, deribit: input.deribit,
    asOf, totalAssetsUsd: 200000, btcQuote: 100000, unavailableAccounts: [],
  });
  assert.equal(data.btcPriceUsd, 100000);
  assert.equal(data.mstrPriceUsd, 200);
  assert.deepEqual(data.positions.map(position => position.account), ['OKX', '钱包', 'IBKR', 'IBKR']);
  assert.equal(data.positions.at(-1).expirationAt, Date.parse('2027-06-17T20:00:00Z'));
  const result = calculatePortfolioExposure(data);
  assert.deepEqual(result.rows.slice(-2).map(row => [row.delta, row.marketEquivalent.btc]), [[1, .5], [-.95, -1.33]]);
  assert.equal(result.marketEquivalent.btc, .79);
  assert.equal(result.betaAdjusted.btc, 1.1);
});

test('BTC exposure follows dashboard category changes for BTC, XMSTR and Deribit', () => {
  const btc = { asset: 'BTC', amount: 1, usdValue: 100000 };
  const stockToken = { asset: 'XMSTR', amount: 5, usdValue: 1000 };
  const input = {
    okx: { balances: [btc, stockToken] },
    deribit: { totalUsdValue: 50000, accountSummaries: [{ currency: 'BTC', equity: .5, options_value: 0 }], positions: [] },
    banks: [], customAssets: [],
  };
  const config = { categories: DEFAULT_ASSET_CATEGORIES, assignments: {
    [balanceCategoryKey({ source: 'okx' }, btc)]: 'cash', 'deribit:equity': 'cash',
  }, redirects: {}, defaultCategoryId: 'cash', cryptoSymbols: {} };
  const calculate = () => calculatePortfolioExposure(buildPortfolioExposureInput({
    assets: selectCryptoCategoryAssets(input, config), deribit: input.deribit,
    btcQuote: 100000, totalAssetsUsd: 151000, asOf, unavailableAccounts: [],
  }));
  assert.equal(calculate().rows.length, 0);
  const xmstrId = balanceCategoryKey({ source: 'okx' }, stockToken);
  config.cryptoSymbols[xmstrId] = 'MSTR';
  const exposure = calculate();
  assert.deepEqual(exposure.rows.map(row => row.symbol), ['XMSTR']);
  assert.equal(exposure.marketEquivalent.usd, 1000);
  assert.equal(exposure.betaAdjusted.usd, 1500);
  config.assignments[xmstrId] = 'us-stocks';
  assert.equal(calculate().rows.length, 0);
});

test('optional OPRA lookup batches only MSTR contracts and omits stale or unavailable greeks', async () => {
  const env = { APCA_API_KEY_ID: process.env.APCA_API_KEY_ID, APCA_API_SECRET_KEY: process.env.APCA_API_SECRET_KEY };
  process.env.APCA_API_KEY_ID = 'test-key';
  process.env.APCA_API_SECRET_KEY = 'test-secret';
  const queries = [];
  const { fetchMstrOptionDeltas } = createTsLoader({
    'server-only': {},
    '@/lib/http/fetch': { fetchWithTimeout: async url => {
      queries.push(new URL(url).searchParams);
      return Response.json({ snapshots: {
        MSTR270617P00110000: { greeks: { delta: -.8 }, latestQuote: { t: new Date(asOf - 40_000).toISOString() } },
        MSTR270617P00210000: { greeks: { delta: -.9 }, latestQuote: { t: new Date(asOf - 3600_000).toISOString() } },
      } });
    } },
  })('lib/stocks/mstrOptionDeltas.ts');
  const position = { market: 'US', kind: 'option', symbol: 'MSTR', optionType: 'put', id: 'p', strike: 110, expiry: '20270617' };
  try {
    const deltas = await fetchMstrOptionDeltas([position, position, { ...position, strike: 210 },
      { ...position, strike: 200, delta: 0 }, { ...position, symbol: 'NVDA' }], asOf);
    assert.deepEqual([...deltas], [['MSTR270617P00110000', -.8]]);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].get('symbols'), 'MSTR270617P00110000,MSTR270617P00210000');
    assert.equal(queries[0].get('feed'), 'opra');
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
