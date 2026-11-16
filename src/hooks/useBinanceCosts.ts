import { useMemo, useCallback } from 'react';
import { useQueries, useQueryClient, type Query, type UseQueryResult } from '@tanstack/react-query';
import { useApiKeyStore } from '@/stores/apiKeyStore';
import { useVaultStore } from '@/stores/vaultStore';
import { binanceCostCacheMs, binanceCostPollMs, type BinanceCostResponse } from '@/lib/portfolio/binanceCostPolicy';
import { selectBinanceCostAssets, type ExchangeBalances } from '@/lib/portfolio/exchangeCost';

export type { BinanceCostResponse } from '@/lib/portfolio/binanceCostPolicy';
// Share two request slots across all mounted views; quote/valuation requests
// have their own path and never wait for this historical backfill.
let active = 0;
const waiting: (() => void)[] = [];
async function requestCost(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<BinanceCostResponse> {
  if (active >= 2) await new Promise<void>(resolve => waiting.push(resolve));
  else active++;
  try {
    signal.throwIfAborted();
    const response = await fetch(url, { headers, signal });
    if (!response.ok) return { code: response.status === 429 ? 'rate-limit' : 'network', reason: `成本接口请求失败（HTTP ${response.status}），请重试` };
    return await response.json();
  } finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}
export function useBinanceCosts(data?: ExchangeBalances) {
  const client = useQueryClient();
  const wallet = useVaultStore(s => s.address);
  const revision = useApiKeyStore(s => s.binanceRevision);
  const getHeaders = useApiKeyStore(s => s.getHeaders);
  const assets = useMemo(() => selectBinanceCostAssets(data), [data]);
  const combine = useCallback((queries: UseQueryResult<BinanceCostResponse>[]) => new Map(assets.map(([asset], index) => [asset, queries[index].data ?? { reason: queries[index].isPending ? '正在查询历史成交成本' : '成本查询暂不可用，可手动填写成本' }])), [assets]);
  return useQueries({ combine, queries: assets.map(([asset, { amount }]) => ({
    queryKey: ['binance-cost', wallet, revision, asset, amount, 'v2'],
    queryFn: ({ signal, queryKey }) => requestCost(`/api/exchanges/binance/cost?asset=${encodeURIComponent(asset)}&amount=${encodeURIComponent(amount)}${client.getQueryState(queryKey)?.isInvalidated ? '&refresh=1' : ''}`, getHeaders(), signal),
    staleTime: (query: Query<BinanceCostResponse>) => binanceCostCacheMs(query.state.data), gcTime: 30 * 60_000, refetchInterval: (query: Query<BinanceCostResponse>) => binanceCostPollMs(query.state.data),
    refetchOnWindowFocus: false, retry: false,
  })) });
}
