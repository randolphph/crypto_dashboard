import type { TimeWeightedReturnPoint } from './history';

export const BENCHMARK_GROUPS = [
  { label: '美股', instruments: [
    { id: 'sp500', label: '标普 500', symbol: '^GSPC', currency: 'USD', source: 'yahoo' },
    { id: 'nasdaq100', label: '纳斯达克 100', symbol: '^NDX', currency: 'USD', source: 'yahoo' },
  ] },
  { label: 'A 股', instruments: [
    { id: 'csi300', label: '沪深 300', symbol: 'sh000300', currency: 'CNY', source: 'tencent' },
    { id: 'csi500', label: '中证 500', symbol: 'sh000905', currency: 'CNY', source: 'tencent' },
  ] },
  { label: '港股', instruments: [
    { id: 'hsi', label: '恒生指数', symbol: 'hkHSI', currency: 'HKD', source: 'tencent' },
    { id: 'hstech', label: '恒生科技指数', symbol: 'hkHSTECH', currency: 'HKD', source: 'tencent' },
  ] },
  { label: '加密货币', instruments: [
    { id: 'btc', label: '比特币', symbol: 'BTC-USD', currency: 'USD', source: 'yahoo' },
  ] },
] as const;

export type BenchmarkInstrument = (typeof BENCHMARK_GROUPS)[number]['instruments'][number];
export const BENCHMARK_INSTRUMENTS = BENCHMARK_GROUPS.flatMap<BenchmarkInstrument>((group) => group.instruments);
export type BenchmarkId = BenchmarkInstrument['id'];
export type BenchmarkWeights = Partial<Record<BenchmarkId, number>>;
type FxCurrency = Exclude<BenchmarkInstrument['currency'], 'USD'>;
export type DailyClose = [day: number, close: number];

export interface BenchmarkHistory {
  prices: Partial<Record<BenchmarkId, DailyClose[]>>;
  fx: Partial<Record<FxCurrency, DailyClose[]>>;
}

export const DAY_MS = 86_400_000;
const MAX_MARKET_CLOSE_AGE = 10;

export function utcDay(timestamp: number): number {
  return Math.floor(timestamp / DAY_MS);
}

export function parseBenchmarkWeights(value: unknown): BenchmarkWeights | null {
  if (!value || typeof value !== 'object') return null;
  const weights: BenchmarkWeights = {};
  let totalBasisPoints = 0;
  for (const { id } of BENCHMARK_INSTRUMENTS) {
    const weight = (value as Record<string, unknown>)[id];
    if (weight === undefined || weight === 0) continue;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 100) return null;
    const basisPoints = Math.round(weight * 100);
    if (Math.abs(weight * 100 - basisPoints) > 1e-8) return null;
    totalBasisPoints += basisPoints;
    weights[id] = weight;
  }
  return totalBasisPoints === 10_000 ? weights : null;
}

function closeAsOf(series: readonly DailyClose[], maxAge: number) {
  let index = -1;
  return (day: number) => {
    while (index + 1 < series.length && series[index + 1][0] <= day) index++;
    const point = series[index];
    return point && day - point[0] <= maxAge ? point[1] : null;
  };
}

export function calculateBenchmarkComparison(
  portfolio: readonly TimeWeightedReturnPoint[],
  weights: BenchmarkWeights,
  history: BenchmarkHistory,
) {
  const opening = portfolio[0];
  const closing = portfolio.at(-1);
  if (!opening || !closing || utcDay(closing.timestamp) <= utcDay(opening.timestamp)) return null;

  const active = BENCHMARK_INSTRUMENTS.filter(({ id }) => weights[id]);
  if (!parseBenchmarkWeights(weights)) return null;
  const currencyRates = {
    CNY: closeAsOf(history.fx.CNY ?? [], MAX_MARKET_CLOSE_AGE),
    HKD: closeAsOf(history.fx.HKD ?? [], MAX_MARKET_CLOSE_AGE),
  };
  const components = active.map(({ id, currency }) => ({
    weight: weights[id]! / 100,
    price: closeAsOf(history.prices[id] ?? [], id === 'btc' ? 0 : MAX_MARKET_CLOSE_AGE),
    currency,
    previous: null as number | null,
  }));

  const startDay = utcDay(opening.timestamp);
  const endDay = utcDay(closing.timestamp);
  const benchmarkRates: number[] = [];
  let growth = 1;
  for (let day = startDay; day <= endDay; day++) {
    let dailyReturn = 0;
    for (const component of components) {
      const price = component.price(day - 1);
      const fx = component.currency === 'USD' ? 1 : currencyRates[component.currency](day - 1);
      if (price === null || fx === null) return null;
      const valueUsd = price / fx;
      if (!Number.isFinite(valueUsd) || valueUsd <= 0) return null;
      if (component.previous !== null) {
        dailyReturn += component.weight * (valueUsd / component.previous - 1);
      }
      component.previous = valueUsd;
    }
    growth *= 1 + dailyReturn;
    if (!Number.isFinite(growth)) return null;
    benchmarkRates.push(growth - 1);
  }

  return portfolio.flatMap((point, index) => {
    const day = utcDay(point.timestamp);
    const next = portfolio[index + 1];
    if (index > 0 && next && utcDay(next.timestamp) === day) return [];
    return [{
      timestamp: point.timestamp,
      portfolioPercent: point.rate * 100,
      benchmarkPercent: benchmarkRates[day - startDay] * 100,
      estimated: point.estimated,
    }];
  });
}
