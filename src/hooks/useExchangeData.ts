import { useBinanceCosts } from './useBinanceCosts';
import { attachExchangeCosts } from '@/lib/portfolio/exchangeCost';
import { useManualExchangeCostStore } from '@/stores/manualExchangeCostStore';
import { useQuery } from '@tanstack/react-query';
import { useDashboardStore } from '@/stores/dashboardStore';
import { useApiKeyStore } from '@/stores/apiKeyStore';
import { useVaultStore } from '@/stores/vaultStore';
import { readApiError } from '@/lib/fetchError';
import { useMemo } from 'react';
import { useAssetStockMappingStore } from '@/stores/assetStockMappingStore';
import { annotateExchange } from '@/lib/portfolio/assetStockMapping';
import { useManualStockCostStore } from '@/stores/manualStockCostStore';
import { useAssetCategoryStore } from '@/stores/assetCategoryStore';
import { resolveUsStockSymbol } from '@/lib/portfolio/assetCategories';

const EXCHANGE_LABEL: Record<'binance' | 'okx' | 'deribit', string> = {
  binance: 'Binance',
  okx: 'OKX',
  deribit: 'Deribit',
};

export function useExchangeData(exchange: 'binance' | 'okx' | 'deribit') {
  const refreshInterval = useDashboardStore((s) => s.refreshInterval);
  const getHeaders = useApiKeyStore((s) => s.getHeaders);
  const wallet = useVaultStore((s) => s.address);
  const bootstrapping = useVaultStore((s) => s.status === 'pending');
  const mappings = useAssetStockMappingStore((s) => s.mappings);
  const categoryConfig = useAssetCategoryStore();
  const exchangeManualCosts = useManualExchangeCostStore(s => s.costs);
  const manualCosts = useManualStockCostStore(s => s.costs);

  const query = useQuery({
    // Switching between local access and an unlocked wallet must load that
    // session's balances instead of retaining the other session's cache.
    queryKey: ['exchange', exchange, wallet],
    enabled: !bootstrapping,
    queryFn: async () => {
      const res = await fetch(`/api/exchanges/${exchange}`, {
        headers: getHeaders(),
      });
      if (!res.ok) {
        throw await readApiError(res, EXCHANGE_LABEL[exchange]);
      }
      return res.json();
    },
    // Settings can change while this query is unmounted. Refresh on return
    // so a cached "not configured" result cannot keep hiding the exchange.
    refetchOnMount: 'always',
    refetchInterval: refreshInterval > 0 ? refreshInterval * 1000 : false,
  });
  const automatic = useBinanceCosts(exchange === 'binance' ? query.data : undefined);
  const data = useMemo(() => {
    if (!query.data || exchange === 'deribit') return query.data;
    const annotated = annotateExchange(query.data, exchange, mappings, (id, known) => resolveUsStockSymbol(categoryConfig, id, known), manualCosts);
    return attachExchangeCosts(annotated, exchange, wallet, exchangeManualCosts, automatic);
  }, [query.data, exchange, mappings, categoryConfig, manualCosts, wallet, exchangeManualCosts, automatic]);
  return { ...query, data };
}
