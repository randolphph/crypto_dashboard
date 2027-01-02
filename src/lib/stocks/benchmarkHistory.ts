import 'server-only';
import { fetchWithTimeout } from '@/lib/http/fetch';
import { utcDay, type DailyClose } from '@/lib/portfolio/benchmark';

const requestOptions = {
  headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
  next: { revalidate: 3600 },
};

function completedCloses(closes: DailyClose[]): DailyClose[] {
  const today = utcDay(Date.now());
  const byDay = new Map(closes.filter(([day, close]) => (
    Number.isFinite(day) && day < today && Number.isFinite(close) && close > 0
  )));
  return [...byDay].sort(([left], [right]) => left - right);
}

export async function fetchBenchmarkCloses(
  symbol: string,
  currency: string,
  source: 'yahoo' | 'tencent',
): Promise<DailyClose[]> {
  try {
    if (source === 'tencent') {
      const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(symbol)},day,,,420,none`;
      const response = await fetchWithTimeout(url, requestOptions, 6_000);
      if (!response.ok) return [];
      const data = await response.json();
      const rows: unknown = data?.data?.[symbol]?.day;
      if (!Array.isArray(rows)) return [];
      return completedCloses(rows.flatMap((row): DailyClose[] => {
        if (!Array.isArray(row) || typeof row[0] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row[0])) return [];
        return [[utcDay(Date.parse(`${row[0]}T00:00:00Z`)), Number(row[2])]];
      }));
    }

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=2y&interval=1d`;
    const response = await fetchWithTimeout(url, requestOptions, 6_000);
    if (!response.ok) return [];
    const data = await response.json();
    const chart = data?.chart?.result?.[0];
    if (chart?.meta?.symbol !== symbol || chart?.meta?.currency !== currency) return [];
    const times: unknown = chart.timestamp;
    const closes: unknown = chart.indicators?.quote?.[0]?.close;
    if (!Array.isArray(times) || !Array.isArray(closes)) return [];
    return completedCloses(times.map((time, index) => [utcDay(Number(time) * 1000), Number(closes[index])]));
  } catch {
    return [];
  }
}
