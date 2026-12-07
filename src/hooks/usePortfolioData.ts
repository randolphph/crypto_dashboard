import { useMemo } from 'react';
import { useBankAccountStore } from '@/stores/bankAccountStore';
import { useCustomAssetStore } from '@/stores/customAssetStore';
import { useGoldStore } from '@/stores/goldStore';
import { valueGoldHoldings } from '@/lib/portfolio/gold';
import { BROKER_LABEL, type FxRates, type StockCurrency } from '@/types/stocks';
import { useExchangeData } from './useExchangeData';
import { useOnchainData } from './useOnchainData';
import { useStockData } from './useStockData';
import { useFx } from './useFx';
import { useGoldQuote } from './useGoldQuote';

function hasFx(value?: FxRates): value is FxRates {
  return !!value && value.cnyUsd > 0 && value.hkdUsd > 0 && value.krwUsd > 0;
}

function fromBankCurrency(currency: StockCurrency, amount: number, fx?: FxRates) {
  if (currency === 'USD') return amount;
  return amount * ((currency === 'CNY' ? fx?.cnyUsd : currency === 'HKD' ? fx?.hkdUsd : fx?.krwUsd) ?? 0);
}

export function usePortfolioData(showGoldQuote = false) {
  const binance = useExchangeData('binance');
  const okx = useExchangeData('okx');
  const deribit = useExchangeData('deribit');
  const onchain = useOnchainData();
  const stocks = useStockData(true);
  const fxQuery = useFx();
  const bankAccounts = useBankAccountStore(s => s.accounts);
  const customAssets = useCustomAssetStore(s => s.assets);
  const goldHoldings = useGoldStore(s => s.holdings);
  const goldQuote = useGoldQuote(goldHoldings.length > 0 || showGoldQuote);
  const fx = hasFx(stocks.data?.fx) ? stocks.data.fx : hasFx(fxQuery.data) ? fxQuery.data : undefined;
  const goldValuation = useMemo(() => valueGoldHoldings(goldHoldings, fx, goldQuote.data), [goldHoldings, fx, goldQuote.data]);
  const banks = useMemo(() => bankAccounts.map(account => ({ ...account, valueUsd: fromBankCurrency(account.currency, account.amount, fx) })), [bankAccounts, fx]);
  const bankCashValue = banks.reduce((sum, bank) => sum + bank.valueUsd, 0);
  const bankNeedsFx = banks.some(bank => bank.currency !== 'USD');
  const brokers = stocks.data?.brokers ?? [];
  const availableAmmo = bankCashValue + brokers.reduce((sum, broker) => sum + broker.cashUsdValue, 0);
  const classificationInput = useMemo(() => ({
    binance: binance.data, okx: okx.data, deribit: deribit.data, onchain: onchain.data, stocks: stocks.data,
    banks, customAssets, gold: goldValuation.items,
  }), [binance.data, okx.data, deribit.data, onchain.data, stocks.data, banks, customAssets, goldValuation.items]);
  const breakdown = [
    binance.data?.configured !== false && { label: 'Binance', value: binance.data?.totalUsdValue ?? 0, isLoading: binance.isFetching },
    okx.data?.configured !== false && { label: 'OKX', value: okx.data?.totalUsdValue ?? 0, isLoading: okx.isFetching },
    deribit.data?.configured !== false && { label: 'Deribit', value: deribit.data?.totalUsdValue ?? 0, isLoading: deribit.isFetching },
    { label: '链上', value: onchain.data?.reduce((sum, wallet) => sum + wallet.totalUsdValue, 0) ?? 0, isLoading: onchain.isLoading },
    ...brokers.filter(broker => broker.totalUsdValue !== 0).map(broker => ({
      label: BROKER_LABEL[broker.broker], value: broker.totalUsdValue, isLoading: stocks.isFetching,
    })),
    (bankCashValue > 0 || (bankNeedsFx && !fx && fxQuery.isFetching)) && {
      label: '银行', value: bankCashValue, isLoading: bankNeedsFx && !fx && fxQuery.isFetching,
    },
    ...customAssets.map(asset => ({ label: asset.name, value: asset.value })),
    goldHoldings.length > 0 && {
      label: '黄金', value: goldValuation.totalUsd ?? NaN, isLoading: !goldValuation.complete && (goldQuote.isLoading || fxQuery.isLoading),
    },
  ].filter((item): item is { label: string; value: number; isLoading?: boolean } => !!item);
  const totalPortfolioUsd = breakdown.reduce((sum, item) => sum + item.value, 0);
  return {
    binance, okx, deribit, onchain, stocks, fx, fxQuery, customAssets, goldHoldings, goldValuation, goldQuote,
    banks, bankCashValue, bankNeedsFx, classificationInput, breakdown, totalPortfolioUsd, availableAmmo,
  };
}
