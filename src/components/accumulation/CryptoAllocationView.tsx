'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bitcoin } from 'lucide-react';
import { usePortfolioData } from '@/hooks/usePortfolioData';
import { useCryptoAllocationStore } from '@/stores/cryptoAllocationStore';
import { useAssetCategoryStore } from '@/stores/assetCategoryStore';
import { CRYPTO_SECTORS, deriveCryptoHoldings, MSTR_EQUITY_ID, type CryptoSector } from '@/lib/accumulation/cryptoHoldings';
import { buildPortfolioExposureInput } from '@/lib/accumulation/portfolioExposureInput';
import { calculatePortfolioExposure } from '@/lib/accumulation/calculatePortfolioExposure';
import { deriveFunding, rollupSectors, sectorSliceValue } from '@/lib/accumulation/derive';
import { BROKER_LABEL } from '@/types/stocks';
import { useDashboardStore } from '@/stores/dashboardStore';
import { AllocationOverview } from './AllocationOverview';
import { AllocationSettingsDialog } from './AllocationSettingsDialog';
import { PortfolioExposure } from './PortfolioExposure';
import { TargetHoldings } from './TargetHoldings';
import { buildSectorColorMap } from './sectorColors';

function missingPositions(data: { error?: string; dataQuality?: { errors?: string[] } } | undefined) {
  return !!data?.error || !!data?.dataQuality?.errors?.some(error => !/^Price unavailable:/i.test(error));
}

