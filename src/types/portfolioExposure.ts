export interface ExposureIdentity {
  id: string;
  account: string;
  symbol: string;
}

export interface BtcSpotPosition extends ExposureIdentity {
  kind: 'btc-spot';
  quantityBtc: number | null;
}

export interface DeribitBtcOption extends ExposureIdentity {
  kind: 'btc-option';
  /** Signed position size in units of BTC underlying. */
  sizeBtc: number | null;
  /** Per unit of BTC underlying, signed by the option type. */
  unitDelta?: number | null;
  /** Mark for one unit of underlying. Linear marks must be converted to USD. */
  markPrice: number | null;
  markCurrency: 'BTC' | 'USD';
}

export interface DeribitBtcAccount extends ExposureIdentity {
  equityBtc: number | null;
  /** Signed option marks in the BTC equity snapshot, when supplied. */
  optionsValueBtc?: number | null;
  optionsComplete: boolean;
  options: readonly DeribitBtcOption[];
}

export interface MstrStockPosition extends ExposureIdentity {
  kind: 'mstr-stock';
  shares: number | null;
  token?: { quantity: number | null; marketValueUsd: number | null };
}

export interface MstrOptionPosition extends ExposureIdentity {
  kind: 'mstr-option';
  contracts: number | null;
  /** Signed mark value of the full position, including the 100-share multiplier. */
  bookValueUsd: number | null;
  optionType?: 'call' | 'put';
  strikeUsd?: number;
  expirationAt?: number;
  unitDelta?: number | null;
}

export type ExposurePosition = BtcSpotPosition | MstrStockPosition | MstrOptionPosition;

export interface PortfolioExposureInput {
  btcPriceUsd: number | null;
  mstrPriceUsd: number | null;
  totalAssetsUsd: number | null;
  mstrBeta?: number;
  betaEnabled?: boolean;
  asOf: number;
  positions: readonly ExposurePosition[];
  deribitAccounts?: readonly DeribitBtcAccount[];
  unavailableAccounts?: readonly string[];
}

export interface ExposureAmount {
  btc: number | null;
  usd: number | null;
  /** Fraction of total portfolio assets. */
  portfolioShare: number | null;
}

export interface ExposureRow extends ExposureIdentity {
  kind: ExposurePosition['kind'] | 'btc-option';
  quantity: number | null;
  unit: 'BTC' | '张' | '股' | '枚';
  bookValueUsd: number | null;
  delta: number | null;
  deltaSource: 'spot' | 'api' | 'estimate' | 'unavailable';
  equivalentShares?: number | null;
  marketEquivalent: ExposureAmount;
  betaAdjusted: ExposureAmount;
}

export interface PortfolioExposure {
  rows: ExposureRow[];
  marketEquivalent: ExposureAmount;
  betaAdjusted: ExposureAmount;
  effectiveBeta: number;
  /** Number of visible positions with missing exposure inputs. */
  unavailablePositions: number;
  unavailableAccounts: readonly string[];
  estimatedPositions: number;
}
