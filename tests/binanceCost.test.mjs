import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTsLoader } from './helpers/loadTs.mjs';
const pair = { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT' };
const fill = (id, qty = 1, gross = 100) => ({ id, time: id + 1, qty: String(qty), quoteQty: String(gross), price: String(gross / qty), commission: '0', commissionAsset: 'USDT', isBuyer: true });
function client(read, pairs = [pair]) {
  const requests = [], publicRequests = [];
  const load = createTsLoader({
    'server-only': {},
    './binance': { binanceRequest: async (base, path, key, secret, params) => { requests.push({ base, path, key, secret, params });return read(params, key); } },
    '@/lib/http/fetch': { fetchWithTimeout: async url => { publicRequests.push(url);return Response.json({ symbols: pairs }); } },
  });
  return { ...load('lib/exchanges/binanceCost.ts'), requests, publicRequests };
}

test('Binance automatic costs scan from the first fill, cache per credential/quantity, then read only the incremental tail', async () => {
  const c = client(params => params.fromId === '0' ? [fill(10)] : [fill(11, 1, 200)]);
  const first = await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret');assert.equal(first.cost.costUsd, 100);
  assert.equal(c.requests[0].params.fromId, '0');
  const same = await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret');assert.deepEqual(same, first);assert.equal(c.requests.length, 1);
  const added = await c.fetchBinanceSpotCost('BTC', 2, 'key', 'secret');assert.equal(added.cost.costUsd, 300);assert.equal(c.requests[1].params.fromId, '11');
  await c.fetchBinanceSpotCost('BTC', 1, 'another-key', 'another-secret');assert.equal(c.requests[2].params.fromId, '0');
  assert.equal(c.publicRequests.length, 1);
});

test('Binance combines stablecoin pairs by time, never averages all lifetime buys after sells', async () => {
  const usdc = { ...pair, symbol: 'BTCUSDC', quoteAsset: 'USDC' };
  const c = client(params => params.symbol === 'BTCUSDT' ? [fill(1, 2, 200), { ...fill(3, 1, 300), isBuyer: false }] : [fill(2, 1, 200)], [pair, usdc]);
  const result = await c.fetchBinanceSpotCost('BTC', 2, 'key', 'secret');
  assert.ok(Math.abs(result.cost.costUsd - 800 / 3) < 1e-10);
  assert.equal(c.requests.length, 2);
});

test('Binance paginates older history and refuses a partial backfill instead of showing a synthetic entry price', async () => {
  const c = client(params => Array.from({ length: 1000 }, (_, i) => fill(Number(params.fromId) + i)));
  const result = await c.fetchBinanceSpotCost('BTC', 3000, 'key', 'secret');
  assert.equal(result.cost, undefined);assert.match(result.reason, /未完整读取/);
  assert.deepEqual(c.requests.map(r => r.params.fromId), ['0', '1000', '2000']);
});

test('unavailable or mismatched cost history does not throw or disclose upstream private errors', async () => {
  const failed = client(() => { throw new Error('sensitive upstream diagnostic'); });
  const result = await failed.fetchBinanceSpotCost('BTC', 1, 'key', 'secret');
  assert.equal(result.cost, undefined);assert.doesNotMatch(result.reason, /sensitive/);
  const c = client(() => [fill(1)]);
  assert.match((await c.fetchBinanceSpotCost('BTC', 2, 'key', 'secret')).reason, /数量不一致/);
  assert.equal((await c.fetchBinanceSpotCost('UNKNOWN', 1, 'key', 'secret')).cost, undefined);
});

test('cost route validates asset/amount and uses signed read credentials without changing exchange balance APIs', async () => {
  const calls = [];
  const { GET } = createTsLoader({
    '@/lib/http/guards': { enforceRateLimit: async () => null },
    '@/lib/exchanges/binanceCost': { fetchBinanceSpotCost: async (...args) => { calls.push(args);return { cost: { source: 'binance-trades', quantity: 1, costUsd: 100, updatedAt: 1 } }; } },
  })('app/api/exchanges/binance/cost/route.ts');
  const headers = { 'x-binance-api-key': 'key', 'x-binance-api-secret': 'secret' };
  for (const query of ['asset=../x&amount=1', 'asset=BTC&amount=0', 'asset=BTC&amount=NaN']) assert.equal((await GET(new Request(`http://localhost/api/exchanges/binance/cost?${query}`, { headers }))).status, 400);
  const response = await GET(new Request('http://localhost/api/exchanges/binance/cost?asset=BTC&amount=1', { headers }));
  assert.equal(response.headers.get('cache-control'), 'private, no-store');assert.equal((await response.json()).cost.costUsd, 100);assert.deepEqual(calls[0].slice(0, 4), ['BTC', 1, 'key', 'secret']);
});


test('Binance cost authentication failures expose an actionable reason without disclosing credentials', async () => {
  for (const [error, expected] of [
    ['Binance /api/v3/myTrades (401): {"code":-2015,"msg":"private upstream detail"}', /IP 白名单及读取权限/],
    ['Binance /api/v3/myTrades (400): {"code":-1022}', /签名校验失败/],
    ['Binance /api/v3/myTrades (429): {"code":-1003}', /被限流/],
    ['Binance /api/v3/myTrades (400): {"code":-1021}', /时间与币安不同步/],
  ]) {
    const c = client(() => { throw new Error(error); });
    const result = await c.fetchBinanceSpotCost('BTC', 1, 'private-key', 'private-secret');
    assert.match(result.reason, expected);assert.doesNotMatch(result.reason, /private/);
  }
});

test('temporary read failures expire quickly and retry returns real fill diagnostics', async () => {
  const original = Date.now;let now = 1000000;Date.now = () => now;
  try {
    let rejected = true;
    const c = client(() => { if (rejected) throw new Error('Binance /api/v3/myTrades (401): {"code":-2015}');return [fill(1)]; });
    const first = await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret');
    assert.equal(first.code, 'auth');assert.equal(first.diagnostics.historyComplete, false);
    rejected = false;
    await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret');assert.equal(c.requests.length, 1);
    now += 16000;
    const result = await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret');
    assert.equal(result.cost.costUsd, 100);assert.deepEqual(result.diagnostics, { pairCount: 1, tradeCount: 1, historyComplete: true });
  } finally { Date.now = original; }
});

test('manual refresh updates a same-size position after cooldown instead of reusing ten-minute cost cache', async () => {
  const original = Date.now;let now = 1000000;Date.now = () => now;
  try {
    const c = client(params => params.fromId === '0' ? [fill(1)] : [fill(2, 1, 200), { ...fill(3, 1, 300), isBuyer: false }]);
    assert.equal((await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret')).cost.costUsd, 100);
    await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret', '', true);assert.equal(c.requests.length, 1);
    now += 16000;
    assert.equal((await c.fetchBinanceSpotCost('BTC', 1, 'key', 'secret', '', true)).cost.costUsd, 150);
    assert.equal(c.requests[1].params.fromId, '2');
  } finally { Date.now = original; }
});

test('partial backfills resume incomplete pairs while reusing completed history for the same balance', async () => {
  const original = Date.now;let now = 1000000;Date.now = () => now;
  try {
    const usdc = { ...pair, symbol: 'BTCUSDC', quoteAsset: 'USDC' };
    const c = client(params => params.symbol === 'BTCUSDT' ? [fill(1)] : Number(params.fromId) >= 3000 ? [] : Array.from({ length: 1000 }, (_, i) => fill(Number(params.fromId) + i)), [pair, usdc]);
    const partial = await c.fetchBinanceSpotCost('BTC', 3001, 'key', 'secret');assert.equal(partial.code, 'history-pending');assert.equal(partial.diagnostics.tradeCount, 3001);
    now += 16000;
    const resumed = await c.fetchBinanceSpotCost('BTC', 3001, 'key', 'secret');assert.equal(resumed.cost.costUsd, 300100);assert.equal(resumed.diagnostics.historyComplete, true);
    assert.equal(c.requests.filter(r => r.params.symbol === 'BTCUSDT').length, 1);
    assert.equal(c.requests.at(-1).params.fromId, '3000');
  } finally { Date.now = original; }
});

test('stable cost/mismatch caches stay long-lived, transient failures do not', () => {
  const { binanceCostCacheMs, binanceCostPollMs } = createTsLoader()('lib/portfolio/binanceCostPolicy.ts');
  for (const code of ['auth','network','history-pending','rate-limit']) {
    assert.equal(binanceCostCacheMs({ code }), 15000);assert.equal(binanceCostPollMs({ code }), 60000);
  }
  assert.equal(binanceCostCacheMs({ reason: 'legacy failure' }), 15000);
  assert.equal(binanceCostCacheMs({ cost: { source: 'binance-trades' } }), 600000);
  assert.equal(binanceCostCacheMs({ code: 'quantity-mismatch' }), 600000);
});
