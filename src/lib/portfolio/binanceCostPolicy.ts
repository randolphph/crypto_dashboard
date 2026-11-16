import type { AcquisitionCost } from './acquisitionCost';
export type BinanceCostCode = 'auth' | 'signature' | 'clock' | 'rate-limit' | 'network' | 'history-pending' | 'quantity-mismatch' | 'no-trades' | 'unsupported';
export interface BinanceCostResponse {
  cost?: AcquisitionCost;
  reason?: string;
  code?: BinanceCostCode;
  diagnostics?: { pairCount: number; tradeCount: number; historyComplete: boolean };
}
const TRANSIENT = new Set<BinanceCostCode>(['auth', 'signature', 'clock', 'rate-limit', 'network', 'history-pending']);
export function binanceCostCacheMs(result?: BinanceCostResponse): number {
  // Older cached failures without a code also need to be retried promptly.
  return !result?.cost && (!result?.code || TRANSIENT.has(result.code)) ? 15_000 : 600_000;
}
export function binanceCostPollMs(result?: BinanceCostResponse): number {
  return binanceCostCacheMs(result) < 600_000 ? 60_000 : 600_000;
}
