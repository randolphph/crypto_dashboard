import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createTsLoader } from './helpers/loadTs.mjs';

function loadTs(relative, mocks) {
  return createTsLoader(mocks)(relative);
}

function okxClient(tradingDetails, fundingBalances = [], overrides = {}) {
  const requests = [];
  const client = loadTs('lib/exchanges/okx.ts', {
    'server-only': {},
    '@/lib/http/fetch': {
      fetchWithTimeout: async (url, options) => {
        const endpoint = new URL(url).pathname;
        requests.push({ endpoint, options });
        const response = overrides[endpoint] ?? {
          code: '0',
          data: endpoint === '/api/v5/account/balance'
            ? [{ details: tradingDetails }]
            : endpoint === '/api/v5/asset/balances' ? fundingBalances : [],
        };
        if (response instanceof Error) throw response;
        return Response.json(response);
      },
    },
  });
  return { ...client, requests };
}

test('OKX uses currency equity for amount and eqUsd for dollar valuation', async () => {
  const client = okxClient([{ ccy: 'BTC', eq: '0.05', eqUsd: '4250', availBal: '0.01', frozenBal: '0.01' }]);
  assert.deepEqual((await client.fetchOkxBalances('key', 'secret', 'passphrase')).balances, [
    { asset: 'BTC', amount: 0.05, usdValue: 4250 },
  ]);
});

test('positive equity is retained when OKX available or frozen fields are empty', async () => {
  const client = okxClient([{ ccy: 'ETH', eq: '2', eqUsd: '5000', availBal: '', frozenBal: '' }]);
  assert.deepEqual((await client.fetchOkxBalances('key', 'secret', 'passphrase')).balances, [
    { asset: 'ETH', amount: 2, usdValue: 5000 },
  ]);
});

test('funding-only holdings are fetched with the configured credentials', async () => {
  const client = okxClient([], [{ ccy: 'USDT', bal: '1200', availBal: '1000', frozenBal: '200' }]);
  assert.deepEqual((await client.fetchOkxBalances('key', 'secret', 'passphrase')).balances, [
    { asset: 'USDT', amount: 1200, usdValue: 0 },
  ]);
  assert.deepEqual(client.requests.map((request) => request.endpoint).sort(), [
    '/api/v5/account/balance', '/api/v5/asset/balances', '/api/v5/finance/savings/balance',
  ]);
  for (const request of client.requests) {
    assert.equal(request.options.headers['OK-ACCESS-KEY'], 'key');
    assert.equal(request.options.headers['OK-ACCESS-PASSPHRASE'], 'passphrase');
  }
});

test('funding API errors are surfaced rather than reported as zero assets', async () => {
  const client = okxClient([], [], { '/api/v5/asset/balances': { code: '50105', msg: 'Invalid passphrase', data: [] } });
  await assert.rejects(client.fetchOkxBalances('key', 'secret', 'passphrase'), /50105.*Invalid passphrase/);
});

test('USDG funding balances have a dollar price without an external ticker request', async () => {
  const { fetchPrices } = loadTs('lib/prices.ts', {
    'server-only': {},
    '@/lib/http/fetch': { fetchWithTimeout: async () => assert.fail('USDG should use stablecoin pricing') },
  });
  assert.deepEqual(await fetchPrices(['USDG']), { USDG: 1 });
});

