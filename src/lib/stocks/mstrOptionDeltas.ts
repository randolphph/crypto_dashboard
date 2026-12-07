import 'server-only';
import { fetchWithTimeout } from '@/lib/http/fetch';
import type { StockPosition } from '@/types/stocks';
import { optionContract } from './optionContract';

const MAX_SNAPSHOT_AGE_MS = 5 * 60_000;
const MAX_SYMBOLS = 100;

export function mstrOptionTicker(position: StockPosition): string | undefined {
  if (position.market !== 'US' || position.kind !== 'option') return undefined;
  const { underlying, optionType, expiry, strike } = optionContract(position);
  if (!/^MSTR(?:\.(?:US|OQ|O|NASDAQ))?$/i.test(underlying ?? '') || !optionType || !expiry || !strike) return undefined;
  const strikeMillis = Math.round(strike * 1000);
  if (strikeMillis < 1 || strikeMillis > 99_999_999) return undefined;
  return `MSTR${expiry.slice(2).replaceAll('-', '')}${optionType === 'call' ? 'C' : 'P'}${String(strikeMillis).padStart(8, '0')}`;
}

export async function fetchMstrOptionDeltas(positions: readonly StockPosition[], asOf = Date.now()): Promise<Map<string, number>> {
  const key = process.env.APCA_API_KEY_ID;
  const secret = process.env.APCA_API_SECRET_KEY;
  const deltas = new Map<string, number>();
  if (!key || !secret) return deltas;

  const symbols = [...new Set(positions.flatMap(position => {
    if (typeof position.delta === 'number' && Math.abs(position.delta) <= 1) return [];
    const ticker = mstrOptionTicker(position);
    return ticker ? [ticker] : [];
  }))].sort();
  const chunks = Array.from({ length: Math.ceil(symbols.length / MAX_SYMBOLS) }, (_, i) => symbols.slice(i * MAX_SYMBOLS, (i + 1) * MAX_SYMBOLS));
  await Promise.all(chunks.map(async chunk => {
    try {
      const query = new URLSearchParams({ symbols: chunk.join(','), feed: 'opra' });
      const response = await fetchWithTimeout(`https://data.alpaca.markets/v1beta1/options/snapshots?${query}`, {
        headers: { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret },
        next: { revalidate: 30 },
      }, 3500);
      if (!response.ok) return;
      const { snapshots } = await response.json() as {
        snapshots?: Record<string, { greeks?: { delta?: number }; latestQuote?: { t?: string } }>;
      };
      for (const ticker of chunk) {
        const snapshot = snapshots?.[ticker];
        const delta = snapshot?.greeks?.delta;
        const quoteAt = Date.parse(snapshot?.latestQuote?.t ?? '');
        if (typeof delta === 'number' && Math.abs(delta) <= 1 && quoteAt >= asOf - MAX_SNAPSHOT_AGE_MS && quoteAt <= asOf + 60_000) {
          deltas.set(ticker, delta);
        }
      }
    } catch {
      // The portfolio can estimate Delta without a market data response.
    }
  }));
  return deltas;
}
