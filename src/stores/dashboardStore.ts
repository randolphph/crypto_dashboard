import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { SnapshotPayload } from '@/types/snapshot';

interface DashboardState {
  aiHoldingsView: 'chart' | 'table';
  setAiHoldingsView: (view: 'chart' | 'table') => void;
  cryptoHoldingsView: 'chart' | 'table';
  setCryptoHoldingsView: (view: 'chart' | 'table') => void;
  refreshInterval: number;
  setRefreshInterval: (interval: number) => void;
  // Timestamp (ms since epoch) of the last refresh. Stored as a number so
  // the UI can render it as relative time ("2 分钟前") and disambiguate
  // across midnight rollovers, instead of the stale "14:23" string format.
  lastRefreshed: number | null;
  setLastRefreshed: (timestamp: number) => void;
  // Latest fully-built snapshot payload published by Dashboard. Not persisted
  // — it's derived from live API data and gets re-published each refresh.
  // Lets the settings panel's "manual snapshot" button reach a fresh payload
  // even though it lives on a different route from Dashboard.
  latestSnapshotPayload: SnapshotPayload | null;
  latestSnapshotHasWarnings: boolean;
  setLatestSnapshotPayload: (p: SnapshotPayload | null, hasWarnings?: boolean) => void;
}

export const useDashboardStore = create<DashboardState>()(
  persist(
    (set) => ({
      aiHoldingsView: 'chart',
      setAiHoldingsView: (view) => set({ aiHoldingsView: view }),
      cryptoHoldingsView: 'table',
      setCryptoHoldingsView: (view) => set({ cryptoHoldingsView: view }),
      refreshInterval: 60,
      setRefreshInterval: (interval) => set({ refreshInterval: interval }),
      lastRefreshed: null,
      setLastRefreshed: (timestamp) => set({ lastRefreshed: timestamp }),
      latestSnapshotPayload: null,
      latestSnapshotHasWarnings: false,
      setLatestSnapshotPayload: (p, hasWarnings = false) => set({
        latestSnapshotPayload: p,
        latestSnapshotHasWarnings: p !== null && hasWarnings,
      }),
    }),
    {
      name: 'crypto-dashboard-settings',
      version: 1,
      migrate: (state) => state as DashboardState,
      partialize: (state) => ({
        refreshInterval: state.refreshInterval,
        aiHoldingsView: state.aiHoldingsView,
        cryptoHoldingsView: state.cryptoHoldingsView,
      }),
    }
  )
);
