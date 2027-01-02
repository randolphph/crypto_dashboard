import { enforceRateLimit } from '@/lib/http/guards';
import { BENCHMARK_INSTRUMENTS, type BenchmarkHistory } from '@/lib/portfolio/benchmark';
import { fetchBenchmarkCloses } from '@/lib/stocks/benchmarkHistory';

export const maxDuration = 15;

export async function GET(request: Request) {
  const ids = new Set(new URL(request.url).searchParams.get('ids')?.split(','));
  const instruments = BENCHMARK_INSTRUMENTS.filter(({ id }) => ids.has(id));
  if (ids.size === 0 || instruments.length !== ids.size) {
    return Response.json({ error: '请选择有效的基准标的' }, { status: 400 });
  }

  const limited = await enforceRateLimit(request, 'benchmark', 30, 60);
  if (limited) return limited;

  const currencies = [...new Set(instruments.map(({ currency }) => currency))].filter((currency) => currency !== 'USD');
  const [prices, fx] = await Promise.all([
    Promise.all(instruments.map(async ({ id, symbol, currency, source }) => (
      [id, await fetchBenchmarkCloses(symbol, currency, source)] as const
    ))),
    Promise.all(currencies.map(async (currency) => (
      [currency, await fetchBenchmarkCloses(`${currency}=X`, currency, 'yahoo')] as const
    ))),
  ]);
  const missing = [
    ...instruments.filter(({ id }) => prices.find(([key]) => key === id)?.[1].length === 0).map(({ label }) => label),
    ...fx.filter(([, closes]) => closes.length === 0).map(([currency]) => `美元兑 ${currency} 汇率`),
  ];
  if (missing.length > 0) {
    return Response.json({ error: `缺少历史行情 · ${missing.join('、')}` }, { status: 503 });
  }

  const history: BenchmarkHistory = { prices: Object.fromEntries(prices), fx: Object.fromEntries(fx) };
  return Response.json(history);
}
