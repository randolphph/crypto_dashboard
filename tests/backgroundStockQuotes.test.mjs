import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTsLoader } from './helpers/loadTs.mjs';

const clock = '2026-10-16T02:00:00.000Z';
const clientId = '11111111-1111-4111-8111-111111111111';
function stockRoute({ brokerFails = false, empty = false, onlyOptions = false } = {}) {
  const subscriptions = [];
  const position = { id: 'ib-stock', broker: 'ibkr', market: 'US', symbol: 'NVDA', shares: 10, costBasis: 80, apiPnl: 200, kind: 'stock' };
  const options = [1, 2].map(index => ({ ...position, id: `ib-option-${index}`, shares: index, multiplier: 100, kind: 'option', apiPnl: 10 }));
  const queried = [];
  const { POST } = createTsLoader({
    'server-only': {},
    '@/lib/stocks/backgroundQuotes': {
      syncStockSubscriptions: async (...args) => { subscriptions.push(args); return true; },
      stockSymbols: rows => rows.filter(row => row.kind !== 'option' && row.shares !== 0).map(({ market, symbol }) => ({ market, symbol })),
      fetchAShareQuotes: async symbols => { queried.push(['A', symbols]); return symbols.map(symbol => ({ symbol, market: 'A', currency: 'CNY', price: 100, priceSource: 'tencent', priceStatus: 'ok', priceUpdatedAt: clock })); },
      fetchUsQuotes: async symbols => { queried.push(['US', symbols]); return symbols.map(symbol => ({ symbol, market: 'US', currency: 'USD', price: 150, priceSource: 'yahoo', priceStatus: 'ok', priceUpdatedAt: clock })); },
      fetchHkQuotes: async () => [], fetchKrQuotes: async () => [],
    },
    '@/lib/longport/positions': { fetchLongportPositions: async () => [], fetchLongportCash: async () => [] },
    '@/lib/ibkr/flex': { fetchIbkrSnapshot: async () => {
      if (brokerFails) throw new Error('broker unavailable');
      return empty ? { positions: [], cash: [], quotes: [] } : {
        positions: onlyOptions ? options : [position, ...options], cash: [], quotes: [
          ...(onlyOptions ? [] : [{ positionId: position.id, market: 'US', symbol: 'NVDA', price: 100, currency: 'USD' }]),
          ...options.map((option, index) => ({ positionId: option.id, market: 'US', symbol: 'NVDA', price: 5 + index, currency: 'USD' })),
        ],
      };
    } },
    '@/lib/stocks/fx': { fetchFx: async () => ({ cnyUsd: 0.14, hkdUsd: 0.128, krwUsd: 0.0007 }) },
    '@/lib/http/guards': { enforceRateLimit: async () => null, readJsonBody: request => request.json(), inputErrorResponse: error => Response.json({ error: error.message }, { status: 400 }) },
    '@/lib/http/validation': { parseStocksBody: value => value },
  })('app/api/stocks/route.ts');
  const run = positions => POST(new Request('http://localhost/api/stocks', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stock-client-id': clientId, 'x-ibkr-flex-token': 'dummy-flex', 'x-ibkr-flex-query-id': 'dummy-query' }, body: JSON.stringify({ positions, cash: [] }) }));
  return { run, subscriptions, queried };
}

test('holding quotes retain the real market clock and revalue stocks without assigning underlying prices to option contracts', async () => {
  const { run, subscriptions, queried } = stockRoute();
  const response = await run([{ id: 'a', broker: 'ths', market: 'A', symbol: '600519', shares: 10, costBasis: 90 }]);
  assert.equal(response.status, 200);
  const data = await response.json();
  const positions = data.brokers.find(broker => broker.broker === 'ibkr').positions;
  assert.equal(positions[0].price, 150);
  assert.equal(positions[0].marketValue, 1500);
  assert.equal(positions[0].pnl, 700);
  assert.equal(positions[0].priceUpdatedAt, clock);
  assert.equal(positions[0].priceSource, 'yahoo');
  assert.deepEqual(positions.slice(1).map(position => [position.price, position.marketValue]), [[5, 500], [6, 1200]]);
  assert.ok(positions.slice(1).every(position => position.priceSource === 'ibkr-flex' && !position.priceUpdatedAt));
  assert.deepEqual(queried.find(([market]) => market === 'US')[1], ['NVDA']);
  assert.deepEqual(subscriptions.find(([, source]) => source === 'ibkr')[2], [{ market: 'US', symbol: 'NVDA' }]);
  assert.deepEqual(subscriptions.find(([, source]) => source === 'manual')[2], [{ market: 'A', symbol: '600519' }]);
});

test('shared portfolio quotes include an option underlying without changing contract marks', async () => {
  const { run, queried } = stockRoute({ onlyOptions: true });
  const response = await run([]);
  const data = await response.json();
  assert.deepEqual(queried.find(([market]) => market === 'US')[1], ['NVDA']);
  assert.deepEqual(data.underlyingQuotes.map(q => [q.symbol, q.price]), [['NVDA', 150]]);
  const positions = data.brokers.find(broker => broker.broker === 'ibkr').positions;
  assert.deepEqual(positions.map(p => [p.kind, p.price]), [['option', 5], ['option', 6]]);
});

test('a failed broker fetch preserves its registered symbols while a genuine empty account removes them', async () => {
  const failed = stockRoute({ brokerFails: true });
  await failed.run([]);
  assert.equal(failed.subscriptions.some(([, source]) => source === 'ibkr'), false);
  const empty = stockRoute({ empty: true });
  await empty.run([]);
  assert.deepEqual(empty.subscriptions.find(([, source]) => source === 'ibkr')[2], []);
  assert.deepEqual(empty.subscriptions.find(([, source]) => source === 'manual')[2], []);
});

test('backend responses are mapped by market identity, preserve timestamps, and reject perpetual prices for equity valuation', async () => {
  const env = { CRYPTOSENTRY_API_URL: process.env.CRYPTOSENTRY_API_URL, CRYPTOSENTRY_API_TOKEN: process.env.CRYPTOSENTRY_API_TOKEN };
  process.env.CRYPTOSENTRY_API_URL = 'http://mock-backend'; process.env.CRYPTOSENTRY_API_TOKEN = 'dummy-test-token';
  let perpetual = false; const requests = [];
  try {
    const api = createTsLoader({
      'server-only': {},
      '@/lib/http/fetch': { fetchWithTimeout: async (url, init) => {
        requests.push({ url, body: JSON.parse(init.body) });
        if (url.endsWith('subscriptions')) return Response.json({ ok: true });
        return Response.json({ quotes: [{ market: 'US', symbol: 'NVDA', price: '150', priceBasis: perpetual ? 'perpetual_mark' : 'stock', currency: perpetual ? 'USDT' : 'USD', observedAt: clock, receivedAt: '2026-10-16T03:00:00.000Z', provider: 'yahoo', status: 'closed' }] });
      } },
      '@/lib/stocks/quotes': { fetchUsRecoveryQuotes: async () => [] },
    })('lib/stocks/backgroundQuotes.ts');
    const quote = (await api.fetchUsQuotes(['NVDA']))[0];
    assert.equal(api.stockQuoteKey({ market: 'A', symbol: '600519' }), api.stockQuoteKey({ market: 'A', symbol: 'sh600519' }));
    assert.notEqual(api.stockQuoteKey({ market: 'A', symbol: 'sh000001' }), api.stockQuoteKey({ market: 'A', symbol: 'sz000001' }));
    assert.equal(quote.priceUpdatedAt, clock);
    assert.equal(quote.priceStatus, 'closed');
    perpetual = true;
    assert.equal((await api.fetchUsQuotes(['NVDA']))[0].price, 0);
    await api.syncStockSubscriptions(clientId, 'manual', [{ market: 'US', symbol: 'NVDA' }, { market: 'US', symbol: 'nvda' }]);
    const owner = requests.at(-1).body.owner;
    assert.match(owner, /^[a-f0-9]{64}$/);
    assert.equal(requests.at(-1).body.symbols.length, 1);
    await api.syncStockSubscriptions('22222222-2222-4222-8222-222222222222', 'manual', []);
    assert.notEqual(requests.at(-1).body.owner, owner);
  } finally {
    for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test('US quote recovery replaces only failed or stale rows with a newer verified stock price', async () => {
  const env = { CRYPTOSENTRY_API_URL: process.env.CRYPTOSENTRY_API_URL, CRYPTOSENTRY_API_TOKEN: process.env.CRYPTOSENTRY_API_TOKEN };
  process.env.CRYPTOSENTRY_API_URL = 'http://mock-backend';
  process.env.CRYPTOSENTRY_API_TOKEN = 'dummy-test-token';
  const now = new Date();
  const newer = new Date(now - 3600_000).toISOString();
  const older = new Date(now - 4 * 86400_000).toISOString();
  const background = (symbol, status, observedAt = clock) => ({
    symbol, status, observedAt, market: 'US', currency: 'USD', priceBasis: 'stock', price: '131.41', provider: 'yahoo',
    ...(status === 'error' ? { error: 'stock feed offline' } : {}),
  });
  const fallback = (symbol, priceUpdatedAt, currency = 'USD') => ({
    symbol, priceUpdatedAt, currency, market: 'US', price: 140.54, priceSource: 'yahoo',
  });
  const requested = [];
  try {
    const { fetchUsQuotes } = createTsLoader({
      'server-only': {},
      '@/lib/http/fetch': { fetchWithTimeout: async () => Response.json({
        quotes: [background('MRVL', 'error'), background('GOOGL', 'stale', now.toISOString()), background('AAPL', 'ok'), background('SPY', 'closed'), background('AMZN', 'error')],
      }) },
      '@/lib/stocks/quotes': { fetchUsRecoveryQuotes: async symbols => {
        requested.push(...symbols);
        return [fallback('MRVL', newer), fallback('GOOGL', older), fallback('MSFT', newer), fallback('AMZN', newer, 'USDT')];
      } },
    })('lib/stocks/backgroundQuotes.ts');
    const quotes = await fetchUsQuotes(['MRVL', 'GOOGL', 'AAPL', 'SPY', 'MSFT', 'AMZN']);
    assert.deepEqual(requested, ['MRVL', 'GOOGL', 'MSFT', 'AMZN']);
    assert.deepEqual(quotes.map(q => [q.symbol, q.price, q.priceStatus]), [
      ['MRVL', 140.54, 'fallback'], ['GOOGL', 131.41, 'stale'], ['AAPL', 131.41, 'ok'],
      ['SPY', 131.41, 'closed'], ['MSFT', 140.54, 'fallback'], ['AMZN', 131.41, 'error'],
    ]);
    assert.equal(quotes[0].priceUpdatedAt, newer);
    assert.equal(quotes[0].error, undefined);
    assert.equal(quotes[5].error, 'stock feed offline');
  } finally {
    for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test('US recovery caches the Yahoo trade timestamp separately from the fetch time', async () => {
  const cached = new Map();
  const redis = {
    mget: async (...keys) => keys.map(key => cached.get(key) ?? null),
    set: async (key, quote) => { cached.set(key, quote); },
  };
  const marketTime = Math.floor(Date.now() / 1000) - 25_000;
  const api = createTsLoader({
    'server-only': {},
    '@/lib/cache/upstash': { redis },
    '@/lib/http/fetch': { fetchWithTimeout: async url => {
      if (url.includes('gtimg.cn')) return new Response('', { status: 503 });
      const ticker = /\/chart\/([A-Z]+)/.exec(url)?.[1];
      if (cached.size && ticker === 'MRVL') assert.fail('cached Yahoo quote should be reused');
      return Response.json({ chart: { result: [{ meta: {
        symbol: ticker === 'SPY' ? 'AAPL' : ticker,
        currency: 'USD', regularMarketTime: marketTime, regularMarketPrice: 140.54,
      } }] } });
    } },
  })('lib/stocks/quotes.ts');
  const [first, unmatched] = await api.fetchUsRecoveryQuotes(['MRVL', 'SPY']);
  const [second] = await api.fetchUsRecoveryQuotes(['MRVL']);
  assert.equal(first.priceUpdatedAt, new Date(marketTime * 1000).toISOString());
  assert.ok(Date.parse(first.priceReceivedAt) > Date.parse(first.priceUpdatedAt));
  assert.equal(first.priceSource, 'yahoo');
  assert.deepEqual(second, first);
  assert.equal(unmatched.price, 0);
  assert.equal(cached.size, 1);
});

test('Tencent recovers verified US equity quotes when Yahoo is rate limited', async () => {
  const tencentRequests = [];
  const tencentRow = (key, ticker, tradeTime) => {
    const fields = Array(33).fill('');
    fields[2] = ticker;
    fields[3] = '140.54';
    fields[30] = tradeTime;
    fields[32] = '7.34';
    return `v_us${key}="${fields.join('~')}";\n`;
  };
  const { fetchUsRecoveryQuotes } = createTsLoader({
    'server-only': {},
    '@/lib/cache/upstash': { redis: null },
    '@/lib/http/fetch': { fetchWithTimeout: async url => {
      if (url.includes('finance.yahoo.com')) return new Response('', { status: 429 });
      tencentRequests.push(url);
      return new Response(
        tencentRow('MRVL', 'MRVL.OQ', '2025-11-28 13:00:01') +
        tencentRow('BRK.B', 'BRK.B.N', '2025-07-17 16:00:00') +
        tencentRow('SPY', 'QQQ.OQ', '2025-11-28 13:00:01') +
        tencentRow('AAPL', 'AAPL.OQ', '2025-02-30 16:00:00')
      );
    } },
  })('lib/stocks/quotes.ts');
  const [mrvl, berkshire, mismatched, invalidDate] = await fetchUsRecoveryQuotes(['MRVL', 'BRK-B', 'SPY', 'AAPL']);
  assert.equal(mrvl.price, 140.54);
  assert.equal(mrvl.priceUpdatedAt, '2025-11-28T18:00:01.000Z');
  assert.equal(mrvl.priceSource, 'tencent');
  assert.equal(berkshire.symbol, 'BRK-B');
  assert.equal(berkshire.priceUpdatedAt, '2025-07-17T20:00:00.000Z');
  assert.equal(mismatched.price, 0);
  assert.equal(invalidDate.price, 0);
  assert.deepEqual(tencentRequests, ['https://qt.gtimg.cn/q=usMRVL,usBRK.B,usSPY,usAAPL']);
});

test('legacy cached IBKR reports recover position-specific quote IDs without fetching or mixing option marks', async () => {
  const positions = [{ id: 'nvda-stock' }, { id: 'nvda-call-1' }, { id: 'nvda-call-2' }];
  const cached = { ts: Date.now(), data: { positions, cash: [], trades: [], quotes: [{ symbol: 'NVDA', price: 100 }, { symbol: 'NVDA', price: 5 }, { symbol: 'NVDA', price: 6 }] } };
  const api = createTsLoader({
    'server-only': {},
    '@/lib/cache/upstash': { redis: { get: async () => cached } },
    '@/lib/http/fetch': { fetchWithTimeout: async () => assert.fail('fresh reports must not be fetched again') },
  })('lib/ibkr/flex.ts');
  const result = await api.fetchIbkrSnapshot({ flexToken: 'dummy', flexQueryId: 'dummy' });
  assert.deepEqual(result.quotes.map(quote => [quote.positionId, quote.price]), [['nvda-stock', 100], ['nvda-call-1', 5], ['nvda-call-2', 6]]);
});
