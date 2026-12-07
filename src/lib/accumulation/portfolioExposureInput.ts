import Decimal from 'decimal.js';
import { buildClassificationAssets, type CategoryConfiguration, type ClassificationInput } from '@/lib/portfolio/assetCategories';
import { optionContract } from '@/lib/stocks/optionContract';
import type { DeribitData } from '@/types/deribit';
import type { DeribitBtcAccount, DeribitBtcOption, ExposurePosition, PortfolioExposureInput } from '@/types/portfolioExposure';
import { isBtcAssetSymbol, isMstrAsset, isMstrPosition } from './cryptoHoldings';

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const positive = (n: unknown): n is number => finite(n) && n > 0;
const newYorkOffset = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' });

function optionExpiration(expiry?: string): number | undefined {
  if (!expiry) return undefined;
  const close = `${expiry}T16:00:00`;
  const offset = newYorkOffset.formatToParts(new Date(`${close}Z`)).find(part => part.type === 'timeZoneName')?.value.slice(3);
  return offset ? Date.parse(`${close}${offset}`) : undefined;
}

export function normalizeDeribitExposure(data: Partial<DeribitData>): DeribitBtcAccount | undefined {
  if (data.configured === false) return undefined;
  const btcSummary = data.accountSummaries?.find(row => row.currency.toUpperCase() === 'BTC');
  const positions = (data.positions ?? []).filter(row => row.kind === 'option' && row.size !== 0 && /^BTC(?:_USDC|_USDT)?-/i.test(row.instrument_name));
  const options = [...new Map(positions.map(row => [row.instrument_name, row])).values()].map((position): DeribitBtcOption => {
    const size = Math.abs(position.size);
    const signedSize = !positive(size) ? null : position.direction === 'sell' ? -size : position.direction === 'buy' ? size : null;
    // private/get_positions supplies the signed, position-level Delta in base units.
    const unitDelta = signedSize !== null && finite(position.delta)
      ? new Decimal(position.delta).div(signedSize).toNumber() : null;
    const settlement = /^BTC_(USDC|USDT)-/i.exec(position.instrument_name)?.[1].toUpperCase();
    const rate = settlement ? data.prices?.[settlement] ?? 1 : 1;
    return {
      id: `deribit:${position.instrument_name}`, kind: 'btc-option', account: 'Deribit', symbol: position.instrument_name,
      sizeBtc: signedSize, unitDelta, markCurrency: settlement ? 'USD' : 'BTC',
      markPrice: finite(position.mark_price) && positive(rate) ? new Decimal(position.mark_price).times(rate).toNumber() : null,
    };
  });
  return {
    id: 'deribit:btc-cash', account: 'Deribit', symbol: 'BTC 现金',
    equityBtc: btcSummary?.equity ?? null, optionsValueBtc: btcSummary?.options_value,
    optionsComplete: Array.isArray(data.positions) && !data.error && !(data.dataQuality?.errors ?? [])
      .some(error => /^(BTC|USDC|USDT) positions:/i.test(error)),
    options,
  };
}

export function buildPortfolioExposureInput({ input, config, btcQuote, totalAssetsUsd, asOf, unavailableAccounts }: {
  input: ClassificationInput & { deribit?: Partial<DeribitData> };
  config: CategoryConfiguration;
  btcQuote?: number;
  totalAssetsUsd: number | null;
  asOf: number;
  unavailableAccounts: string[];
}): PortfolioExposureInput {
  const assets = buildClassificationAssets(input, true);
  const positions: ExposurePosition[] = [];
  let fallbackBtcPrice: number | undefined;
  for (const [index, asset] of assets.entries()) {
    if (asset.aggregateOnly) continue;
    const balance = asset.balance;
    const stock = asset.stockPosition;
    const protocol = asset.defiPosition;
    const id = `${asset.id}:${index}`;
    const account = protocol ? `${asset.source} · ${protocol.platformName}` : asset.source;

    if (isMstrAsset(asset, config)) {
      if (stock?.kind === 'option' && stock.shares !== 0) {
        const contract = optionContract(stock);
        positions.push({
          id, account, kind: 'mstr-option', symbol: asset.identity?.label ?? stock.symbol, contracts: stock.shares,
          bookValueUsd: (positive(stock.price) || stock.price === 0 && stock.priceUpdatedAt) && finite(stock.marketValueUsd) ? stock.marketValueUsd : null,
          optionType: contract.optionType, strikeUsd: contract.strike, expirationAt: optionExpiration(contract.expiry), unitDelta: stock.delta,
        });
      } else if (stock && stock.shares !== 0) {
        positions.push({ id, account, symbol: 'MSTR', kind: 'mstr-stock', shares: stock.shares });
      } else if (balance && balance.amount !== 0) {
        positions.push({ id, account, symbol: balance.asset, kind: 'mstr-stock', shares: null,
          token: { quantity: balance.amount, marketValueUsd: balance.valuationIncomplete ? null : asset.value } });
      } else if (protocol && asset.value !== 0) {
        positions.push({ id, account, symbol: 'MSTR', kind: 'mstr-stock', shares: null,
          token: { quantity: protocol.stockCost?.underlyingShares ?? null, marketValueUsd: asset.value } });
      }
      continue;
    }

    const symbol = asset.identity?.type === 'crypto' ? asset.identity.label : '';
    if (balance && balance.amount !== 0 && isBtcAssetSymbol(symbol)) {
      positions.push({ id, account, symbol, kind: 'btc-spot', quantityBtc: balance.amount });
      if (!fallbackBtcPrice && symbol === 'BTC' && !balance.valuationIncomplete && positive(balance.usdValue / balance.amount)) {
        fallbackBtcPrice = balance.usdValue / balance.amount;
      }
    }
    // The shared classifier excludes wallet tokens already represented by a protocol.
    protocol?.positions.forEach((position, leg) => position.tokens.forEach((token, tokenIndex) => {
      if (isBtcAssetSymbol(token.symbol) && token.amount !== 0) positions.push({
        id: `${id}:${leg}:${tokenIndex}`, account, symbol: token.symbol, kind: 'btc-spot', quantityBtc: token.amount,
      });
    }));
  }

  const deribit = input.deribit;
  const deribitAccount = deribit && normalizeDeribitExposure(deribit);
  const btcPriceUsd = positive(btcQuote) ? btcQuote : [deribit?.prices?.BTC,
    deribit?.positions?.find(row => /^BTC(?:_USDC|_USDT)?-/i.test(row.instrument_name) && positive(row.index_price))?.index_price,
    fallbackBtcPrice].find(positive) ?? null;
  const mstrQuote = input.stocks?.underlyingQuotes?.find(quote => quote.market === 'US' && quote.symbol === 'MSTR' && positive(quote.price));
  const mstrStock = assets.map(asset => asset.stockPosition)
    .find(stock => stock && stock.kind !== 'option' && isMstrPosition(stock) && positive(stock.price));

  return {
    positions, asOf, totalAssetsUsd, unavailableAccounts, btcPriceUsd, mstrPriceUsd: mstrQuote?.price ?? mstrStock?.price ?? null,
    deribitAccounts: deribitAccount && (deribitAccount.equityBtc !== 0 || deribitAccount.options.length || !deribitAccount.optionsComplete)
      ? [deribitAccount] : [],
  };
}
