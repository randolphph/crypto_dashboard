import type { AllocationHolding, AllocationTarget, HoldingQuantity } from './derive';
import {
  buildClassificationAssets,
  resolveAssetCategory,
  resolveCategoryAssetDisplay,
  type CategoryConfiguration,
  type ClassificationAsset,
  type ClassificationInput,
} from '@/lib/portfolio/assetCategories';
import { valueAcquisitionCost } from '@/lib/portfolio/acquisitionCost';
import { CRYPTO_CATEGORY_ID } from '@/lib/portfolio/cryptoAssets';
import { optionContract } from '@/lib/stocks/optionContract';
import type { StockPosition } from '@/types/stocks';
import type { DeribitData } from '@/types/deribit';

export const CRYPTO_SECTORS = ['BTC', '山寨币'] as const;
export type CryptoSector = typeof CRYPTO_SECTORS[number];

const BTC_SYMBOLS = new Set(['BTC', 'WBTC', 'CBBTC', 'BTCB', 'TBTC']);
const MSTR_EQUITY_ID = 'stock:US:MSTR';

export interface CryptoCategoryAsset {
  asset: ClassificationAsset;
  display: ReturnType<typeof resolveCategoryAssetDisplay>;
}

function isBtcDeribitAccount(data?: Partial<DeribitData>): boolean {
  if (!data || data.configured === false) return false;
  const currencies = data.accountSummaries
    ? data.accountSummaries.filter(row => [row.balance, row.equity].some(value => Number.isFinite(value) && value !== 0)).map(row => row.currency)
    : data.balances?.filter(row => row.amount !== 0).map(row => row.asset) ?? [];
  const positions = (data.positions ?? []).filter(row => row.size !== 0);
  return (currencies.length > 0 || positions.length > 0) && currencies.every(currency => currency.toUpperCase() === 'BTC') &&
    positions.every(row => row.kind === 'option' && /^BTC(?:_[A-Z0-9]+)?-/i.test(row.instrument_name));
}

function isMstrTicker(symbol?: string): boolean {
  return symbol?.trim().toUpperCase().replace(/^(?:US|NASDAQ):/, '').replace(/\.(?:US|OQ|O|NASDAQ)$/, '') === 'MSTR';
}

export function isMstrPosition(position: StockPosition): boolean {
  return position.market === 'US' && isMstrTicker(
    position.kind === 'option' ? optionContract(position).underlying : position.symbol
  );
}

export function isBtcAssetSymbol(symbol: string): boolean {
  return BTC_SYMBOLS.has(symbol.trim().toUpperCase());
}

export function isMstrAsset({ asset, display }: CryptoCategoryAsset): boolean {
  return asset.stockPosition ? isMstrPosition(asset.stockPosition) : display.cryptoSymbol === 'MSTR';
}

export function selectCryptoCategoryAssets(input: ClassificationInput, config: CategoryConfiguration): CryptoCategoryAsset[] {
  if (!config.categories.some(category => category.id === CRYPTO_CATEGORY_ID)) return [];
  return buildClassificationAssets(input, true)
    .filter(asset => resolveAssetCategory(config, asset.id, asset.defaultCategoryId) === CRYPTO_CATEGORY_ID)
    .map(asset => ({ asset, display: resolveCategoryAssetDisplay(asset, config) }));
}

function targetFor(group: CryptoCategoryAsset[], deribitIsBtc: boolean, mstrGroupKey?: string): AllocationTarget {
  const { asset, display } = group[0];
  const stock = group.find(row => row.asset.stockPosition)?.asset.stockPosition;
  const tokens = asset.defiPosition?.positions.flatMap(position => position.tokens)
    .filter(token => token.amount !== 0 || token.usdValue !== 0);
  const isBtcProtocol = tokens?.length && tokens.every(token => isBtcAssetSymbol(token.symbol));
  const isDeribit = asset.id === 'deribit:equity';
  const isBtcGroup = group.some(isMstrAsset) || (display.identity?.type === 'crypto' && isBtcAssetSymbol(display.label)) || isBtcProtocol || (isDeribit && deribitIsBtc);
  const symbol = asset.aggregateOnly && !display.identity ? isDeribit ? 'Deribit' : `${asset.source} · ${asset.label}` : display.label;
  return {
    id: mstrGroupKey === display.key ? MSTR_EQUITY_ID : display.identity?.key ?? asset.id,
    symbol,
    market: stock?.market ?? display.icon?.market ?? 'CRYPTO',
    sector: isBtcGroup ? 'BTC' : '山寨币',
    iconSrc: display.icon?.src,
    iconSymbol: stock?.kind === 'option' ? asset.icon?.symbol : undefined,
  };
}