export function CryptoAllocationView() {
  const { binance, okx, deribit, onchain, stocks, classificationInput, breakdown, totalPortfolioUsd } = usePortfolioData();
  const categories = useAssetCategoryStore();
  const targetPortfolioShare = useCryptoAllocationStore(s => s.targetPortfolioShare);
  const limits = useCryptoAllocationStore(s => s.limits);
  const setAllocationPlan = useCryptoAllocationStore(s => s.setAllocationPlan);
  const betaMode = useCryptoAllocationStore(s => s.betaMode);
  const customBeta = useCryptoAllocationStore(s => s.customBeta);
  const refreshInterval = useDashboardStore(s => s.refreshInterval);
  const [settings, setSettings] = useState<{ targetId?: string } | null>(null);
  const [selectedSector, setSelectedSector] = useState<CryptoSector | null>(null);
  const [hoveredSector, setHoveredSector] = useState<string | null>(null);
  const activeSector = hoveredSector ?? selectedSector;
  const openSettings = (targetId?: string) => setSettings({ targetId });
  const toggleSector = (sector: string) => {
    const next = CRYPTO_SECTORS.find(key => key === sector);
    if (next) setSelectedSector(previous => previous === next ? null : next);
  };

  const baseHoldings = useMemo(() => deriveCryptoHoldings(classificationInput, categories), [classificationInput, categories]);
  const mstrQuote = stocks.data?.underlyingQuotes?.find(quote => quote.market === 'US' && quote.symbol === 'MSTR');
  const btcQuote = useQuery({
    queryKey: ['crypto-reference-price', 'BTC'],
    queryFn: async () => {
      const response = await fetch('/api/prices?symbols=BTC');
      if (!response.ok) throw new Error('BTC 报价读取失败');
      const data: { prices?: { BTC?: number } } = await response.json();
      return data.prices?.BTC ?? null;
    },
    staleTime: 30_000,
    refetchInterval: refreshInterval > 0 ? Math.max(30_000, refreshInterval * 1000) : false,
  });
  const { holdings, settingsTargets } = useMemo(() => {
    const byId = new Map(limits.map(limit => [limit.id, limit]));
    const remainingLimits = new Set(byId.keys());
    const holdings = baseHoldings.map(row => {
      const target = { ...row.target, positionLimitShare: byId.get(row.target.id)?.positionLimitShare };
      remainingLimits.delete(target.id);
      return target.id === MSTR_EQUITY_ID && row.livePrice === null && mstrQuote && mstrQuote.price > 0
        ? { ...row, target, livePrice: mstrQuote.price, priceUpdatedAt: mstrQuote.priceUpdatedAt ?? null, priceSource: mstrQuote.priceSource,
          priceStatus: mstrQuote.priceStatus, changePct: mstrQuote.changePct ?? null }
        : { ...row, target };
    });
    const settingsTargets = holdings.map(row => row.target);
    for (const id of remainingLimits) settingsTargets.push(byId.get(id)!);
    return { holdings, settingsTargets };
  }, [baseHoldings, limits, mstrQuote]);
  const rollups = useMemo(() => {
    const bySector = new Map(rollupSectors(holdings).map(row => [row.sector, row]));
    return CRYPTO_SECTORS.map(sector => bySector.get(sector) ?? { sector, currentValue: 0, members: [] });
  }, [holdings]);
  const sectorColors = useMemo(() => buildSectorColorMap(rollups), [rollups]);
  const unvaluedSectors = rollups.filter(row => row.members.length > 0 && sectorSliceValue(row, 'absolute') === 0);
  const visibleHoldings = useMemo(() => selectedSector ? holdings.filter(row => row.target.sector === selectedSector) : holdings,
    [holdings, selectedSector]);

  const isLoading = binance.isLoading || okx.isLoading || deribit.isLoading || onchain.isLoading || stocks.isLoading;
  const hasIncompleteSources = [binance, okx, deribit, stocks].some(query => query.isError || query.data?.dataQuality?.complete === false) ||
    onchain.isError || onchain.data?.some(wallet => !!wallet.error || wallet.dataQuality?.complete === false) ||
    [binance, okx, deribit].some(query => !!query.data?.error) || holdings.some(row => row.valuationIncomplete);
  const portfolioUsd = isLoading ? NaN : totalPortfolioUsd;
  const availablePortfolioUsd = Number.isFinite(totalPortfolioUsd) ? totalPortfolioUsd
    : breakdown.reduce((total, source) => Number.isFinite(source.value) ? total + source.value : total, 0);
  const targetTotal = targetPortfolioShare > 0 ? portfolioUsd * targetPortfolioShare : NaN;
  const funding = deriveFunding(rollups, targetTotal, portfolioUsd, 0);
  const progress = targetTotal > 0 ? funding.aiCurrentTotal / targetTotal : NaN;
  const asOf = Math.max(btcQuote.dataUpdatedAt, stocks.dataUpdatedAt, deribit.dataUpdatedAt, binance.dataUpdatedAt, okx.dataUpdatedAt, onchain.dataUpdatedAt);
  const binanceUnavailable = binance.isLoading || binance.isError || missingPositions(binance.data);
  const okxUnavailable = okx.isLoading || okx.isError || missingPositions(okx.data);
  const onchainUnavailable = onchain.isLoading || onchain.isError || !!onchain.data?.some(missingPositions);
  const deribitUnavailable = deribit.isLoading || deribit.isError;
  const stocksUnavailable = stocks.isLoading || stocks.isError;
  const exposures = useMemo(() => {
    const unavailableAccounts = [
      binanceUnavailable && 'Binance', okxUnavailable && 'OKX', onchainUnavailable && '链上钱包',
      deribitUnavailable && 'Deribit', stocksUnavailable && '券商',
      ...(stocks.data?.brokers ?? []).flatMap(broker => broker.apiError ? [BROKER_LABEL[broker.broker]] : []),
    ].filter((value): value is string => typeof value === 'string');
    const input = buildPortfolioExposureInput({
      input: classificationInput, config: categories, btcQuote: btcQuote.data ?? undefined,
      totalAssetsUsd: availablePortfolioUsd, asOf, unavailableAccounts,
    });
    return calculatePortfolioExposure({ ...input, betaEnabled: betaMode !== 'off', mstrBeta: betaMode === 'custom' ? customBeta : undefined });
  }, [classificationInput, categories, btcQuote.data, availablePortfolioUsd, asOf, binanceUnavailable, okxUnavailable,
    onchainUnavailable, deribitUnavailable, stocksUnavailable, stocks.data, betaMode, customBeta]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-xl font-bold"><Bitcoin className="h-6 w-6 text-primary" />Crypto 仓位</h1>
        {isLoading && exposures.marketEquivalent.btc === null && <p role="status" className="text-xs text-muted-foreground">正在读取持仓</p>}
      </div>
      <PortfolioExposure exposure={exposures} loading={isLoading || btcQuote.isLoading}
        partialAssets={isLoading || !!hasIncompleteSources || !Number.isFinite(totalPortfolioUsd)} />
      <AllocationOverview funding={funding} targetPortfolioShare={targetPortfolioShare} onOpenSettings={openSettings}
        rollups={rollups} sectorColors={sectorColors} progress={progress} pendingBudget={funding.pendingBudget}
        activeSector={activeSector} onHover={setHoveredSector} onTogglePin={toggleSector} portfolio="Crypto" sizeBy="absolute"
        sidebar={unvaluedSectors.length > 0 && <div className="flex flex-wrap gap-1.5 rounded-lg border border-dashed p-3">
            {unvaluedSectors.map(({ sector }) => (
              <button key={sector} type="button" aria-pressed={selectedSector === sector} onClick={() => toggleSector(sector)}
                className="rounded-md border bg-secondary/40 px-2 py-1 text-xs hover:bg-secondary">
                {sector} · {holdings.some(row => row.target.sector === sector && row.valuationIncomplete) ? '估值待补全' : '市值为 0'}
              </button>
            ))}
        </div>} />
      <TargetHoldings derived={visibleHoldings} sectorColors={sectorColors} activeSector={activeSector} totalPortfolioUsd={portfolioUsd}
        targetPortfolioShare={targetPortfolioShare} plannedLimits={limits} onOpenSettings={openSettings} portfolio="Crypto"
        emptyMessage={selectedSector ? `暂无 ${selectedSector} 持仓` : undefined} />
      {settings && <AllocationSettingsDialog targets={settingsTargets} targetPortfolioShare={targetPortfolioShare}
        totalPortfolioUsd={portfolioUsd} currentValue={funding.aiCurrentTotal} initialTargetId={settings.targetId} portfolio="Crypto"
        onClose={() => setSettings(null)} onApply={(share, edits) => setAllocationPlan(share, edits, settingsTargets)} />}
    </div>
  );
}
