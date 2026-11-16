import type { ValuedGoldHolding } from '@/types/gold';

export type SnapshotSource =
  | 'binance'
  | 'okx'
  | 'deribit'
  | 'onchain'
  | 'ths'
  | 'longport'
  | 'ibkr'
  | 'bank';

export type SnapshotKind =
  | 'crypto'         // non-stable spot or stake
  | 'crypto_perp'    // futures / perp position
  | 'stock'
  | 'option'
  | 'token'          // on-chain token (incl. stables)
  | 'cash'
  | 'defi';

export interface PositionSnapshot {
  source: SnapshotSource;
  account?: string;
  symbol: string;
  assetSymbol?: string;
  quantityUnit?: 'token';
  chainId?: string;
  tokenAddress?: string;
  kind: SnapshotKind;
  market?: string;
  qty: number;
  // Explicit direction for AI consumers. Spot balances omit this (implicitly
  // long); positions with directional risk (stocks, futures, options) set it.
  side?: 'long' | 'short';
  // Cost basis / average entry from the API, or an explicitly marked manual
  // cost for a tagged stock holding. Token entry prices retain token units.
  entryPrice?: number;
  costSource?: 'manual' | 'okx' | 'binance-trades';
  costUsd?: number;
  underlyingShares?: number;
  sharesPerUnit?: number;
  priceLocal?: number;
  currency: string;
  valueLocal?: number;
  valueUsd: number;
  pnlLocal?: number;
  pnlUsd?: number;
  changePct?: number;
  // Derivatives-only metadata. Populated for options (put/call + strike +
  // expiry) and for perps (markPrice + leverage).
  optionType?: 'put' | 'call';
  strike?: number;
  expiry?: string; // ISO yyyy-mm-dd
  underlying?: string;
  markPrice?: number;
  leverage?: number;
  raw?: unknown;
}

export interface PortfolioSummarySnapshot {
  totalUsd: number;
  assetsUsd?: number;
  liabilitiesUsd?: number;
  cryptoUsd?: number;
  stocksUsd?: number;
  cashUsd?: number;
  otherUsd?: number;
  // Authoritative Deribit account equity from the API. Used by the AI export
  // because summing flattened positions over/undercounts depending on which
  // shorts are open at snapshot time.
  deribitTotalUsd?: number;
  fxCnyUsd?: number;
  fxHkdUsd?: number;
  fxKrwUsd?: number;
  raw?: unknown;
}

export interface SnapshotPayload {
  gold?: Array<ValuedGoldHolding & { valueUsd: number }>;
  assetAllocation?: Array<{ id: string; label: string; value: number }>;
  // Lowercased EVM address of the wallet that's currently unlocking the vault.
  // Backend partitions all rows by this so multiple users / envs don't mix.
  wallet: string;
  timestamp: number;
  positions: PositionSnapshot[];
  portfolio: PortfolioSummarySnapshot;
  liabilities?: Array<{ id: string; name: string; amount: number; currency: string; amountUsd?: number; broker?: 'ths' }>;
  onchainDataTimes?: Array<{ walletId: string; walletName: string; updatedAt: number }>;
}