function positionDetails(asset: ClassificationAsset, target: AllocationTarget): {
  quantity?: HoldingQuantity;
  quoteQuantity?: number;
  avgCost?: number;
  costQuantity?: number;
  pnl?: number | null;
} {
  const p = asset.stockPosition;
  if (p) return {
    quantity: { amount: p.shares, unit: p.kind === 'option' ? '张' as const : '股' as const },
    avgCost: p.costBasis,
    costQuantity: Math.abs(p.shares),
    pnl: p.price > 0 ? p.pnlUsd : undefined,
  };
  const b = asset.balance;
  const sameAsset = !!b && asset.identity?.type === 'crypto' && asset.identity.label === target.symbol;
  const quantity = b ? { amount: b.amount, unit: '枚' as const, label: sameAsset ? undefined : b.asset } : undefined;
  if (target.market === 'US') {
    const stockCost = b?.stockCost ?? asset.defiPosition?.stockCost;
    return {
      quantity,
      avgCost: stockCost && stockCost.underlyingShares > 0 ? stockCost.costUsd / stockCost.underlyingShares : undefined,
      costQuantity: stockCost?.underlyingShares,
      pnl: stockCost?.pnlUsd,
    };
  }
  if (!b) return {};
  const cost = valueAcquisitionCost(b);
  return {
    quantity,
    quoteQuantity: sameAsset && !b.valuationIncomplete && b.amount > 0 && asset.value > 0 ? b.amount : 0,
    avgCost: cost?.complete && sameAsset ? cost.averagePriceUsd : undefined,
    costQuantity: cost?.complete && sameAsset ? b.amount : undefined,
    pnl: cost?.pnlUsd,
  };
}

export function deriveCryptoHoldings(
  assets: CryptoCategoryAsset[],
  deribit?: Partial<DeribitData>,
): AllocationHolding[] {
  const groups = new Map<string, CryptoCategoryAsset[]>();
  const deribitIsBtc = isBtcDeribitAccount(deribit);
  for (const row of assets) {
    const { asset, display } = row;
    if (asset.value === 0 && !asset.balance?.amount && !asset.stockPosition?.shares) continue;
    const group = groups.get(display.key);
    if (group) group.push(row);
    else groups.set(display.key, [row]);
  }
  // Existing MSTR limits follow the explicitly linked group, or the standalone equity.
  const entries = [...groups.entries()];
  const mstrGroupKey = entries.find(([, group]) => group[0].display.cryptoSymbol === 'MSTR')?.[0] ??
    entries.find(([, group]) => group.some(({ asset }) => {
      const stock = asset.stockPosition;
      return stock && stock.kind !== 'option' && isMstrPosition(stock);
    }))?.[0];
  return entries.map(([, group]) => {
    const target = targetFor(group, deribitIsBtc, mstrGroupKey);
    const quantities = new Map<string, HoldingQuantity>();
    let currentValue = 0, absoluteValue = 0, quoteValue = 0, quoteQuantity = 0;
    let knownCost = 0, knownCostQuantity = 0, knownPnl = 0, absoluteBasis = 0;
    let costComplete = true, pnlComplete = true, valuationIncomplete = false;
    let stock: ClassificationAsset['stockPosition'];
    for (const { asset } of group) {
      currentValue += asset.value;
      absoluteValue += Math.abs(asset.value);
      const p = asset.stockPosition;
      if (p && p.price > 0 && (!stock || Math.abs(p.marketValueUsd) > Math.abs(stock.marketValueUsd))) stock = p;
      const missingValue = asset.balance?.valuationIncomplete || (p && !(p.price > 0));
      if (missingValue) valuationIncomplete = true;
      const part = positionDetails(asset, target);
      if (part.quantity && Number.isFinite(part.quantity.amount)) {
        const key = JSON.stringify([part.quantity.unit, part.quantity.label]);
        const quantity = quantities.get(key);
        if (quantity) quantity.amount += part.quantity.amount;
        else quantities.set(key, { ...part.quantity });
      }
      if (part.quoteQuantity && Number.isFinite(part.quoteQuantity)) {
        quoteValue += asset.value;
        quoteQuantity += part.quoteQuantity;
      }
      if (typeof part.avgCost === 'number' && Number.isFinite(part.avgCost) && part.avgCost >= 0 && part.costQuantity && Number.isFinite(part.costQuantity)) {
        knownCost += part.avgCost * part.costQuantity;
        knownCostQuantity += part.costQuantity;
      } else {
        costComplete = false;
      }
      if (typeof part.pnl === 'number' && Number.isFinite(part.pnl)) {
        knownPnl += part.pnl;
        absoluteBasis += Math.abs(asset.value - part.pnl);
      } else {
        pnlComplete = false;
      }
    }
    return {
      target,
      name: null,
      isHeld: true,
      valuationIncomplete,
      currentValue,
      absoluteValue,
      quantities: [...quantities.values()],
      holdingSources: [...new Set(group.map(({ asset }) => asset.source))],
      livePrice: stock?.price ?? (quoteQuantity > 0 ? quoteValue / quoteQuantity : null),
      priceUpdatedAt: stock?.priceUpdatedAt ?? null,
      priceSource: stock?.priceSource,
      priceStatus: stock?.priceStatus,
      changePct: stock?.changePct ?? null,
      costBasisLocal: costComplete && knownCostQuantity > 0 ? knownCost / knownCostQuantity : null,
      pnlUsd: pnlComplete ? knownPnl : null,
      pnlPct: pnlComplete && absoluteBasis > 0 ? knownPnl / absoluteBasis * 100 : null,
      nearestTierLevel: null,
      proximity: 0,
    };
  });
}
