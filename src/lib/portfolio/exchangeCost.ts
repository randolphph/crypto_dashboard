import Decimal from 'decimal.js';
import type { AssetBalance } from '@/types/common';
import type { AcquisitionCost } from './acquisitionCost';
import { quantitiesMatch, SPOT_ACCOUNTS, USD_QUOTES, validAcquisitionCost } from './acquisitionCost';
import { balanceCategoryKey } from './assetCategories';
import type { ManualExchangeCost } from '@/stores/manualExchangeCostStore';

interface CostResponse { cost?: AcquisitionCost; reason?: string }
export interface ExchangeBalances { configured?: boolean; balances?: AssetBalance[]; accounts?: { label: string; balances: AssetBalance[]; error?: string }[] }
export function attachExchangeCosts<T extends ExchangeBalances>(data: T, source: 'okx' | 'binance', wallet: string | null, manual: Record<string, ManualExchangeCost>, automatic: ReadonlyMap<string, CostResponse> = new Map()): T {
  const annotate = (balances: AssetBalance[], account = '') => balances.map(balance => {
    if (source === 'binance' && !SPOT_ACCOUNTS.has(account)) return balance;
    const key = JSON.stringify([wallet?.toLowerCase() ?? 'local', balanceCategoryKey(source === 'okx' ? { source } : { source, account }, balance)]);
    const saved = manual[key];
    let cost = balance.acquisitionCost;
    let reason: string | undefined;
    if (source === 'binance') {
      const response = automatic.get(balance.asset), total = totals.get(balance.asset);
      // The estimate is for all spot-like accounts together. Allocate its
      // unit basis across those accounts, never onto futures collateral.
      cost = response?.cost && validAcquisitionCost(response.cost) && total && quantitiesMatch(response.cost.quantity, total)
        ? { ...response.cost, quantity: balance.amount, costUsd: new Decimal(response.cost.costUsd).div(total).mul(balance.amount).toNumber() } : undefined;
      reason = response?.reason ?? (data.accounts?.some(a => SPOT_ACCOUNTS.has(a.label) && a.error) ? '现货、理财或资金账户余额不完整，暂不能核对持仓成本' : undefined);
    }
    if (saved?.asset === balance.asset && Number.isFinite(saved.averagePriceUsd) && saved.averagePriceUsd >= 0) cost = {
      source: 'manual', quantity: balance.amount, costUsd: new Decimal(balance.amount).mul(saved.averagePriceUsd).toNumber(), updatedAt: 0,
    };
    return { ...balance, acquisitionCost: cost, costUnavailableReason: cost ? undefined : reason };
  });
  const totals = new Map<string, number>();
  for (const account of data.accounts ?? []) if (SPOT_ACCOUNTS.has(account.label)) for (const balance of account.balances) totals.set(balance.asset, (totals.get(balance.asset) ?? 0) + balance.amount);
  const accounts = data.accounts?.map(account => ({ ...account, balances: annotate(account.balances, account.label) }));
  return { ...data, ...(accounts ? { accounts } : {}), ...(source === 'binance' && accounts ? { balances: accounts.flatMap(account => account.balances) } : data.balances ? { balances: annotate(data.balances) } : {}) };
}

export function selectBinanceCostAssets(data?: ExchangeBalances) {
  const totals = new Map<string, { amount: number; value: number }>();
  if (data?.configured !== false && !data?.accounts?.some(account => SPOT_ACCOUNTS.has(account.label) && account.error)) {
    for (const account of data?.accounts ?? []) if (SPOT_ACCOUNTS.has(account.label)) {
      for (const balance of account.balances) {
        if (USD_QUOTES.has(balance.asset) || balance.valuationIncomplete || balance.amount <= 0) continue;
        const previous = totals.get(balance.asset) ?? { amount: 0, value: 0 };
        totals.set(balance.asset, { amount: previous.amount + balance.amount, value: previous.value + balance.usdValue });
      }
    }
  }
  return [...totals].sort((a, b) => b[1].value - a[1].value).slice(0, 40);
}
