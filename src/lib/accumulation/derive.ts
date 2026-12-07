import { isSectorArmed, type AccumulationTarget, type GateState } from '@/types/accumulation';
import type {
  StocksData,
  EnrichedPosition,
  StockQuote,
  StockMarket,
} from '@/types/stocks';
import type { MappedStockHolding } from '@/lib/portfolio/assetStockMapping';
import Decimal from 'decimal.js';
import { BROKER_LABEL, MARKET_CURRENCY } from '@/types/stocks';
import { formatCurrency } from '@/lib/format';
import { formatCostPriceUsd } from '@/lib/portfolio/acquisitionCost';

// Within this fraction of an anchor price (or already through it) a tier counts
// as "接近触发" and the row gets flagged — provided the gate/sector is armed.
export const TRIGGER_THRESHOLD = 0.03;

export interface DerivedTier {
  level: 1 | 2 | 3;
  // Effective offset off ma20 (price / ma20 − 1). For 档2/档3 driven by
  // relRatios this is the implied value, not the raw tierOffsets entry.
  offset: number;
  // price in the symbol's local currency (same unit as ma20), so it lines up
  // with the live local price. 档1 = ma20 * (1 + tierOffsets[0]); 档2/档3 =
  // tier1Price * (1 − relToTier1) when relRatios is set, else ma20-relative.
  price: number;
  // Relative drop off 档1's anchor price, (tier1Price − price)/tier1Price.
  // null for 档1 itself. This is what the inline 比例 editor reads/writes.
  relToTier1: number | null;
  // (livePrice − price) / price. ≤ 0 means price is at/through the anchor.
  gapPct: number | null;
  triggered: boolean;
}

export interface HoldingQuantity {
  amount: number;
  unit: '股' | '张' | '枚';
  label?: string;
  source?: string;
}

export type AllocationMarket = StockMarket | 'CRYPTO';

export type AllocationTarget = Pick<AccumulationTarget, 'id' | 'symbol' | 'sector' | 'positionLimitShare'> & {
  market: AllocationMarket;
  iconSrc?: string;
  iconSymbol?: string;
};

export function formatAllocationPrice(price: number, market: AllocationMarket): string {
  return market === 'CRYPTO' ? formatCostPriceUsd(price) : formatCurrency(price, MARKET_CURRENCY[market]);
}

export interface AllocationHolding {
  quantities: HoldingQuantity[];
  mappedSources?: string[];
  holdingSources?: string[];
  target: AllocationTarget;
  name: string | null;
  livePrice: number | null;
  priceUpdatedAt: string | null;
  priceSource?: string;
  priceStatus?: StockQuote['priceStatus'];
  isHeld: boolean;
  valuationIncomplete?: boolean;
  currentValue: number;
  absoluteValue?: number;
  pnlUsd: number | null;
  pnlPct: number | null;
  changePct: number | null;
  costBasisLocal: number | null;
  nearestTierLevel: 1 | 2 | 3 | null;
  proximity: number;
}

export interface DerivedTarget extends AllocationHolding {
  target: AccumulationTarget;
  // Effective MA20 used for the anchor ladder: the server-computed value when
  // available, otherwise the plan's manual ma20.
  ma20: number;
  ma20IsLive: boolean;
  tiers: DerivedTier[];
  sectorArmed: boolean;
  flagged: boolean;
}

export interface SectorMember {
  symbol: string;
  // Display label (stock name for A/HK, else symbol).
  label: string;
  currentValue: number;
  absoluteValue?: number;
}

export interface SectorRollup {
  sector: string;
  currentValue: number;
  // Every plan target in this sector, sorted by current value — powers the
  // tooltip that shows each symbol's share of the sector's existing holdings.
  members: SectorMember[];
}

export interface FundingOverview {
  aiCurrentTotal: number;
  aiTargetTotal: number;
  pendingBudget: number; // 待加额度 = AI 总目标 − AI 当前真实仓位
  aiShareOfPortfolio: number; // AI 现值 / 总资产
  availableAmmo: number; // 可用现金（弹药）
  ammoCoverage: number; // 弹药 / 待加额度，Infinity when nothing pending
}

