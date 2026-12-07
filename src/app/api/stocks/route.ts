import {
  fetchAShareQuotes,
  fetchHkQuotes,
  fetchKrQuotes,
  fetchUsQuotes,
  syncStockSubscriptions,
  stockSymbols,
} from '@/lib/stocks/backgroundQuotes';
import { fetchFx } from '@/lib/stocks/fx';
import {
  fetchLongportPositions,
  fetchLongportCash,
} from '@/lib/longport/positions';
import type { LongportCreds } from '@/lib/longport/sign';
import { fetchIbkrSnapshot, type IbkrCreds } from '@/lib/ibkr/flex';
import type {
  StockPosition,
  StockBroker,
  StockMarket,
  StockCurrency,
  EnrichedPosition,
  BrokerData,
  StockQuote,
  CashBalance,
  EnrichedCashBalance,
  FxRates,
  DataSource,
} from '@/types/stocks';
import {
  enforceRateLimit,
  inputErrorResponse,
  readJsonBody,
} from '@/lib/http/guards';
import { parseStocksBody } from '@/lib/http/validation';
import { optionContract } from '@/lib/stocks/optionContract';
import { fetchMstrOptionDeltas, mstrOptionTicker } from '@/lib/stocks/mstrOptionDeltas';

const BROKERS: StockBroker[] = ['ths', 'longport', 'ibkr'];
export const maxDuration = 35;

function quoteKey(market: StockMarket, symbol: string): string {
  return `${market}:${symbol.trim().toUpperCase()}`;
}

function emptyBrokers(): BrokerData[] {
  return BROKERS.map((b) => ({
    broker: b,
    positions: [],
    cash: [],
    positionsUsdValue: 0,
    cashUsdValue: 0,
    totalUsdValue: 0,
    totalPnlUsd: 0,
  }));
}

function fxRateFor(currency: StockCurrency, fx: FxRates): number {
  if (currency === 'CNY') return fx.cnyUsd;
  if (currency === 'HKD') return fx.hkdUsd;
  if (currency === 'KRW') return fx.krwUsd;
  return 1;
}

function readLongportCreds(request: Request): LongportCreds | null {
  const appKey = request.headers.get('x-longport-app-key') || process.env.LONGPORT_APP_KEY;
  const appSecret = request.headers.get('x-longport-app-secret') || process.env.LONGPORT_APP_SECRET;
  const accessToken = request.headers.get('x-longport-access-token') || process.env.LONGPORT_ACCESS_TOKEN;
  if (!appKey || !appSecret || !accessToken) return null;
  return { appKey, appSecret, accessToken };
}

function readIbkrCreds(request: Request): IbkrCreds | null {
  const flexToken = request.headers.get('x-ibkr-flex-token') || process.env.IBKR_FLEX_TOKEN;
  const flexQueryId = request.headers.get('x-ibkr-flex-query-id') || process.env.IBKR_FLEX_QUERY_ID;
  if (!flexToken || !flexQueryId) return null;
  return { flexToken, flexQueryId };
}

