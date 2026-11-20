'use client';

import { useState, useEffect, useRef } from 'react';
import { Plus, Bitcoin, LineChart, Banknote } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { PortfolioSummary } from './PortfolioSummary';
import { ExchangeSection } from './ExchangeSection';
import { DeribitSection } from './DeribitSection';
import { OnchainSection } from './OnchainSection';
import { StockSection } from './StockSection';
import { GoldSection } from './GoldSection';
import { GoldBarsIcon } from './GoldBarsIcon';
import { CashSection } from './CashSection';
import { WalletManager } from '@/components/settings/WalletManager';
import { StockPositionsManager } from '@/components/settings/StockPositionsManager';
import { CashBalancesManager } from '@/components/settings/CashBalancesManager';
import { BankAccountsManager } from '@/components/settings/BankAccountsManager';
import { LiabilitiesManager } from '@/components/settings/LiabilitiesManager';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useExchangeData } from '@/hooks/useExchangeData';
import { useOnchainData } from '@/hooks/useOnchainData';
import { useStockData } from '@/hooks/useStockData';
import { useLiabilityStore } from '@/stores/liabilityStore';
import { combineAShareLiabilities, portfolioNetValue, valueLiabilities } from '@/lib/portfolio/liabilities';
import { useSnapshotPersist } from '@/hooks/useSnapshotPersist';
import { buildSnapshot } from '@/lib/portfolio/snapshot';
import { useVaultStore } from '@/stores/vaultStore';
import { useCustomAssetStore } from '@/stores/customAssetStore';
import { useGoldQuote } from '@/hooks/useGoldQuote';
import { useGoldStore } from '@/stores/goldStore';
import { valueGoldHoldings } from '@/lib/portfolio/gold';
import { useBankAccountStore } from '@/stores/bankAccountStore';
import { useWalletStore } from '@/stores/walletStore';
import { useFx } from '@/hooks/useFx';
import { usePortfolioHistoryStore } from '@/stores/portfolioHistoryStore';
import { useDashboardStore } from '@/stores/dashboardStore';
import { useRecordAllocationHistory } from '@/hooks/useAllocationHistory';
import { BROKER_LABEL, type StockBroker } from '@/types/stocks';
import {
  classifyBinance,
  classifyOkx,
  classifyDeribit,
  classifyOnchain,
} from '@/lib/portfolio/category';
import { aggregateAssetCategories, buildClassificationAssets } from '@/lib/portfolio/assetCategories';
import { useAssetCategoryStore } from '@/stores/assetCategoryStore';
import { cn } from '@/lib/utils';
import { hasOnchainWarning, isSuccessfulWallet, ONCHAIN_BROWSER_RETENTION_MS, ONCHAIN_WARNING_MS } from '@/lib/onchain/cachePolicy';
import { assessHistoryRecording, shouldRecordHistory, type HistorySource } from '@/lib/portfolio/history';

type AddDialog = 'wallet' | 'stock-position' | 'stock-cash' | 'bank-account' | 'a-share-liability';
const STOCK_TAB_IDS = ['ths', 'longport', 'ibkr'] as const;
type StockTabId = (typeof STOCK_TAB_IDS)[number];
function isStockTab(id: string): id is StockTabId {
  return (STOCK_TAB_IDS as readonly string[]).includes(id);
}

// Icon colors match the CATEGORY_COLORS palette in PortfolioSummary so the
// tab markers, category pie, and breakdown strip all read as the same hue.
const tabGroups = [
  {
    id: 'crypto',
    label: '加密',
    Icon: Bitcoin,
    iconClass: 'text-warning classic:text-amber-500',
    tabs: [
      { id: 'exchanges', label: '交易所' },
      { id: 'deribit', label: '期权 (Deribit)' },
      { id: 'onchain', label: '链上钱包' },
    ],
  },
  {
    id: 'stocks',
    label: '股票',
    Icon: LineChart,
    iconClass: 'text-primary classic:text-blue-500',
    tabs: [
      { id: 'ths', label: 'A股' },
      { id: 'longport', label: '长桥' },
      { id: 'ibkr', label: 'IBKR' },
    ],
  },
  {
    id: 'cash',
    label: '现金',
    Icon: Banknote,
    iconClass: 'text-positive classic:text-emerald-500',
    tabs: [{ id: 'bank', label: '银行' }],
  },
  { id: 'physical', label: '实物资产', Icon: GoldBarsIcon, iconClass: 'text-warning classic:text-yellow-600', tabs: [{ id: 'gold', label: '黄金' }] },
] as const;

