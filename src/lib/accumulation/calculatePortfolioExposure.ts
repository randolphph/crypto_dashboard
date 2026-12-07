import Decimal from 'decimal.js';
import type {
  DeribitBtcAccount, DeribitBtcOption, ExposureAmount, ExposureIdentity, ExposurePosition, ExposureRow,
  PortfolioExposure, PortfolioExposureInput,
} from '@/types/portfolioExposure';

export const DEFAULT_MSTR_BETA = 1.5;
export const DEFAULT_MSTR_OPTION_IV = 0.85;
const STOCK_OPTION_MULTIPLIER = 100;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const positive = (n: unknown): n is number => finite(n) && n > 0;
const num = (n: unknown): number | null => finite(n) ? n : null;
const multiply = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : num(new Decimal(a).times(b).toNumber());
const divide = (a: number | null, b: number | null): number | null =>
  a === null || !positive(b) ? null : num(new Decimal(a).div(b).toNumber());
const sum = (values: (number | null)[]): number | null => values.some(value => value === null) ? null
  : num(values.reduce((total, value) => total.plus(value ?? 0), new Decimal(0)).toNumber());

function normalCdf(x: number): number {
  // Abramowitz & Stegun 26.2.17.
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * t
    * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x < 0 ? tail : 1 - tail;
}

/** European Black–Scholes Delta with zero rate and dividend yield. */
export function estimateEquityOptionDelta({ optionType, spotUsd, strikeUsd, expirationAt, asOf, iv = DEFAULT_MSTR_OPTION_IV }: {
  optionType: 'call' | 'put'; spotUsd: number; strikeUsd: number; expirationAt: number; asOf: number; iv?: number;
}): number | null {
  if (!positive(spotUsd) || !positive(strikeUsd) || !positive(iv) || !finite(expirationAt) || !finite(asOf) || expirationAt <= asOf) return null;
  const years = (expirationAt - asOf) / YEAR_MS;
  const volatility = iv * Math.sqrt(years);
  const d1 = (Math.log(spotUsd) - Math.log(strikeUsd) + volatility * volatility / 2) / volatility;
  const call = normalCdf(d1);
  return optionType === 'call' ? call : call - 1;
}

function optionDelta(delta: unknown, type?: 'call' | 'put'): number | null {
  return finite(delta) && Math.abs(delta) <= 1 && (type !== 'call' || delta >= 0) && (type !== 'put' || delta <= 0) ? delta : null;
}

