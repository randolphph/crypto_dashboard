import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ManualExchangeCost { asset: string; averagePriceUsd: number }
export const exchangeManualCostKey = (wallet: string | null, id: string) => JSON.stringify([wallet?.toLowerCase() ?? 'local', id]);
export const useManualExchangeCostStore = create<{
  costs: Record<string, ManualExchangeCost>;
  setCost: (key: string, cost: ManualExchangeCost) => void;
  removeCost: (key: string) => void;
}>()(persist(set => ({
  costs: {},
  setCost: (key, cost) => {
    if (!cost.asset || !Number.isFinite(cost.averagePriceUsd) || cost.averagePriceUsd < 0) throw new Error('请输入不小于 0 的有效成本价');
    set(state => ({ costs: { ...state.costs, [key]: cost } }));
  },
  removeCost: key => set(state => ({ costs: Object.fromEntries(Object.entries(state.costs).filter(([id]) => id !== key)) })),
}), { name: 'crypto-dashboard-manual-exchange-costs', version: 1 }));
