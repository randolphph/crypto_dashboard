import { fetchOkxBalances } from '@/lib/exchanges/okx';
import { fetchOkxSpotPrices } from '@/lib/exchanges/okxPrices';
import { fetchPrices } from '@/lib/prices';
import { enforceRateLimit } from '@/lib/http/guards';
import { mergeAcquisitionCosts } from '@/lib/portfolio/acquisitionCost';
import type { AssetBalance } from '@/types/common';
import { MIN_ASSET_USD_VALUE } from '@/lib/portfolio/assetDust';

export const maxDuration = 20;

export async function GET(request: Request) {
  const limited = await enforceRateLimit(request, 'exchange:okx', 30, 60);
  if (limited) return limited;

  const apiKey = request.headers.get('x-okx-api-key') || process.env.OKX_API_KEY;
  const apiSecret = request.headers.get('x-okx-api-secret') || process.env.OKX_API_SECRET;
  const passphrase = request.headers.get('x-okx-passphrase') || process.env.OKX_PASSPHRASE;

  if (!apiKey || !apiSecret || !passphrase) {
    return Response.json(
      { configured: false },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  try {
    const { balances, errors } = await fetchOkxBalances(apiKey, apiSecret, passphrase);

    // Trading rows include eqUsd; funding and savings rows need market prices.
    const needsPrice = balances.filter((b) => b.usdValue === 0);
    const missingPrices: string[] = [];
    if (needsPrice.length > 0) {
      const assets = [...new Set(needsPrice.map((b) => b.asset))];
      const prices = await fetchPrices(assets);
      const missing = assets.filter(asset => !(Number.isFinite(prices[asset]) && prices[asset] > 0));
      const spotPrices = await fetchOkxSpotPrices(missing);
      for (const balance of needsPrice) {
        const price = spotPrices[balance.asset] ?? prices[balance.asset];
        if (Number.isFinite(price) && price > 0) {
          balance.usdValue = balance.amount * price;
        } else {
          missingPrices.push(balance.asset);
          balance.valuationIncomplete = true;
        }
      }
    }

    const byAsset = new Map<string, AssetBalance>();
    for (const balance of balances) {
      const existing = byAsset.get(balance.asset);
      if (existing) {
        existing.acquisitionCost = mergeAcquisitionCosts(existing.acquisitionCost, balance.acquisitionCost);
        existing.amount += balance.amount;
        existing.usdValue += balance.usdValue;
        if (balance.valuationIncomplete) existing.valuationIncomplete = true;
      } else {
        byAsset.set(balance.asset, { ...balance });
      }
    }
    const filtered = [...byAsset.values()].filter((b) => b.valuationIncomplete || b.usdValue >= MIN_ASSET_USD_VALUE);
    const totalUsdValue = filtered.reduce((sum, b) => sum + b.usdValue, 0);

    return Response.json(
      {
        exchange: 'OKX',
        balances: filtered,
        totalUsdValue,
        lastUpdated: new Date().toISOString(),
        dataQuality: {
          complete: errors.length === 0 && missingPrices.length === 0,
          errors: [
            ...errors,
            ...[...new Set(missingPrices)].map((symbol) => `Price unavailable: ${symbol}`),
          ],
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
