import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { assertPositionBudget } from '@/lib/accumulation/positionLimit';
import type { AllocationTarget } from '@/lib/accumulation/derive';
import { DEFAULT_MSTR_BETA } from '@/lib/accumulation/calculatePortfolioExposure';

type CryptoLimit = AllocationTarget & { positionLimitShare: number };
export type MstrBetaMode = 'off' | 'default' | 'custom';

interface CryptoAllocationState {
  targetPortfolioShare: number;
  limits: CryptoLimit[];
  betaMode: MstrBetaMode;
  customBeta: number;
  setBetaMode: (mode: MstrBetaMode) => void;
  setCustomBeta: (beta: number) => void;
  setAllocationPlan: (share: number, limits: Record<string, number | undefined>, targets: AllocationTarget[]) => void;
}

export const useCryptoAllocationStore = create<CryptoAllocationState>()(persist(
  set => ({
    targetPortfolioShare: 0,
    limits: [],
    betaMode: 'default',
    customBeta: DEFAULT_MSTR_BETA,
    setBetaMode: betaMode => set({ betaMode }),
    setCustomBeta: customBeta => {
      if (Number.isFinite(customBeta) && customBeta >= 0) set({ customBeta });
    },
    setAllocationPlan: (share, edits, targets) => set(state => {
      // Keep limits for sold or temporarily unavailable holdings editable.
      const byId = new Map(state.limits.map(target => [target.id, target]));
      for (const target of targets) {
        if (!Object.hasOwn(edits, target.id)) continue;
        const positionLimitShare = edits[target.id];
        if (positionLimitShare === undefined) byId.delete(target.id);
        else byId.set(target.id, { ...target, positionLimitShare });
      }
      const limits = [...byId.values()];
      assertPositionBudget(limits, share, undefined, 'Crypto');
      return { targetPortfolioShare: share, limits };
    }),
  }),
  { name: 'crypto-dashboard-crypto-allocation', version: 1, partialize: ({ targetPortfolioShare, limits, betaMode, customBeta }) => ({ targetPortfolioShare, limits, betaMode, customBeta }) }
));