test('OKX route prices funding balances and combines currencies before the value filter', async () => {
  const { GET } = loadTs('app/api/exchanges/okx/route.ts', {
    '@/lib/exchanges/okxPrices': { fetchOkxSpotPrices: async () => ({}) },
    '@/lib/exchanges/okx': { fetchOkxBalances: async () => ({ balances: [
      { asset: 'BTC', amount: 0.00005, usdValue: 5 },
      { asset: 'BTC', amount: 0.0001, usdValue: 0 },
      { asset: 'USDT', amount: 1000, usdValue: 0 },
    ], errors: [] }) },
    '@/lib/prices': { fetchPrices: async () => ({ BTC: 100000, USDT: 1 }) },
    '@/lib/http/guards': { enforceRateLimit: async () => null },
  });
  const response = await GET(new Request('http://localhost/api/exchanges/okx', {
    headers: { 'x-okx-api-key': 'key', 'x-okx-api-secret': 'secret', 'x-okx-passphrase': 'passphrase' },
  }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.totalUsdValue, 1015);
  assert.equal(data.balances.length, 2);
  assert.equal(data.balances[0].asset, 'BTC');
  assert.equal(data.balances[0].usdValue, 15);
  assert.equal(data.balances[0].amount, 0.00005 + 0.0001);
  assert.equal(data.dataQuality.complete, true);
});

const savingsPath = '/api/v5/finance/savings/balance';

test('Earn-only holdings use total amt without adding earnings, lent or pending amounts again', async () => {
  const client = okxClient([], [], { [savingsPath]: { code: '0', data: [
    { ccy: 'USDT', amt: '1100.25', earnings: '100.25', loanAmt: '1000', pendingAmt: '100.25' },
    { ccy: 'BTC', amt: '0.01', earnings: '0.001', loanAmt: '0.005', pendingAmt: '0.005' },
    { ccy: 'ETH', amt: '0' },
  ] } });
  const result = await client.fetchOkxBalances('key', 'secret', 'passphrase');
  assert.deepEqual(result, { balances: [
    { asset: 'USDT', amount: 1100.25, usdValue: 0 },
    { asset: 'BTC', amount: 0.01, usdValue: 0 },
  ], errors: [] });
  const { options } = client.requests.find(({ endpoint }) => endpoint === savingsPath);
  const timestamp = options.headers['OK-ACCESS-TIMESTAMP'];
  assert.equal(options.headers['OK-ACCESS-SIGN'], crypto.createHmac('sha256', 'secret')
    .update(timestamp + 'GET' + savingsPath).digest('base64'));
});

test('empty savings is complete; failed or malformed savings preserves other balances with an error', async () => {
  const trading = [{ ccy: 'BTC', eq: '0.1', eqUsd: '10000' }];
  const funding = [{ ccy: 'USDT', bal: '100' }];
  const valid = await okxClient(trading, funding).fetchOkxBalances('key', 'secret', 'passphrase');
  assert.deepEqual(valid.errors, []);
  for (const response of [
    { code: '50120', msg: 'Permission denied', data: [] },
    { code: '50011', msg: 'Rate limit reached', data: [] },
    new Error('Network timeout'),
    { code: '0', data: null },
    { code: '0', data: [{ ccy: 'USDT', amt: 'invalid' }] },
    { code: '0', data: [{ ccy: '', amt: '100' }] },
    { code: '0', data: [{ ccy: 'USDT', amt: '' }] },
  ]) {
    const result = await okxClient(trading, funding, { [savingsPath]: response })
      .fetchOkxBalances('key', 'secret', 'passphrase');
    assert.deepEqual(result.balances, valid.balances);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /赚币/);
  }
});

