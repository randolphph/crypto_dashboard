import 'server-only';
import { fetchWithTimeout } from '@/lib/http/fetch';
import { DAY_MS, utcDay, type DailyClose } from '@/lib/portfolio/benchmark';

const requestOptions = {
  headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
  next: { revalidate: 3600 },
};
const BTC_REQUIRED_CLOSES = 366;

function completedCloses(closes: DailyClose[]): DailyClose[] {
  const today = utcDay(Date.now());
  const byDay = new Map(closes.filter(([day, close]) => (
    Number.isFinite(day) && day < today && Number.isFinite(close) && close > 0
  )));
  return [...byDay].sort(([left], [right]) => left - right);
}

async function fetchPrimaryCloses(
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

function coversBitcoinRange(closes: DailyClose[], today: number): boolean {
  return closes.at(-BTC_REQUIRED_CLOSES)?.[0] === today - BTC_REQUIRED_CLOSES &&
    closes.at(-1)?.[0] === today - 1;
}

async function fetchBinanceBitcoinCloses(today: number): Promise<DailyClose[]> {
  const endTime = today * DAY_MS - 1;
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&endTime=${endTime}&limit=${BTC_REQUIRED_CLOSES}`;
  try {
    const response = await fetchWithTimeout(url, requestOptions, 6_000);
    if (!response.ok) return [];
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) return [];
    return completedCloses(rows.flatMap((row): DailyClose[] => {
      if (!Array.isArray(row) || !Number.isInteger(row[0]) || row[0] % DAY_MS !== 0 ||
          row[6] !== row[0] + DAY_MS - 1 || row[6] > endTime) return [];
      return [[utcDay(row[0]), Number(row[4])]];
    }));
  } catch {
    return [];
  }
}

export async function fetchBenchmarkCloses(
  symbol: string,
  currency: string,
  source: 'yahoo' | 'tencent',
): Promise<DailyClose[]> {
  if (symbol !== 'BTC-USD') return fetchPrimaryCloses(symbol, currency, source);

  const today = utcDay(Date.now());
  const binance = await fetchBinanceBitcoinCloses(today);
  if (coversBitcoinRange(binance, today)) return binance;
  const yahoo = await fetchPrimaryCloses(symbol, currency, source);
  if (coversBitcoinRange(yahoo, today) || binance.length === 0) return yahoo;
  return binance;
}
