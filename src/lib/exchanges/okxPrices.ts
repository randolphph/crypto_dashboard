import 'server-only';
import { fetchWithTimeout } from '@/lib/http/fetch';

const TICKERS_URL = 'https://www.okx.com/api/v5/market/tickers?instType=SPOT';
const CACHE_MS = 30_000;
let snapshot: { prices: ReadonlyMap<string, number>; expiresAt: number } | undefined;
let pending: Promise<ReadonlyMap<string, number>> | undefined;

async function loadSpotPrices(): Promise<ReadonlyMap<string, number>> {
  const prices = new Map<string, number>();
  try {
    const response = await fetchWithTimeout(TICKERS_URL, { cache: 'no-store' }, 5_000);
    if (!response.ok) return prices;
    const body = await response.json() as { code?: string; data?: Array<{ instId?: string; last?: string }> };
    if (body?.code !== '0' || !Array.isArray(body.data)) return prices;

    // Use the exact asset's own USDT spot pair. Equity tokens can trade at
    // a different price from an underlying stock or a similarly named token.
    for (const ticker of body.data) {
      const match = typeof ticker?.instId === 'string' && /^([A-Z0-9]+)-USDT$/.exec(ticker.instId.toUpperCase());
      const price = Number(ticker?.last);
      if (match && Number.isFinite(price) && price > 0) prices.set(match[1], price);
    }
    if (prices.size > 0) snapshot = { prices, expiresAt: Date.now() + CACHE_MS };
  } catch {
    // Leave unresolved holdings visible as incomplete when quotes are unavailable.
  }
  return prices;
}

/** USDT quotes use the same USD parity as the dashboard's stablecoin pricing. */
export async function fetchOkxSpotPrices(assets: string[]): Promise<Record<string, number>> {
  if (assets.length === 0) return {};
  const prices = snapshot && snapshot.expiresAt > Date.now()
    ? snapshot.prices
    : await (pending ??= loadSpotPrices().finally(() => { pending = undefined; }));
  return Object.fromEntries(assets.flatMap(asset => {
    const price = prices.get(asset.toUpperCase());
    return price === undefined ? [] : [[asset, price]];
  }));
}
