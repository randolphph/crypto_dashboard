import { fetchBinanceSpotCost } from '@/lib/exchanges/binanceCost';
import { enforceRateLimit } from '@/lib/http/guards';

export const maxDuration = 35;
export async function GET(request: Request) {
  const limited = await enforceRateLimit(request, 'binance-cost', 90, 60);
  if (limited) return limited;
  const params = new URL(request.url).searchParams;
  const asset = params.get('asset') ?? '', amount = Number(params.get('amount'));
  const headers = { 'Cache-Control': 'private, no-store' };
  if (!/^[A-Z0-9_]{1,30}$/.test(asset) || !Number.isFinite(amount) || amount <= 0) return Response.json({ error: '资产或数量无效' }, { status: 400, headers });
  const apiKey = request.headers.get('x-binance-api-key') || process.env.BINANCE_API_KEY;
  const secret = request.headers.get('x-binance-api-secret') || process.env.BINANCE_API_SECRET;
  if (!apiKey || !secret) return Response.json({ error: 'Binance API Key 尚未配置' }, { status: 400, headers });
  const symbols = request.headers.get('x-binance-trade-symbols') || process.env.BINANCE_TRADE_SYMBOLS || '';
  const data = await fetchBinanceSpotCost(asset, amount, apiKey, secret, symbols, params.get('refresh') === '1');
  if (process.env.NODE_ENV === 'development') console.info('[Binance cost check]', JSON.stringify({
    asset,
    credentials: request.headers.has('x-binance-api-key') ? 'browser-header' : 'environment',
    matchesEnvironment: apiKey === process.env.BINANCE_API_KEY,
    result: data.cost ? 'cost-available' : data.code ?? 'unavailable',
    ...data.diagnostics,
  }));
  return Response.json(data, { headers });
}