function sameSymbol(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

interface LiveMatch {
  livePrice: number | null;
  priceUpdatedAt: string | null;
  priceSource?: string;
  priceStatus?: StockQuote['priceStatus'];
  isHeld: boolean;
  currentValue: number;
  pnlUsd: number | null;
  pnlPct: number | null;
  changePct: number | null;
  costBasisLocal: number | null;
  name: string | null;
}

// A/HK/KR tickers are opaque numeric codes (600519, 0700, 005930) — show the
// stock name when we have one (from live position data or the watch quote).
// US symbols are letter tickers, so keep those as-is.
export function displayName(
  market: AllocationMarket,
  symbol: string,
  name?: string | null
): string {
  if (market !== 'US' && name && name.trim()) {
    return name.trim();
  }
  return symbol;
}

function quoteKey(market: StockMarket, symbol: string): string {
  return `${market}:${symbol.trim().toUpperCase()}`;
}

function holdingQuantities(target: AccumulationTarget, positions: EnrichedPosition[], mappedHoldings: MappedStockHolding[]): HoldingQuantity[] {
  const matches = positions.filter((p) => p.market === target.market && sameSymbol(p.symbol, target.symbol) && Number.isFinite(p.shares));
  const stocks = matches.filter((p) => p.kind !== 'option');
  const quantities: HoldingQuantity[] = stocks.length
    ? [{ amount: stocks.reduce((sum, p) => sum.plus(p.shares), new Decimal(0)).toNumber(), unit: '股' }]
    : [];
  for (const p of matches.filter((p) => p.kind === 'option')) {
    quantities.push({ amount: p.shares, unit: '张', label: '期权', source: p.id });
  }
  for (const p of mappedHoldings) {
    if (p.market !== target.market || !sameSymbol(p.symbol, target.symbol)) continue;
    if (typeof p.amount === 'number' && Number.isFinite(p.amount)) {
      quantities.push({ amount: p.amount, unit: '枚', label: p.assetSymbol, source: p.sourceLabel });
    }
    for (const token of p.tokenQuantities ?? []) {
      if (Number.isFinite(token.amount)) quantities.push({ amount: token.amount, unit: '枚', label: token.assetSymbol, source: p.sourceLabel });
    }
  }
  return quantities;
}

// Join one target to the live stock feed by market:symbol. Everything here is
// SHARED from the dashboard's enriched positions — price, value, unrealized
// PnL, today's change, avg cost — so the加仓 table never re-derives or re-
// fetches what the看板 already has. Value sums every matching row (handles a
// stock + its options sharing a ticker) in USD; the price for proximity is the
// local-currency stock mark so it lines up with ma20. Option marks never price
// the underlying; stock costs are weighted across accounts by held quantity.
//
// When the target isn't a holding, we fall back to the supplemental watch quote
// (price only — there's no position, so no value/PnL).
function matchLive(
  target: AccumulationTarget,
  positions: EnrichedPosition[],
  watchQuotes: Map<string, StockQuote>,
  mappedHoldings: MappedStockHolding[] = []
): LiveMatch {
  const matches = positions.filter(
    (p) => p.market === target.market && sameSymbol(p.symbol, target.symbol)
  );
  const mapped = mappedHoldings.filter((p) => p.market === target.market && sameSymbol(p.symbol, target.symbol));
  const mappedValue = mapped.reduce((sum, p) => sum + p.valueUsd, 0);
  const mappedCostComplete = mapped.every(p => !!p.stockCost);
  const mappedCostUsd = mapped.reduce((sum, p) => sum.plus(p.stockCost?.costUsd ?? 0), new Decimal(0)).toNumber();
  const mappedShares = mapped.reduce((sum, p) => sum.plus(p.stockCost?.underlyingShares ?? 0), new Decimal(0)).toNumber();
  const mappedPnlComplete = mapped.every(p => p.stockCost?.pnlUsd !== undefined && p.stockCost.pnlUsd !== null && Number.isFinite(p.stockCost.pnlUsd));
  const mappedPnlUsd = mapped.reduce((sum, p) => sum.plus(p.stockCost?.pnlUsd ?? 0), new Decimal(0)).toNumber();
  if (matches.length === 0) {
    const q = watchQuotes.get(quoteKey(target.market, target.symbol));
    return {
      livePrice: q && q.price > 0 ? q.price : null,
      priceUpdatedAt: q?.priceUpdatedAt ?? null,
      priceSource: q?.priceSource,
      priceStatus: q?.priceStatus,
      isHeld: mapped.length > 0,
      currentValue: mappedValue,
      pnlUsd: mapped.length > 0 && mappedPnlComplete ? mappedPnlUsd : null,
      pnlPct: mapped.length > 0 && mappedPnlComplete && mappedCostUsd > 0 ? new Decimal(mappedPnlUsd).div(mappedCostUsd).mul(100).toNumber() : null,
      changePct: q?.changePct ?? null,
      costBasisLocal: mapped.length > 0 && mappedCostComplete && mappedShares > 0 ? new Decimal(mappedCostUsd).div(mappedShares).toNumber() : null,
      name: q?.name ?? null,
    };
  }

  const currentValue = matches.reduce((s, p) => s + p.marketValueUsd, 0) + mappedValue;
  // A target's anchors refer to the underlying stock. Option marks are a
  // different instrument even when their symbol matches the stock ticker.
  const equities = matches.filter((p) => p.kind !== 'option');
  const priced = equities
    .filter((p) => Number.isFinite(p.price) && p.price > 0)
    .sort((a, b) => Math.abs(b.marketValueUsd) - Math.abs(a.marketValueUsd));
  const lead = priced[0];
  const quote = watchQuotes.get(quoteKey(target.market, target.symbol));
  const price = lead ?? (quote && Number.isFinite(quote.price) && quote.price > 0 ? quote : undefined);

  const pnlParts = matches.filter((p) => typeof p.pnlUsd === 'number' && Number.isFinite(p.pnlUsd));
  const pnlUsd = pnlParts.length === matches.length && mappedPnlComplete
    ? pnlParts.reduce((s, p) => s.plus(p.pnlUsd ?? 0), new Decimal(mappedPnlUsd)).toNumber()
    : null;
  // Aggregate cost basis value = current value − unrealized PnL; pct off that.
  const costValueUsd = pnlUsd !== null ? currentValue - pnlUsd : null;
  const pnlPct =
    pnlUsd !== null && costValueUsd && costValueUsd !== 0
      ? (pnlUsd / Math.abs(costValueUsd)) * 100
      : null;

  const heldEquities = equities.filter((p) => Number.isFinite(p.shares) && p.shares !== 0);
  const hasCompleteCost = mappedCostComplete && (heldEquities.length > 0 || mappedShares > 0) && heldEquities.every(
    (p) => typeof p.costBasis === 'number' && Number.isFinite(p.costBasis) && p.costBasis >= 0
  );
  // Costs come from the same holdings as the dashboard. Absolute quantities
  // keep a short position's per-share cost positive and avoid netting costs.
  const costBasisLocal = hasCompleteCost
    ? heldEquities.reduce((sum, p) => sum.plus(new Decimal(p.costBasis!).mul(Math.abs(p.shares))), new Decimal(mappedCostUsd))
      .div(heldEquities.reduce((sum, p) => sum.plus(Math.abs(p.shares)), new Decimal(mappedShares))).toNumber()
    : null;

  return {
    livePrice: price?.price ?? null,
    priceUpdatedAt: price?.priceUpdatedAt ?? null,
    priceSource: price?.priceSource,
    priceStatus: price?.priceStatus,
    isHeld: true,
    currentValue,
    pnlUsd,
    pnlPct,
    changePct: price?.changePct ?? null,
    costBasisLocal,
    name: lead?.quoteName ?? lead?.name ?? null,
  };
}

export function deriveTarget(
  target: AccumulationTarget,
  positions: EnrichedPosition[],
  gate: GateState,
  watchQuotes: Map<string, StockQuote> = new Map(),
  ma20Override?: number,
  mappedHoldings: MappedStockHolding[] = []
): DerivedTarget {
  const {
    livePrice,
    priceUpdatedAt,
    priceSource,
    priceStatus,
    isHeld,
    currentValue,
    pnlUsd,
    pnlPct,
    changePct,
    costBasisLocal,
    name,
  } = matchLive(target, positions, watchQuotes, mappedHoldings);
  // Prefer the server-computed MA20; fall back to the plan's manual value.
  const ma20IsLive =
    typeof ma20Override === 'number' && Number.isFinite(ma20Override) && ma20Override > 0;
  const ma20 = ma20IsLive ? ma20Override! : target.ma20;
  // Valid manual prices take precedence independently. Automatic ratios follow
  // the effective tier1 price, including a manually edited tier1.
  const manualPrice = (index: number): number | null => {
    const price = target.tierPrices?.[index];
    return typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
  };
  const tier1Price = manualPrice(0) ?? ma20 * (1 + target.tierOffsets[0]);
  const rel = target.relRatios;
  const tiers: DerivedTier[] = target.tierOffsets.map((offset, i) => {
    const price = manualPrice(i) ?? (
      i === 0
        ? tier1Price
        : rel
          ? tier1Price * (1 - (rel[i - 1] ?? 0))
          : ma20 * (1 + offset));
    const gapPct = livePrice !== null ? (livePrice - price) / price : null;
    const relToTier1 =
      i === 0 || tier1Price === 0 ? null : (tier1Price - price) / tier1Price;
    return {
      level: (i + 1) as 1 | 2 | 3,
      offset: ma20 !== 0 ? price / ma20 - 1 : offset,
      price,
      relToTier1,
      gapPct,
      triggered: gapPct !== null && gapPct <= 0,
    };
  });

  // Nearest un-triggered tier = the smallest positive gap (the next anchor the
  // price would hit on the way down). A triggered tier pins proximity to 1.
  let proximity = 0;
  let nearestTierLevel: 1 | 2 | 3 | null = null;
  const anyTriggered = tiers.some((t) => t.triggered);
  if (anyTriggered) {
    proximity = 1;
    nearestTierLevel =
      tiers.filter((t) => t.triggered).at(-1)?.level ?? null;
  } else {
    const upcoming = tiers
      .filter((t) => t.gapPct !== null && t.gapPct > 0)
      .sort((a, b) => (a.gapPct ?? 0) - (b.gapPct ?? 0));
    const nearest = upcoming[0];
    if (nearest && nearest.gapPct !== null) {
      proximity = Math.max(0, 1 - nearest.gapPct / TRIGGER_THRESHOLD);
      nearestTierLevel = nearest.level;
    }
  }

  const sectorArmed = isSectorArmed(gate, target.sector);
  const flagged =
    sectorArmed &&
    target.status === 'active' &&
    (anyTriggered ||
      tiers.some(
        (t) => t.gapPct !== null && t.gapPct > 0 && t.gapPct <= TRIGGER_THRESHOLD
      ));

  return {
    quantities: holdingQuantities(target, positions, mappedHoldings),
    mappedSources: mappedHoldings.filter((p) => p.market === target.market && sameSymbol(p.symbol, target.symbol)).map((p) => p.sourceLabel),
    holdingSources: [...new Set([
      ...positions.filter(p => p.market === target.market && sameSymbol(p.symbol, target.symbol)).map(p => BROKER_LABEL[p.broker] ?? '券商'),
      ...mappedHoldings.filter(p => p.market === target.market && sameSymbol(p.symbol, target.symbol)).map(p => p.sourceLabel),
    ])],
    target,
    name,
    ma20,
    ma20IsLive,
    livePrice,
    priceUpdatedAt,
    priceSource,
    priceStatus,
    isHeld,
    currentValue,
    pnlUsd,
    pnlPct,
    changePct,
    costBasisLocal,
    tiers,
    proximity,
    nearestTierLevel,
    sectorArmed,
    flagged,
  };
}

export function deriveTargets(
  targets: AccumulationTarget[],
  stocks: StocksData | undefined,
  gate: GateState,
  watchQuotes: StockQuote[] = [],
  ma20Map: Record<string, number> = {},
  mappedHoldings: MappedStockHolding[] = []
): DerivedTarget[] {
  const positions = (stocks?.brokers ?? []).flatMap((b) => b.positions);
  const watchMap = new Map<string, StockQuote>();
  for (const q of watchQuotes) watchMap.set(quoteKey(q.market, q.symbol), q);
  return targets.map((t) =>
    deriveTarget(
      t,
      positions,
      gate,
      watchMap,
      ma20Map[quoteKey(t.market, t.symbol)],
      mappedHoldings
    )
  );
}

export interface OrphanHolding {
  market: StockMarket;
  symbol: string;
  name?: string;
  currentValue: number;
  // Local-currency price of the largest matching row — lets the "加入计划"
  // quick-add prefill ma20 with a sensible starting number.
  priceLocal: number | null;
}

// Held stock positions that aren't covered by any plan target — "有仓但不在
// 计划内". Lets the view nudge the user to bring real positions under a plan.
export function orphanHoldings(
  targets: AccumulationTarget[],
  stocks: StocksData | undefined,
  mappedHoldings: MappedStockHolding[] = [],
  watchQuotes: StockQuote[] = []
): OrphanHolding[] {
  const planned = new Set(
    targets.map((t) => quoteKey(t.market, t.symbol))
  );
  const byKey = new Map<string, OrphanHolding>();
  for (const b of stocks?.brokers ?? []) {
    for (const p of b.positions) {
      const key = quoteKey(p.market, p.symbol);
      if (planned.has(key)) continue;
      const row = byKey.get(key) ?? {
        market: p.market,
        symbol: p.symbol,
        name: p.quoteName ?? p.name,
        currentValue: 0,
        priceLocal: null,
      };
      row.currentValue += p.marketValueUsd;
      // Keep the price of whichever leg carries the most value.
      if (
        p.price > 0 &&
        (row.priceLocal === null || p.marketValueUsd > 0)
      ) {
        row.priceLocal = p.price;
      }
      byKey.set(key, row);
    }
  }
  for (const holding of mappedHoldings) {
    const key = quoteKey(holding.market, holding.symbol);
    if (planned.has(key)) continue;
    const quote = watchQuotes.find((q) => quoteKey(q.market, q.symbol) === key);
    const row = byKey.get(key) ?? { market: holding.market, symbol: holding.symbol, currentValue: 0, priceLocal: quote && quote.price > 0 ? quote.price : null };
    row.currentValue += holding.valueUsd;
    byKey.set(key, row);
  }
  return [...byKey.values()]
    .filter((o) => o.currentValue > 0)
    .sort((a, b) => b.currentValue - a.currentValue);
}

export function rollupSectors(derived: AllocationHolding[]): SectorRollup[] {
  const map = new Map<string, SectorRollup>();
  for (const d of derived) {
    const key = d.target.sector || '未分类';
    const row = map.get(key) ?? {
      sector: key,
      currentValue: 0,
      members: [],
    };
    row.currentValue += d.currentValue;
    row.members.push({
      symbol: d.target.symbol,
      label: displayName(d.target.market, d.target.symbol, d.name),
      currentValue: d.currentValue,
      absoluteValue: d.absoluteValue,
    });
    map.set(key, row);
  }
  const out = [...map.values()];
  for (const r of out)
    r.members.sort((a, b) => b.currentValue - a.currentValue);
  return out.sort((a, b) => b.currentValue - a.currentValue);
}

export function sectorSliceValue(rollup: SectorRollup, basis: 'net' | 'absolute'): number {
  return basis === 'net' ? Math.max(0, rollup.currentValue) :
    rollup.members.reduce((sum, member) => sum + (member.absoluteValue ?? Math.abs(member.currentValue)), 0);
}

export function deriveFunding(
  rollups: SectorRollup[],
  aiTargetTotal: number,
  totalPortfolioUsd: number,
  availableAmmo: number
): FundingOverview {
  const aiCurrentTotal = rollups.reduce((sum, sector) => sum + sector.currentValue, 0);
  const pendingBudget = aiTargetTotal - aiCurrentTotal;
  return {
    aiCurrentTotal,
    aiTargetTotal,
    pendingBudget,
    aiShareOfPortfolio:
      !Number.isFinite(totalPortfolioUsd) ? NaN : totalPortfolioUsd > 0 ? aiCurrentTotal / totalPortfolioUsd : 0,
    availableAmmo,
    ammoCoverage:
      pendingBudget > 0 ? availableAmmo / pendingBudget : Infinity,
  };
}