test('route includes Earn in totals and classification once, sharing prices across account rows', async () => {
  const load = createTsLoader();
  const { buildClassificationAssets, aggregateAssetCategories, DEFAULT_ASSET_CATEGORIES } = load('lib/portfolio/assetCategories.ts');
  const client = okxClient([{ ccy: 'BTC', eq: '0.1', eqUsd: '10000' }], [
    { ccy: 'USDT', bal: '100' }, { ccy: 'BTC', bal: '0.001' },
  ], { [savingsPath]: { code: '0', data: [
    { ccy: 'USDT', amt: '1000' }, { ccy: 'BTC', amt: '0.01' },
  ] } });
  const priceCalls = [];
  const { GET } = loadTs('app/api/exchanges/okx/route.ts', {
    '@/lib/exchanges/okxPrices': { fetchOkxSpotPrices: async () => ({}) },
    '@/lib/exchanges/okx': client,
    '@/lib/prices': { fetchPrices: async (symbols) => { priceCalls.push(symbols); return { USDT: 1, BTC: 100000 }; } },
    '@/lib/http/guards': { enforceRateLimit: async () => null },
  });
  const response = await GET(okxRequest());
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.totalUsdValue, 12200);
  assert.equal(data.balances.length, 2);
  assert.equal(data.balances.find(b => b.asset === 'USDT').amount, 1100);
  assert.equal(data.balances.find(b => b.asset === 'BTC').usdValue, 11100);
  assert.deepEqual(priceCalls, [['USDT', 'BTC']]);
  assert.deepEqual(data.dataQuality, { complete: true, errors: [] });
  const buckets = aggregateAssetCategories(buildClassificationAssets({ okx: data, banks: [], customAssets: [] }), {
    categories: DEFAULT_ASSET_CATEGORIES, assignments: {}, redirects: {}, defaultCategoryId: 'cash',
  });
  assert.equal(buckets.find(b => b.id === 'cash').value, 1100);
  assert.equal(buckets.find(b => b.id === 'crypto').value, 11100);
  assert.equal(buckets.reduce((sum, b) => sum + b.value, 0), 12200);
});

function okxRequest() {
  return new Request('http://localhost/api/exchanges/okx', {
    headers: { 'x-okx-api-key': 'key', 'x-okx-api-secret': 'secret', 'x-okx-passphrase': 'passphrase' },
  });
}

test('OKX values XMU funding and Earn balances with its own XMU-USDT spot ticker', async () => {
  const client = okxClient([
    { ccy: 'XMU', eq: '1', eqUsd: '725' },
  ], [{ ccy: 'XMU', bal: '0.5' }], {
    [savingsPath]: { code: '0', data: [{ ccy: 'XMU', amt: '0.25' }, { ccy: 'UNKNOWN', amt: '1' }] },
  });
  let tickerCalls = 0;
  const { GET } = loadTs('app/api/exchanges/okx/route.ts', {
    'server-only': {},
    '@/lib/exchanges/okx': client,
    '@/lib/prices': { fetchPrices: async () => ({ XMU: 0 }) },
    '@/lib/http/guards': { enforceRateLimit: async () => null },
    '@/lib/http/fetch': { fetchWithTimeout: async (url, options) => {
      tickerCalls++;
      assert.equal(url, 'https://www.okx.com/api/v5/market/tickers?instType=SPOT');
      assert.equal(options.headers, undefined);
      return Response.json({ code: '0', data: [
        { instId: 'XMU-USDT', last: '720' },
        { instId: 'MU-USDT', last: '760' },
        { instId: 'UNKNOWN-USDT-SWAP', last: '100' },
        { instId: 'UNKNOWN-USDT', last: '0' },
      ] });
    } },
  });
  const response = await GET(okxRequest());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.balances.find(b => b.asset === 'XMU'), { asset: 'XMU', amount: 1.75, usdValue: 1265 });
  assert.deepEqual(data.dataQuality.errors, ['Price unavailable: UNKNOWN']);
  assert.equal(data.totalUsdValue, 1265);
  assert.equal(tickerCalls, 1);
  await GET(okxRequest());
  assert.equal(tickerCalls, 1, 'reuse the public market snapshot across refreshes');
});

test('route exposes savings failure and missing prices as incomplete without dropping known balances', async () => {
  const { GET } = loadTs('app/api/exchanges/okx/route.ts', {
    '@/lib/exchanges/okxPrices': { fetchOkxSpotPrices: async () => ({}) },
    '@/lib/exchanges/okx': { fetchOkxBalances: async () => ({ balances: [
      { asset: 'USDT', amount: 100, usdValue: 100 },
      { asset: 'UNKNOWN', amount: 10, usdValue: 0 },
    ], errors: ['OKX 简单赚币活期：Permission denied'] }) },
    '@/lib/prices': { fetchPrices: async () => ({}) },
    '@/lib/http/guards': { enforceRateLimit: async () => null },
  });
  const response = await GET(okxRequest());
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.totalUsdValue, 100);
  assert.deepEqual(data.balances.find(b => b.asset === 'UNKNOWN'), {
    asset: 'UNKNOWN', amount: 10, usdValue: 0, valuationIncomplete: true,
  });
  assert.deepEqual(data.dataQuality, { complete: false, errors: [
    'OKX 简单赚币活期：Permission denied', 'Price unavailable: UNKNOWN',
  ] });
});

