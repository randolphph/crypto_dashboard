import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTsLoader } from './helpers/loadTs.mjs';

const load = createTsLoader();
const { DAY_MS, calculateBenchmarkComparison, parseBenchmarkWeights } = load('lib/portfolio/benchmark.ts');
const { timeWeightedReturnSeries } = load('lib/portfolio/history.ts');

const startDay = 20000;
const timestamp = (day, offset = 3600000) => (startDay + day) * DAY_MS + offset;
const close = (day, price) => [startDay + day, price];
const portfolio = [0, 1, 2].map((day) => ({ timestamp: timestamp(day), rate: day / 100, estimated: false }));

test('saved weights must total exactly 100% to two decimal places', () => {
  assert.deepEqual(parseBenchmarkWeights({ sp500: 33.33, csi300: 33.33, hsi: 33.34, btc: 0 }), {
    sp500: 33.33, csi300: 33.33, hsi: 33.34,
  });
  for (const value of [{ sp500: 0 }, { sp500: 99.99 }, { sp500: 101, btc: -1 },
    { btc: Infinity }, { btc: '100' }, { sp500: 50.001, btc: 49.999 }, { other: 100 }]) {
    assert.equal(parseBenchmarkWeights(value), null);
  }
});

test('benchmark compounds daily target weights and uses only completed UTC closes', () => {
  const comparison = calculateBenchmarkComparison(portfolio, { sp500: 50, btc: 50 }, {
    prices: {
      sp500: [close(-1, 100), close(0, 200), close(1, 100), close(2, 999)],
      btc: [close(-1, 100), close(0, 100), close(1, 100), close(2, 1)],
    },
    fx: {},
  });
  assert.deepEqual(comparison.map((point) => point.benchmarkPercent), [0, 50, 12.5]);
  assert.deepEqual(comparison.map((point) => point.portfolioPercent), [0, 1, 2]);
});

test('converts A-share and Hong Kong closes independently to USD even on local holidays', () => {
  const comparison = calculateBenchmarkComparison(portfolio, { csi300: 50, hsi: 50 }, {
    prices: { csi300: [close(-1, 700)], hsi: [close(-1, 800)] },
    fx: {
      CNY: [close(-1, 7), close(0, 5)],
      HKD: [close(-1, 8), close(0, 10)],
    },
  });
  assert.ok(Math.abs(comparison[2].benchmarkPercent - 10) < 1e-10);
});

test('missing leg, missing FX, or stale close cannot silently change benchmark weights', () => {
  const onlyEquities = { prices: { sp500: [close(-1, 100)] }, fx: {} };
  assert.equal(calculateBenchmarkComparison(portfolio, { sp500: 50, btc: 50 }, onlyEquities), null);
  assert.equal(calculateBenchmarkComparison(portfolio, { csi500: 100 }, {
    prices: { csi500: [close(-1, 100)] }, fx: {},
  }), null);
  assert.equal(calculateBenchmarkComparison(portfolio, { btc: 100 }, {
    prices: { btc: [close(-1, 100), close(1, 100)] }, fx: {},
  }), null);
  assert.equal(calculateBenchmarkComparison(portfolio, { sp500: 100 }, {
    prices: { sp500: [close(-15, 100)] }, fx: {},
  }), null);
});

test('comparison shares the exact first and last portfolio timestamps and keeps linked cash-adjusted returns', () => {
  const snapshots = [
    { timestamp: timestamp(0), value: 100 },
    { timestamp: timestamp(0, 7200000), value: 110 },
    { timestamp: timestamp(1), value: 210 },
    { timestamp: timestamp(2), value: 189 },
  ];
  const adjusted = timeWeightedReturnSeries(snapshots, [
    { timestamp: timestamp(1), amount: 100, type: 'deposit' },
  ]);
  const comparison = calculateBenchmarkComparison(adjusted, { sp500: 100 }, {
    prices: { sp500: [close(-1, 100), close(0, 100), close(1, 100)] }, fx: {},
  });
  assert.equal(comparison[0].timestamp, snapshots[0].timestamp);
  assert.equal(comparison.at(-1).timestamp, snapshots.at(-1).timestamp);
  assert.ok(Math.abs(comparison.at(-1).portfolioPercent + 1) < 1e-10);
  assert.equal(comparison.at(-1).benchmarkPercent, 0);
});