type TabId =
  | (typeof tabGroups)[number]['tabs'][number]['id'];

export function Dashboard() {
  const [activeTab, setActiveTab] = useState<TabId>('exchanges');
  const tabContentRef = useRef<HTMLDivElement>(null);
  const [tabMinHeight, setTabMinHeight] = useState(0);
  const selectTab = (tab: TabId) => {
    if (tab === activeTab) return;
    // A shorter panel (including a lazy chart's loading state) must not
    // shorten the document past the current viewport and clamp scrollY.
    const top = tabContentRef.current?.getBoundingClientRect().top;
    setTabMinHeight(top === undefined ? 0 : Math.max(0, window.innerHeight - top));
    setActiveTab(tab);
  };
  const [addDialog, setAddDialog] = useState<AddDialog | null>(null);
  const queryClient = useQueryClient();

  const binance = useExchangeData('binance');
  const okx = useExchangeData('okx');
  const deribit = useExchangeData('deribit');
  const onchain = useOnchainData();
  const stocks = useStockData();
  const customAssets = useCustomAssetStore((s) => s.assets);
  const goldHoldings = useGoldStore(s => s.holdings);
  const goldQuote = useGoldQuote(goldHoldings.length > 0 || activeTab === 'gold');
  const categoryConfig = useAssetCategoryStore();
  const liabilities = useLiabilityStore((s) => s.liabilities);
  const bankAccounts = useBankAccountStore((s) => s.accounts);
  const walletConfigs = useWalletStore((s) => s.wallets);
  const fxQuery = useFx();
  const addSnapshot = usePortfolioHistoryStore((s) => s.addSnapshot);
  const setLastRefreshed = useDashboardStore((s) => s.setLastRefreshed);

  const bankNeedsFx = bankAccounts.some((a) => a.currency !== 'USD');
  const liabilityNeedsFx = liabilities.some((row) => row.currency !== 'USD' && row.amount > 0);
  const isFxValid = (value: { cnyUsd: number; hkdUsd: number; krwUsd: number } | undefined) =>
    !!value && value.cnyUsd > 0 && value.hkdUsd > 0 && value.krwUsd > 0;
  const stocksFx = isFxValid(stocks.data?.fx) ? stocks.data?.fx : undefined;
  const fx = stocksFx ?? (isFxValid(fxQuery.data) ? fxQuery.data : undefined);
  const goldValuation = valueGoldHoldings(goldHoldings, fx, goldQuote.data);

  const isLoading =
    binance.isLoading ||
    okx.isLoading ||
    deribit.isLoading ||
    onchain.isLoading ||
    stocks.isLoading ||
    ((bankNeedsFx || liabilityNeedsFx) && !fx && fxQuery.isLoading) ||
    (goldHoldings.length > 0 && !goldValuation.complete && (goldQuote.isLoading || fxQuery.isLoading));

  const hasError =
    binance.isError ||
    okx.isError ||
    deribit.isError ||
    onchain.isError ||
    stocks.isError ||
    binance.error != null ||
    okx.error != null ||
    deribit.error != null ||
    onchain.error != null ||
    stocks.error != null ||
    binance.data?.error != null ||
    okx.data?.error != null ||
    deribit.data?.error != null ||
    ((bankNeedsFx || liabilityNeedsFx) && !fx && !fxQuery.isLoading) ||
    (goldHoldings.length > 0 && !goldValuation.complete);

  const hasDataQualityIssue =
    binance.data?.dataQuality?.complete === false ||
    okx.data?.dataQuality?.complete === false ||
    deribit.data?.dataQuality?.complete === false ||
    (Array.isArray(onchain.data) &&
      onchain.data.some(
        (wallet) => hasOnchainWarning(wallet)
      )) ||
    stocks.data?.dataQuality?.complete === false;

  const brokerById = (b: StockBroker) =>
    stocks.data?.brokers.find((x) => x.broker === b);

  // FX for bank cash. Prefer the rates that came with /api/stocks (always
  // present alongside stocks data); fall back to the standalone /api/fx
  // query so the bank cash USD value still works even when no broker is
  // configured.
  const bankCashUsd = (currency: string, amount: number): number => {
    if (!fx) return currency === 'USD' ? amount : 0;
    if (currency === 'USD') return amount;
    if (currency === 'CNY') return amount * fx.cnyUsd;
    if (currency === 'HKD') return amount * fx.hkdUsd;
    if (currency === 'KRW') return amount * fx.krwUsd;
    return 0;
  };
  const bankCashValue = bankAccounts.reduce(
    (s, a) => s + bankCashUsd(a.currency, a.amount),
    0
  );

  const stockBreakdown = (['ths', 'longport', 'ibkr'] as StockBroker[])
    .map((b) => {
      const d = brokerById(b);
      if (!d || d.totalUsdValue === 0) return null;
      return { label: BROKER_LABEL[b], value: d.totalUsdValue, isLoading: stocks.isFetching };
    })
    .filter((x): x is { label: string; value: number; isLoading: boolean } => !!x);

  const breakdown = [
    binance.data?.configured !== false && { label: 'Binance', value: binance.data?.totalUsdValue ?? 0, isLoading: binance.isFetching },
    okx.data?.configured !== false && { label: 'OKX', value: okx.data?.totalUsdValue ?? 0, isLoading: okx.isFetching },
    deribit.data?.configured !== false && { label: 'Deribit', value: deribit.data?.totalUsdValue ?? 0, isLoading: deribit.isFetching },
    {
      label: '链上',
      isLoading: onchain.isLoading,
      value:
        onchain.data?.reduce(
          (sum: number, w: { totalUsdValue: number }) => sum + w.totalUsdValue,
          0
        ) ?? 0,
    },
    ...stockBreakdown,
    (bankCashValue > 0 || (bankNeedsFx && !fx && fxQuery.isFetching)) && {
      label: '银行', value: bankCashValue, isLoading: bankNeedsFx && !fx && fxQuery.isFetching,
    },
    ...customAssets.map((a) => ({ label: a.name, value: a.value })),
    goldHoldings.length > 0 && { label: '黄金', value: goldValuation.totalUsd ?? NaN, isLoading: !goldValuation.complete && (goldQuote.isLoading || fxQuery.isLoading) },
  ].filter((item): item is { label: string; value: number; isLoading?: boolean } => !!item);

  // Category-level rollup: the high-level "where are my eggs" view. We can't
  // just sum each exchange's totalUsdValue under "加密" because stablecoins
  // sitting in spot wallets are conceptually cash. classify* functions split
  // each source into (cash, crypto) based on account type — USDT in Spot is
  // cash, USDT used as futures margin is exposure.
  const binCat = classifyBinance(binance.data);
  const okxCat = classifyOkx(okx.data);
  const derCat = classifyDeribit(deribit.data);
  const onCat = classifyOnchain(onchain.data);

  const stockBrokers = stocks.data?.brokers ?? [];
  const stocksValue = stockBrokers.reduce((s, b) => s + b.positionsUsdValue, 0) + (binCat.stocks ?? 0) + (okxCat.stocks ?? 0) + (onCat.stocks ?? 0);
  const stockCashValue = stockBrokers.reduce((s, b) => s + b.cashUsdValue, 0);

  const cryptoValue =
    binCat.crypto + okxCat.crypto + derCat.crypto + onCat.crypto;
  const cashValue =
    binCat.cash + okxCat.cash + onCat.cash + stockCashValue + bankCashValue;
  const otherValue = customAssets.reduce((s, a) => s + a.value, 0) + (goldValuation.totalUsd ?? NaN);

  const classificationAssets = buildClassificationAssets({
    binance: binance.data, okx: okx.data, deribit: deribit.data, onchain: onchain.data, stocks: stocks.data,
    banks: bankAccounts.map((account) => ({ ...account, valueUsd: bankCashUsd(account.currency, account.amount) })),
    customAssets,
    gold: goldValuation.items,
  });
  const categoryBreakdown = goldValuation.complete ? aggregateAssetCategories(classificationAssets, categoryConfig).filter((item) => item.value !== 0) : [];

  const assetsValue = breakdown.reduce((sum, item) => sum + item.value, 0);
  const liabilityValuation = valueLiabilities(liabilities, fx);
  const accountBreakdown = combineAShareLiabilities(breakdown, BROKER_LABEL.ths, liabilityValuation.totalUsd);
  const totalValue = accountBreakdown.reduce((sum, item) => sum + item.value, 0);
  const aShareAssetsValue = brokerById('ths')?.totalUsdValue ?? 0;
  const aShareNetValue = portfolioNetValue(aShareAssetsValue, liabilityValuation.totalUsd);

  // Track custom assets changes: when they change, refresh API data + record snapshot
  const prevCustomAssetsRef = useRef(customAssets);
  useEffect(() => {
    const prev = prevCustomAssetsRef.current;
    prevCustomAssetsRef.current = customAssets;

    // Skip on initial mount
    if (prev === customAssets) return;

    const prevTotal = prev.reduce((s, a) => s + a.value, 0);
    const currTotal = customAssets.reduce((s, a) => s + a.value, 0);
    if (prevTotal !== currTotal) {
      queryClient.invalidateQueries();
      setLastRefreshed(Date.now());
    }
  }, [customAssets, queryClient, setLastRefreshed]);

  const historySources: HistorySource[] = [
    ...([{ label: 'Binance', query: binance }, { label: 'OKX', query: okx }, { label: 'Deribit', query: deribit }]).map(({ label, query }) => ({
      label,
      required: query.data?.configured !== false,
      value: query.data?.totalUsdValue,
      usable: !query.data?.error,
      loading: query.isLoading,
      error: query.error?.message ?? query.data?.error,
      dataQuality: query.data?.dataQuality,
    })),
    ...walletConfigs.map((config) => {
      const wallet = onchain.data?.find((item) => item.walletId === config.id);
      return {
        label: `链上 ${config.name}`,
        required: true,
        value: wallet?.totalUsdValue,
        usable: !!wallet && isSuccessfulWallet(wallet) && (!wallet.dataUpdatedAt || Date.now() - wallet.dataUpdatedAt < ONCHAIN_BROWSER_RETENTION_MS),
        loading: onchain.isLoading,
        error: wallet?.error ?? onchain.error?.message ?? (wallet?.dataUpdatedAt && Date.now() - wallet.dataUpdatedAt >= ONCHAIN_BROWSER_RETENTION_MS ? '缓存已超出可用期限' : undefined),
        dataQuality: wallet?.dataQuality,
        warnings: [
          ...(wallet?.cache?.refreshError ? [wallet.cache.refreshError] : []),
          ...(wallet?.dataUpdatedAt && Date.now() - wallet.dataUpdatedAt > ONCHAIN_WARNING_MS ? ['估值来自超过 1 小时的缓存'] : []),
        ],
      };
    }),
    {
      label: '股票与券商现金',
      required: stocks.required,
      value: stocks.data ? stocks.data.brokers.reduce((sum, broker) => sum + broker.totalUsdValue, 0) : undefined,
      loading: stocks.isLoading,
      error: stocks.error?.message,
      dataQuality: stocks.data?.dataQuality,
    },
    { label: '银行汇率', required: bankNeedsFx, value: fx ? bankCashValue : undefined, loading: !fx && fxQuery.isLoading },
    { label: '黄金', required: goldHoldings.length > 0, value: goldValuation.totalUsd ?? undefined, loading: !goldValuation.complete && (goldQuote.isLoading || fxQuery.isLoading), warnings: [...(goldValuation.priceStatus === 'stale' ? [goldQuote.data?.source === 'sge-daily' ? '使用国内最近收盘价，请留意行情日期' : '使用国内最近成交价，请留意行情时间'] : []), ...(!goldValuation.costComplete ? ['买入成本缺少汇率，盈亏暂不可用'] : [])], error: goldQuote.error?.message ?? (goldValuation.complete ? undefined : '黄金行情或持仓数据不可用') },
    { label: '负债', required: liabilities.length > 0, value: liabilityValuation.totalUsd, loading: liabilityNeedsFx && !fx && fxQuery.isLoading, error: liabilityValuation.complete ? undefined : '汇率不可用，无法换算负债' },
  ];
  const historyRecording = assessHistoryRecording({ totalValue, sources: historySources });
  const historyWarnings = JSON.stringify(historyRecording.warnings);
  const historyStatus = historyRecording.status;
  const valuationUpdatedAt = Math.max(binance.dataUpdatedAt, okx.dataUpdatedAt, deribit.dataUpdatedAt, onchain.dataUpdatedAt, stocks.dataUpdatedAt, fxQuery.dataUpdatedAt, goldQuote.dataUpdatedAt);
  useEffect(() => {
    if (historyStatus !== 'ready' && historyStatus !== 'estimated') return;
    const next = historyStatus === 'estimated'
      ? { value: totalValue, quality: 'estimated' as const, warnings: JSON.parse(historyWarnings) as string[] }
      : { value: totalValue };
    const previous = usePortfolioHistoryStore.getState().snapshots.at(-1);
    if (shouldRecordHistory(previous, next, Date.now())) {
      addSnapshot(totalValue, historyStatus === 'estimated' ? { quality: 'estimated', warnings: next.warnings } : undefined);
    }
  }, [historyStatus, historyWarnings, totalValue, valuationUpdatedAt, addSnapshot]);

  // Push a detailed per-position snapshot to the home-server backend for
  // later AI analysis. Backend partitions all rows by `wallet`, so the same
  // dashboard run from prod vs local dev (different wallets) won't collide.
  // No wallet → no push (e.g., still on the unlock screen).
  const walletAddress = useVaultStore((s) => s.address);
  useRecordAllocationHistory({ wallet: walletAddress, categories: categoryBreakdown, status: historyStatus, sourceVersion: valuationUpdatedAt });
  const snapshotPayloadReady =
    !isLoading &&
    Number.isFinite(totalValue) &&
    !!walletAddress;
  // Valid domestic closing/cached prices remain recordable with their original
  // source, timestamp and stale status carried in every gold holding.
  const snapshotHasWarnings = hasError || hasDataQualityIssue || (goldHoldings.length > 0 && (goldValuation.priceStatus !== 'live' || goldQuote.isError));
  const snapshotReady = snapshotPayloadReady && !hasError && !hasDataQualityIssue;
  const snapshotPayload =
    snapshotPayloadReady && walletAddress
      ? buildSnapshot({
          wallet: walletAddress,
          binance: binance.data,
          okx: okx.data,
          deribit: deribit.data,
          onchain: onchain.data,
          stocks: stocks.data,
          assetAllocation: categoryBreakdown.map(({ id, label, value }) => ({ id, label, value })),
          liabilities: liabilityValuation.items,
          gold: goldValuation.items.filter((h): h is typeof h & { valueUsd: number } => h.valueUsd !== null),
          banks: bankAccounts.map((a) => ({
            bank: a.bank,
            currency: a.currency,
            amount: a.amount,
            valueUsd: bankCashUsd(a.currency, a.amount),
            note: a.note,
          })),
          portfolio: {
            totalUsd: totalValue,
            assetsUsd: assetsValue,
            liabilitiesUsd: liabilityValuation.totalUsd,
            cryptoUsd: cryptoValue,
            stocksUsd: stocksValue,
            cashUsd: cashValue,
            otherUsd: otherValue,
            deribitTotalUsd: deribit.data?.totalUsdValue,
            fxCnyUsd: fx?.cnyUsd,
            fxHkdUsd: fx?.hkdUsd,
            fxKrwUsd: fx?.krwUsd,
          },
        })
      : null;
  useSnapshotPersist(snapshotPayload, { enabled: snapshotReady });

  // Mirror the latest payload into dashboardStore so the manual-snapshot
  // button on the settings page can reach it without re-fetching everything.
  const setLatestSnapshotPayload = useDashboardStore(
    (s) => s.setLatestSnapshotPayload
  );
  useEffect(() => {
    setLatestSnapshotPayload(snapshotPayload, snapshotHasWarnings);
  }, [snapshotPayload, snapshotHasWarnings, setLatestSnapshotPayload]);

  return (
    <div className="space-y-6">
      <PortfolioSummary
        totalValue={totalValue}
        assetsValue={assetsValue}
        liabilitiesValue={liabilityValuation.totalUsd}
        breakdown={accountBreakdown}
        categoryBreakdown={categoryBreakdown}
        classificationAssets={classificationAssets}
        isLoading={isLoading}
        historyRecording={historyRecording}
      />

      {/* Tabs grouped by asset category. Mobile keeps everything on one
          scrollable row; on wider screens a subtle group label is shown above
          each chunk and a vertical separator divides 加密 from 股票. */}
      <div className="border-b">
        <div className="flex items-end justify-between gap-3">
          <div className="flex items-end gap-3 overflow-x-auto">
            {tabGroups.map((group, gi) => (
              <div key={group.id} className="flex items-end">
                {gi > 0 && (
                  <div className="mb-2 mr-3 hidden h-5 w-px bg-border md:block" />
                )}
                <div className="flex flex-col">
                  <span className="hidden items-center gap-1 px-4 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground md:inline-flex classic:text-muted-foreground/70">
                    {group.label}
                    <group.Icon className={cn('h-5 w-5', group.iconClass)} />
                  </span>
                  <div className="flex gap-1">
                    {group.tabs.map((tab) => (
                      <button
                        key={tab.id}
                        onClick={() => selectTab(tab.id)}
                        className={cn(
                          'whitespace-nowrap px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px',
                          activeTab === tab.id
                            ? 'border-primary text-foreground'
                            : 'border-transparent text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Tab-context action: lets the user add the entity that lives in
              this tab without bouncing to Settings. Crypto exchanges + Deribit
              are API-driven so they have no manual-add affordance here. */}
          <div className="mb-1 flex shrink-0 items-center gap-1.5">
            {activeTab === 'onchain' && (
              <AddButton onClick={() => setAddDialog('wallet')} label="添加钱包" />
            )}
            {isStockTab(activeTab) && (
              <>
                <AddButton
                  onClick={() => setAddDialog('stock-position')}
                  label="编辑持仓"
                />
                <AddButton
                  onClick={() => setAddDialog('stock-cash')}
                  label="编辑现金"
                />
                {activeTab === 'ths' && <AddButton onClick={() => setAddDialog('a-share-liability')} label={liabilities.length ? '管理负债' : '添加负债'} />}
              </>
            )}
            {activeTab === 'bank' && (
              <AddButton
                onClick={() => setAddDialog('bank-account')}
                label="添加银行"
              />
            )}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <div ref={tabContentRef} data-dashboard-tab-content style={{ minHeight: tabMinHeight }}>
        {activeTab === 'exchanges' && (
          <ExchangeSection binance={binance} okx={okx} />
        )}
        {activeTab === 'deribit' && (
          <DeribitSection
            data={deribit.data}
            isLoading={deribit.isLoading}
            error={deribit.error as Error | null}
          />
        )}
        {activeTab === 'onchain' && (
          <OnchainSection
            wallets={onchain.data ?? []}
            isLoading={onchain.isLoading}
            error={onchain.error as Error | null}
            isRefreshing={onchain.isFetching}
            onRefresh={() => { void onchain.refreshNow(); }}
          />
        )}
        {(activeTab === 'ths' ||
          activeTab === 'longport' ||
          activeTab === 'ibkr') && (
          <StockSection
            broker={activeTab}
            data={brokerById(activeTab)}
            fx={fx ?? stocks.data?.fx}
            isLoading={stocks.isLoading}
            error={stocks.error as Error | null}
            aShareBalance={activeTab === 'ths' ? { assetsValue: aShareAssetsValue, liabilitiesValue: liabilityValuation.totalUsd, netValue: aShareNetValue, liabilities: liabilityValuation.items } : undefined}
          />
        )}
        {activeTab === 'bank' && <CashSection />}
        {activeTab === 'gold' && <GoldSection fx={fx} quote={goldQuote.data} quoteError={goldQuote.error?.message} quoteLoading={goldQuote.isLoading} />}
      </div>

      <Dialog
        open={addDialog !== null}
        onOpenChange={(open) => {
          if (!open) setAddDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          {addDialog === 'a-share-liability' && <><DialogHeader><DialogTitle>A 股负债</DialogTitle></DialogHeader><LiabilitiesManager /></>}
          {addDialog === 'wallet' && (
            <>
              <DialogHeader>
                <DialogTitle>添加链上钱包</DialogTitle>
              </DialogHeader>
              <WalletManager embedded autoOpenForm />
            </>
          )}
          {addDialog === 'stock-position' && (
            <>
              <DialogHeader>
                <DialogTitle>
                  添加股票持仓 · {isStockTab(activeTab) ? BROKER_LABEL[activeTab] : ''}
                </DialogTitle>
              </DialogHeader>
              <StockPositionsManager
                embedded
                autoOpenForm
                initialBroker={isStockTab(activeTab) ? activeTab : 'ths'}
                livePositions={stocks.data?.brokers.flatMap(b => b.positions)}
              />
            </>
          )}
          {addDialog === 'stock-cash' && (
            <>
              <DialogHeader>
                <DialogTitle>
                  添加券商现金 · {isStockTab(activeTab) ? BROKER_LABEL[activeTab] : ''}
                </DialogTitle>
              </DialogHeader>
              <CashBalancesManager
                embedded
                autoOpenForm
                initialBroker={isStockTab(activeTab) ? activeTab : 'ths'}
              />
            </>
          )}
          {addDialog === 'bank-account' && (
            <>
              <DialogHeader>
                <DialogTitle>添加银行账户</DialogTitle>
              </DialogHeader>
              <BankAccountsManager embedded autoOpenForm />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AddButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      onClick={onClick}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
    >
      <Plus className="h-3.5 w-3.5" />
      {label}
    </button>
  );
}
