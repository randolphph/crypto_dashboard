import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { parseBenchmarkWeights, type BenchmarkWeights } from '@/lib/portfolio/benchmark';

interface PortfolioBenchmarkState {
  weights: BenchmarkWeights | null;
  setWeights: (weights: BenchmarkWeights | null) => void;
}

export const usePortfolioBenchmarkStore = create<PortfolioBenchmarkState>()(
  persist(
    (set) => ({
      weights: null,
      setWeights: (weights) => set({ weights: parseBenchmarkWeights(weights) }),
    }),
    {
      name: 'crypto-dashboard-portfolio-benchmark',
      partialize: ({ weights }) => ({ weights }),
      merge: (saved, current) => ({
        ...current,
        weights: parseBenchmarkWeights((saved as Partial<PortfolioBenchmarkState> | undefined)?.weights),
      }),
    },
  ),
);