test('OKX merged holdings retain incomplete valuation when only one account part has a quote', async () => {
  const { GET } = loadTs('app/api/exchanges/okx/route.ts', {
    '@/lib/exchanges/okxPrices': { fetchOkxSpotPrices: async () => ({}) },
    '@/lib/exchanges/okx': { fetchOkxBalances: async () => ({ balances: [
      { asset: 'BTC', amount: .000005, usdValue: .5 },
      { asset: 'BTC', amount: .1, usdValue: 0 },
    ], errors: [] }) },
    '@/lib/prices': { fetchPrices: async () => ({}) },
    '@/lib/http/guards': { enforceRateLimit: async () => null },
  });
  const data = await (await GET(okxRequest())).json();
  assert.equal(data.balances.length, 1, 'unknown value cannot be filtered as sub-$1 dust');
  assert.equal(data.balances[0].amount, .000005 + .1);
  assert.equal(data.balances[0].usdValue, .5);
  assert.equal(data.balances[0].valuationIncomplete, true);
  assert.equal(data.totalUsdValue, .5, 'only the known part contributes to totals');
  assert.equal(data.dataQuality.complete, false);
});

test('OKX reads the official average spot cost without confusing it with cumulative cost or Earn balances', async () => {
  const client = okxClient([{ ccy: 'BTC', eq: '1', eqUsd: '90000', spotBal: '1', openAvgPx: '60000', accAvgPx: '40000' }], [{ ccy: 'BTC', bal: '1' }], { '/api/v5/finance/savings/balance': { code: '0', data: [{ ccy: 'BTC', amt: '1' }] } });
  const result = await client.fetchOkxBalances('key', 'secret', 'passphrase');
  assert.equal(result.balances[0].acquisitionCost.costUsd, 60000);
  assert.equal(result.balances[0].acquisitionCost.quantity, 1);
  assert.equal(result.balances[1].acquisitionCost, undefined);assert.equal(result.balances[2].acquisitionCost, undefined);
  assert.equal(client.requests.length, 3, 'no extra upstream request for official costs');
});

test('OKX route retains partial cost coverage when merging spot, funding and savings quantities', async () => {
  const { GET } = loadTs('app/api/exchanges/okx/route.ts', {
    '@/lib/exchanges/okxPrices': { fetchOkxSpotPrices: async () => ({}) },
    '@/lib/exchanges/okx': { fetchOkxBalances: async () => ({ balances: [
      { asset: 'BTC', amount: 1, usdValue: 90000, acquisitionCost: { source: 'okx', quantity: 1, costUsd: 60000, updatedAt: 1 } },
      { asset: 'BTC', amount: 1, usdValue: 0 },
    ], errors: [] }) },
    '@/lib/prices': { fetchPrices: async () => ({ BTC: 90000 }) },
    '@/lib/http/guards': { enforceRateLimit: async () => null },
  });
  const data = await (await GET(new Request('http://localhost/api/exchanges/okx', { headers: { 'x-okx-api-key': 'k', 'x-okx-api-secret': 's', 'x-okx-passphrase': 'p' } }))).json();
  assert.equal(data.balances[0].amount, 2);assert.equal(data.balances[0].usdValue, 180000);
  assert.equal(data.balances[0].acquisitionCost.quantity, 1);assert.equal(data.balances[0].acquisitionCost.costUsd, 60000);
  assert.equal(data.dataQuality.complete, true);
});