export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, 'stocks', 30, 60);
  if (limited) return limited;

  const revision = Number(request.headers.get('x-stock-revision') ?? Date.now());

  let body: { positions: StockPosition[]; cash: CashBalance[] };
  try {
    body = parseStocksBody(await readJsonBody(request));
  } catch (error) {
    return inputErrorResponse(error);
  }
  const manualPositions = body.positions;
  const manualCash = body.cash;
  const longportCreds = readLongportCreds(request);
  const ibkrCreds = readIbkrCreds(request);
  const apiConfigured = { ths: false, longport: !!longportCreds, ibkr: !!ibkrCreds };

  // Fetch broker API data in parallel; allSettled so a single broker failure
  // doesn't take down the route.
  const lpPositionsTask: Promise<StockPosition[]> = longportCreds
    ? fetchLongportPositions(longportCreds)
    : Promise.resolve([]);
  const lpCashTask: Promise<CashBalance[]> = longportCreds
    ? fetchLongportCash(longportCreds)
    : Promise.resolve([]);
  const ibkrTask: Promise<{
    positions: StockPosition[];
    cash: CashBalance[];
    quotes: StockQuote[];
  }> = ibkrCreds
    ? fetchIbkrSnapshot(ibkrCreds)
    : Promise.resolve({ positions: [], cash: [], quotes: [] });

  const [
    lpPositionsResult,
    lpCashResult,
    ibkrResult,
  ] = await Promise.allSettled([lpPositionsTask, lpCashTask, ibkrTask]);

  const lpPositions: StockPosition[] =
    lpPositionsResult.status === 'fulfilled' ? lpPositionsResult.value : [];
  const lpCash: CashBalance[] =
    lpCashResult.status === 'fulfilled' ? lpCashResult.value : [];
  const longportError: string | undefined =
    lpPositionsResult.status === 'rejected'
      ? (lpPositionsResult.reason instanceof Error
          ? lpPositionsResult.reason.message
          : String(lpPositionsResult.reason))
      : lpCashResult.status === 'rejected'
        ? (lpCashResult.reason instanceof Error
            ? lpCashResult.reason.message
            : String(lpCashResult.reason))
        : undefined;

  const ibkrPositions: StockPosition[] =
    ibkrResult.status === 'fulfilled' ? ibkrResult.value.positions : [];
  const ibkrCash: CashBalance[] =
    ibkrResult.status === 'fulfilled' ? ibkrResult.value.cash : [];
  const ibkrQuotes: StockQuote[] =
    ibkrResult.status === 'fulfilled' ? ibkrResult.value.quotes : [];
  const ibkrError: string | undefined =
    ibkrResult.status === 'rejected'
      ? (ibkrResult.reason instanceof Error
          ? ibkrResult.reason.message
          : String(ibkrResult.reason))
      : undefined;

  const clientId = request.headers.get('x-stock-client-id');
  await Promise.all([
    syncStockSubscriptions(clientId, 'manual', stockSymbols(manualPositions), revision),
    ...(ibkrResult.status === 'fulfilled' ? [syncStockSubscriptions(clientId, 'ibkr', stockSymbols(ibkrPositions), revision)] : []),
    ...(lpPositionsResult.status === 'fulfilled' ? [syncStockSubscriptions(clientId, 'longport', stockSymbols(lpPositions), revision)] : []),
  ]);

  const taggedManualPositions = manualPositions.map((p) => ({ p, source: 'manual' as DataSource }));
  const taggedApiPositions = [
    ...lpPositions.map((p) => ({ p, source: 'api' as DataSource })),
    ...ibkrPositions.map((p) => ({ p, source: 'api' as DataSource })),
  ];
  const allPositions = [...taggedManualPositions, ...taggedApiPositions];

  const taggedManualCash = manualCash.map((c) => ({ c, source: 'manual' as DataSource }));
  const taggedApiCash = [
    ...lpCash.map((c) => ({ c, source: 'api' as DataSource })),
    ...ibkrCash.map((c) => ({ c, source: 'api' as DataSource })),
  ];
  const allCash = [...taggedManualCash, ...taggedApiCash];

  if (allPositions.length === 0 && allCash.length === 0) {
    const qualityErrors = [
      longportError ? `Longport: ${longportError}` : null,
      ibkrError ? `IBKR: ${ibkrError}` : null,
    ].filter((error): error is string => !!error);
    const brokers = emptyBrokers().map(b => ({
      ...b,
      apiConfigured: apiConfigured[b.broker],
      apiError: b.broker === 'ibkr' ? ibkrError : b.broker === 'longport' ? longportError : undefined,
    }));
    return Response.json(
      {
        brokers,
        fx: { cnyUsd: 0, hkdUsd: 0, krwUsd: 0 },
        lastUpdated: new Date().toISOString(),
        dataQuality: {
          complete: qualityErrors.length === 0,
          errors: qualityErrors,
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const symbols: Record<StockMarket, Set<string>> = { A: new Set(), HK: new Set(), US: new Set(), KR: new Set() };
  const underlyingKeys = new Set<string>();
  for (const { p } of allPositions) {
    const symbol = p.kind === 'option' ? optionContract(p).underlying : p.symbol.trim();
    if (!symbol) continue;
    symbols[p.market].add(symbol.toUpperCase());
    if (p.kind === 'option') underlyingKeys.add(quoteKey(p.market, symbol));
  }

  const [aQuotes, hQuotes, uQuotes, kQuotes, fxResult, optionDeltas] = await Promise.all([
    fetchAShareQuotes([...symbols.A]),
    fetchHkQuotes([...symbols.HK]),
    fetchUsQuotes([...symbols.US]),
    fetchKrQuotes([...symbols.KR]),
    fetchFx().catch((): null => null),
    fetchMstrOptionDeltas(allPositions.map(({ p }) => p)),
  ]);

  const fx = fxResult ?? { cnyUsd: 0, hkdUsd: 0, krwUsd: 0 };
  const marketCurrency = (market: StockMarket): StockCurrency =>
    market === 'A'
      ? 'CNY'
      : market === 'HK'
        ? 'HKD'
        : market === 'KR'
          ? 'KRW'
          : 'USD';

  const quoteMap = new Map<string, StockQuote>();
  for (const q of [...aQuotes, ...hQuotes, ...uQuotes, ...kQuotes]) {
    quoteMap.set(quoteKey(q.market, q.symbol), q);
  }
  // IBKR's Flex mark is an END-OF-DAY statement value, so during market hours
  // it lags a live public quote. Prefer a fresh intraday public quote when we
  // have one; fall back to the IBKR mark only when the public sources miss the
  // ticker (OTC / foreign) or the position is an option — there the mark is the
  // OPTION's price, which the underlying-stock quote would wrongly replace.
  const optionIds = new Set(allPositions.filter(({ p }) => p.kind === 'option').map(({ p }) => p.id));
  const optionQuotes = new Map<string, StockQuote>();
  for (const q of ibkrQuotes) {
    if (q.positionId && optionIds.has(q.positionId)) {
      optionQuotes.set(q.positionId, { ...q, priceSource: 'ibkr-flex', priceStatus: 'fallback' });
      continue;
    }
    const key = quoteKey(q.market, q.symbol);
    const existing = quoteMap.get(key);
    if (existing && existing.price > 0) {
      // Keep the live public price/changePct; borrow IBKR's name if missing.
      quoteMap.set(key, { ...existing, name: existing.name ?? q.name });
    } else {
      quoteMap.set(key, {
        ...q,
        priceUpdatedAt: q.priceUpdatedAt,
        priceSource: 'ibkr-flex',
        priceStatus: 'fallback',
        changePct: q.changePct ?? existing?.changePct,
        name: q.name ?? existing?.name,
      });
    }
  }

  const enrichedCash: EnrichedCashBalance[] = allCash.map(({ c, source }) => ({
    ...c,
    amountUsd: c.amount * fxRateFor(c.currency, fx),
    source,
  }));

  const enriched: EnrichedPosition[] = allPositions.map(({ p, source }) => {
    const q = p.kind === 'option' ? optionQuotes.get(p.id) : quoteMap.get(quoteKey(p.market, p.symbol));
    const optionTicker = mstrOptionTicker(p);
    const price = q?.price ?? 0;
    const currency = q?.currency ?? marketCurrency(p.market);
    const mult = p.multiplier ?? 1;
    const marketValue = price * p.shares * mult;
    const rate = fxRateFor(currency, fx);
    const marketValueUsd = marketValue * rate;
    // Prefer broker-supplied PnL (handles FIFO basis, corporate actions, etc.)
    // and fall back to the simple `(price - cost) * shares * multiplier`
    // calculation when the broker didn't provide one.
    const brokerMark = p.broker === 'ibkr' ? ibkrQuotes.find((quote) => quote.positionId === p.id)?.price : undefined;
    const pnl =
      p.apiPnl !== undefined
        ? p.apiPnl + (p.kind !== 'option' && brokerMark && price > 0 ? (price - brokerMark) * p.shares * mult : 0)
        : p.costBasis !== undefined && p.costBasis !== null
          ? (price - p.costBasis) * p.shares * mult
          : undefined;
    const pnlUsd = pnl !== undefined ? pnl * rate : undefined;
    // Use |shares| in the denominator so the percentage's sign tracks the
    // PnL's sign for short positions (shorts have negative `shares`, which
    // would otherwise flip pct's sign relative to pnl).
    const pnlPct =
      pnl !== undefined &&
      p.costBasis !== undefined &&
      p.costBasis > 0 &&
      p.shares !== 0
        ? (pnl / (p.costBasis * Math.abs(p.shares) * mult)) * 100
        : undefined;
    return {
      ...p,
      delta: p.kind === 'option' ? q?.delta ?? p.delta ?? (optionTicker ? optionDeltas.get(optionTicker) : undefined) : undefined,
      price,
      priceUpdatedAt: q?.priceUpdatedAt,
      priceSource: q?.priceSource,
      priceStatus: q?.priceStatus,
      currency,
      marketValue,
      marketValueUsd,
      pnl,
      pnlUsd,
      pnlPct,
      changePct: q?.changePct,
      quoteName: q?.name,
      quoteError: q?.error,
      source,
    };
  });

  const brokers: BrokerData[] = BROKERS.map((broker) => {
    const items = enriched.filter((p) => p.broker === broker);
    const cashItems = enrichedCash.filter((c) => c.broker === broker);
    const positionsUsdValue = items.reduce((s, p) => s + p.marketValueUsd, 0);
    const cashUsdValue = cashItems.reduce((s, c) => s + c.amountUsd, 0);
    return {
      broker,
      positions: items,
      cash: cashItems,
      positionsUsdValue,
      cashUsdValue,
      totalUsdValue: positionsUsdValue + cashUsdValue,
      totalPnlUsd: items.reduce((s, p) => s + (p.pnlUsd ?? 0), 0),
      apiConfigured: apiConfigured[broker],
      apiError:
        broker === 'longport' && longportCreds
          ? longportError
          : broker === 'ibkr' && ibkrCreds
            ? ibkrError
            : undefined,
    };
  });

  const qualityErrors: string[] = [];
  if (longportError) qualityErrors.push(`Longport: ${longportError}`);
  if (ibkrError) qualityErrors.push(`IBKR: ${ibkrError}`);
  const needsFx =
    allPositions.some(({ p }) => p.market !== 'US') ||
    allCash.some(({ c }) => c.currency !== 'USD');
  if (needsFx && !fxResult) qualityErrors.push('FX rates unavailable');
  for (const p of enriched) {
    if (!Number.isFinite(p.price) || p.price <= 0) {
      qualityErrors.push(`Quote unavailable: ${p.market}:${p.symbol}`);
    }
  }

  return Response.json(
    {
      brokers,
      underlyingQuotes: [...underlyingKeys].flatMap(key => {
        const quote = quoteMap.get(key);
        return quote && quote.price > 0 && Number.isFinite(quote.price) ? [quote] : [];
      }),
      fx,
      lastUpdated: new Date().toISOString(),
      dataQuality: {
        complete: qualityErrors.length === 0,
        errors: [...new Set(qualityErrors)],
      },
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}