export function calculatePortfolioExposure(input: PortfolioExposureInput): PortfolioExposure {
  const btcPrice = positive(input.btcPriceUsd) ? input.btcPriceUsd : null;
  const mstrPrice = positive(input.mstrPriceUsd) ? input.mstrPriceUsd : null;
  const netAssets = positive(input.totalAssetsUsd) ? input.totalAssetsUsd : null;
  const configuredBeta = finite(input.mstrBeta) && input.mstrBeta >= 0 ? input.mstrBeta : DEFAULT_MSTR_BETA;
  const effectiveBeta = input.betaEnabled === false ? 1 : configuredBeta;

  function amount(btc: number | null, usd: number | null): ExposureAmount {
    return { btc, usd, portfolioShare: divide(usd, netAssets) };
  }

  function row(identity: ExposureIdentity, fields: Omit<ExposureRow, keyof ExposureIdentity | 'marketEquivalent' | 'betaAdjusted'>,
    btc: number | null, usd: number | null, beta = 1): ExposureRow {
    return {
      id: identity.id, account: identity.account, symbol: identity.symbol, ...fields,
      marketEquivalent: amount(btc, usd), betaAdjusted: amount(multiply(btc, beta), multiply(usd, beta)),
    };
  }

  function spot(position: ExposureIdentity, quantity: number | null) {
    const usd = multiply(quantity, btcPrice);
    return row(position, { kind: 'btc-spot', quantity, unit: 'BTC', bookValueUsd: usd, delta: 1, deltaSource: 'spot' }, quantity, usd);
  }

  function positionRow(position: ExposurePosition): ExposureRow {
    if (position.kind === 'btc-spot') return spot(position, num(position.quantityBtc));
    if (position.kind === 'mstr-stock') {
      const usd = position.token ? num(position.token.marketValueUsd) : multiply(num(position.shares), mstrPrice);
      return row(position, {
        kind: position.kind, quantity: num(position.token?.quantity ?? position.shares), unit: position.token ? '枚' : '股',
        bookValueUsd: usd, delta: 1, deltaSource: 'spot',
      }, divide(usd, btcPrice), usd, effectiveBeta);
    }

    const liveDelta = optionDelta(position.unitDelta, position.optionType);
    const estimatedDelta = liveDelta === null && position.optionType && positive(position.strikeUsd) && finite(position.expirationAt) && mstrPrice !== null
      ? estimateEquityOptionDelta({ optionType: position.optionType, spotUsd: mstrPrice, strikeUsd: position.strikeUsd, expirationAt: position.expirationAt, asOf: input.asOf })
      : null;
    const delta = liveDelta ?? estimatedDelta;
    const quantity = num(position.contracts);
    const equivalentShares = multiply(multiply(quantity, STOCK_OPTION_MULTIPLIER), delta);
    const usd = multiply(equivalentShares, mstrPrice);
    return row(position, {
      kind: position.kind, quantity, unit: '张', bookValueUsd: num(position.bookValueUsd), delta, equivalentShares,
      deltaSource: liveDelta !== null ? 'api' : estimatedDelta !== null ? 'estimate' : 'unavailable',
    }, divide(usd, btcPrice), usd, effectiveBeta);
  }

  function optionMark(option: DeribitBtcOption): number | null {
    return finite(option.markPrice) && option.markPrice >= 0 ? multiply(num(option.sizeBtc), option.markPrice) : null;
  }

  function deribitRows(account: DeribitBtcAccount): ExposureRow[] {
    // Only BTC-settled marks are embedded in this BTC equity balance.
    const optionMarks = num(account.optionsValueBtc) ?? (account.optionsComplete
      ? sum(account.options.filter(option => option.markCurrency === 'BTC').map(optionMark)) : null);
    const cash = sum([num(account.equityBtc), multiply(optionMarks, -1)]);
    const cashRow = spot(account, cash);
    return [cashRow, ...account.options.map(option => {
      const quantity = num(option.sizeBtc);
      const delta = optionDelta(option.unitDelta);
      const btc = multiply(quantity, delta);
      const mark = optionMark(option);
      return row(option, {
        kind: option.kind, quantity, unit: option.markCurrency === 'BTC' ? '张' : 'BTC',
        bookValueUsd: option.markCurrency === 'BTC' ? multiply(mark, btcPrice) : mark,
        delta, deltaSource: delta === null ? 'unavailable' : 'api',
      }, btc, multiply(btc, btcPrice));
    })];
  }

  const rows = [...input.positions.map(positionRow), ...(input.deribitAccounts ?? []).flatMap(deribitRows)];
  const unavailableAccounts = [...new Set([
    ...(input.unavailableAccounts ?? []),
    ...(input.deribitAccounts ?? []).filter(account => !account.optionsComplete).map(account => account.account),
  ])];
  function aggregate(key: 'marketEquivalent' | 'betaAdjusted') {
    const available = rows.map(item => item[key]).filter(item => item.btc !== null);
    if (!available.length && (rows.length || unavailableAccounts.length)) return amount(null, null);
    return amount(sum(available.map(item => item.btc)), sum(available.map(item => item.usd)));
  }

  return {
    rows, marketEquivalent: aggregate('marketEquivalent'), betaAdjusted: aggregate('betaAdjusted'), effectiveBeta,
    unavailablePositions: rows.filter(item => item.marketEquivalent.btc === null || item.marketEquivalent.usd === null).length,
    unavailableAccounts, estimatedPositions: rows.filter(item => item.deltaSource === 'estimate').length,
  };
}
