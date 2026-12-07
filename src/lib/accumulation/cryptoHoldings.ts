import type { AllocationHolding, AllocationTarget, HoldingQuantity } from './derive';
import {
  buildClassificationAssets,
  resolveAssetCategory,
  resolveCryptoSymbol,
  resolveUsStockSymbol,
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
const MSTR_TOKENS = new Set(['MSTRX', 'MSTRON']);
export const MSTR_EQUITY_ID = 'stock:US:MSTR';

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

export function isMstrAsset(asset: ClassificationAsset, config: CategoryConfiguration): boolean {
  const stockSymbol = resolveUsStockSymbol(config, asset.id, asset.nativeStockSymbol, asset.defaultCategoryId);
  const tokenIdentity = asset.identity?.type === 'crypto' ? asset.identity : undefined;
  return asset.stockPosition ? isMstrPosition(asset.stockPosition) :
    isMstrTicker(asset.balance?.stockSymbol) || isMstrTicker(asset.defiPosition?.stockSymbol) ||
    isMstrTicker(stockSymbol) || MSTR_TOKENS.has(tokenIdentity?.label ?? '');
}

function targetFor(asset: ClassificationAsset, config: CategoryConfiguration, deribitIsBtc: boolean): AllocationTarget | undefined {
  const category = resolveAssetCategory(config, asset.id, asset.defaultCategoryId);
  const tokenIdentity = asset.identity?.type === 'crypto' ? asset.identity : undefined;
  const mstr = isMstrAsset(asset, config);
  if (category !== CRYPTO_CATEGORY_ID && !mstr) return undefined;
  if (asset.aggregateOnly && asset.id !== 'deribit:equity') return undefined;

  if (asset.identity?.type === 'option' && asset.stockPosition) return {
    id: asset.identity.key,
    symbol: asset.identity.label,
    iconSymbol: mstr ? 'MSTR' : asset.icon?.symbol,
    market: asset.stockPosition.market,
    sector: mstr ? 'BTC' : '山寨币',
  };
  if (mstr) return { id: MSTR_EQUITY_ID, symbol: 'MSTR', market: 'US', sector: 'BTC' };
  if (asset.stockPosition) return {
    id: asset.identity?.key ?? asset.id,
    symbol: asset.stockPosition.symbol,
    market: asset.stockPosition.market,
    sector: '山寨币',
  };
  const mappedSymbol = resolveCryptoSymbol(config, asset.id, asset.defaultCategoryId);
  const symbol = mappedSymbol ?? tokenIdentity?.label;
  if (symbol) return {
    id: mappedSymbol ? JSON.stringify(['crypto', mappedSymbol]) : tokenIdentity?.key ?? asset.id,
    symbol,
    market: 'CRYPTO',
    sector: isBtcAssetSymbol(symbol) ? 'BTC' : '山寨币',
    iconSrc: mappedSymbol && mappedSymbol !== asset.identity?.label ? undefined : asset.icon?.src,
  };
  const tokens = asset.defiPosition?.positions.flatMap(position => position.tokens)
    .filter(token => token.amount !== 0 || token.usdValue !== 0);
  const isBtcProtocol = tokens?.length && tokens.every(token => isBtcAssetSymbol(token.symbol));
  return {
    id: asset.id,
    symbol: asset.id === 'deribit:equity' ? 'Deribit' : asset.label,
    market: 'CRYPTO',
    sector: isBtcProtocol || (asset.id === 'deribit:equity' && deribitIsBtc) ? 'BTC' : '山寨币',
    iconSrc: asset.icon?.src,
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

type ClassificationSources = Omit<ClassificationInput, 'banks' | 'gold' | 'deribit'> & {
  deribit?: Partial<DeribitData>;
};

export function deriveCryptoHoldings(
  input: ClassificationSources,
  config: CategoryConfiguration
): AllocationHolding[] {
  const groups = new Map<string, { target: AllocationTarget; assets: ClassificationAsset[] }>();
  const deribitIsBtc = isBtcDeribitAccount(input.deribit);
  for (const asset of buildClassificationAssets({ ...input, banks: [], gold: undefined }, true)) {
    if (asset.value === 0 && !asset.balance?.amount && !asset.stockPosition?.shares) continue;
    const target = targetFor(asset, config, deribitIsBtc);
    if (!target) continue;
    const group = groups.get(target.id);
    if (group) group.assets.push(asset);
    else groups.set(target.id, { target, assets: [asset] });
  }
  return [...groups.values()].map(({ target, assets }) => {
    const quantities = new Map<string, HoldingQuantity>();
    let currentValue = 0, absoluteValue = 0, quoteValue = 0, quoteQuantity = 0;
    let knownCost = 0, knownCostQuantity = 0, knownPnl = 0, absoluteBasis = 0;
    let costComplete = true, pnlComplete = true, valuationIncomplete = false;
    let stock: ClassificationAsset['stockPosition'];
    for (const asset of assets) {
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
      holdingSources: [...new Set(assets.map(asset => asset.source))],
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
