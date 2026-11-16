import 'server-only';
import crypto from 'crypto';
import { binanceRequest } from './binance';
import { fetchWithTimeout } from '@/lib/http/fetch';
import { binanceCostCacheMs, type BinanceCostResponse } from '@/lib/portfolio/binanceCostPolicy';
import { reconstructSpotCost, USD_QUOTES, type CostTrade } from '@/lib/portfolio/acquisitionCost';

interface Pair { symbol: string; baseAsset: string; quoteAsset: string }
interface History { trades: CostTrade[]; cursor: number; complete: boolean; updatedAt: number; amount: number }
export type BinanceCostResult = BinanceCostResponse;
let requestWindow = { start: Date.now(), count: 0 };
const history = new Map<string, History>();
const results = new Map<string, { value: BinanceCostResult; updatedAt: number }>();
const pending = new Map<string, Promise<BinanceCostResult>>();
let pairsCache: { pairs: Pair[]; updatedAt: number } | undefined;
let pairsPending: Promise<Pair[]> | undefined;
function trim<T>(map: Map<string, T>, max: number) {
  while (map.size > max) map.delete(map.keys().next().value!);
}
async function getPairs(): Promise<Pair[]> {
  if (pairsCache && Date.now() - pairsCache.updatedAt < 3_600_000) return pairsCache.pairs;
  if (pairsPending) return pairsPending;
  pairsPending = (async () => {
    const response = await fetchWithTimeout('https://api.binance.com/api/v3/exchangeInfo', {}, 6000);
    if (!response.ok) throw new Error(`交易对信息请求失败 (${response.status})`);
    const data = await response.json() as { symbols?: Pair[] };
    if (!Array.isArray(data.symbols)) throw new Error('交易对信息格式无效');
    const pairs = data.symbols.filter(p => typeof p.symbol === 'string' && typeof p.baseAsset === 'string' && typeof p.quoteAsset === 'string');
    pairsCache = { pairs, updatedAt: Date.now() };
    return pairs;
  })();
  try { return await pairsPending; } finally { pairsPending = undefined; }
}

export async function fetchBinanceSpotCost(asset: string, amount: number, apiKey: string, secret: string, configuredSymbols = '', refresh = false): Promise<BinanceCostResult> {
  const identity = crypto.createHash('sha256').update(JSON.stringify([apiKey, secret])).digest('hex');
  const key = JSON.stringify([identity, asset, amount, configuredSymbols]);
  const cached = results.get(key);
  if (cached && Date.now() - cached.updatedAt < binanceCostCacheMs(cached.value) && (!refresh || Date.now() - cached.updatedAt < 15_000)) return cached.value;
  if (pending.has(key)) return pending.get(key)!;
  const diagnostics = { pairCount: 0, tradeCount: 0, historyComplete: false };
  const job = (async (): Promise<BinanceCostResult> => {
    const deadline = Date.now() + 18_000;
    try {
      const configured = new Set(configuredSymbols.toUpperCase().split(/[\s,;]+/));
      const pairs = (await getPairs()).filter(p => p.baseAsset === asset && (USD_QUOTES.has(p.quoteAsset) || configured.has(p.symbol)));
      diagnostics.pairCount = pairs.length;
      if (!pairs.length) return { code: 'unsupported', reason: '没有可查询的美元稳定币成交记录，可手动填写成本' };
      if (pairs.length > 12) return { code: 'unsupported', reason: '历史交易对较多，暂不估算，可手动填写成本' };
      const trades: CostTrade[] = [];
      let requests = 0;
      for (const pair of pairs) {
        const historyKey = JSON.stringify([identity, pair.symbol]);
        const previous = history.get(historyKey);
        const state: History = previous ? { ...previous, trades: [...previous.trades] } : { trades: [], cursor: 0, complete: false, updatedAt: 0, amount };
        // A partial backfill resumes past completed pairs without spending the
        // same request budget again. A balance change still requires a tail read.
        if (!refresh && previous?.complete && previous.amount === amount && Date.now() - previous.updatedAt < 600_000) {
          diagnostics.tradeCount += previous.trades.length;
          trades.push(...previous.trades);
          continue;
        }
        let complete = false, rateLimited = false;
        for (let page = 0; page < 3; page++) {
          if (Date.now() >= deadline || requests >= 18 || state.trades.length >= 10_000) break;
          if (Date.now() - requestWindow.start >= 60_000) requestWindow = { start: Date.now(), count: 0 };
          if (requestWindow.count >= 60) { rateLimited = true; break; }
          requestWindow.count++; requests++;
          const data = await binanceRequest('https://api.binance.com', '/api/v3/myTrades', apiKey, secret, { symbol: pair.symbol, fromId: String(state.cursor), limit: '1000' }) as Omit<CostTrade, 'baseAsset' | 'quoteAsset'>[];
          if (!Array.isArray(data)) throw new Error('成交记录格式无效');
          if (data.some(t => !Number.isSafeInteger(t.id) || t.id < state.cursor || !Number.isFinite(t.time) || typeof t.isBuyer !== 'boolean')) throw new Error('成交记录不完整');
          state.trades.push(...data.map(t => ({ ...t, ...pair })));
          if (data.length) state.cursor = Math.max(...data.map(t => t.id)) + 1;
          if (data.length < 1000) { complete = true; break; }
        }
        state.complete = complete; state.updatedAt = Date.now(); state.amount = amount;
        history.delete(historyKey);history.set(historyKey, state);trim(history, 64);
        diagnostics.tradeCount += state.trades.length;
        if (!complete) return rateLimited ? { code: 'rate-limit', reason: '成本查询额度暂满，将继续读取尚未完成的交易对' } : { code: 'history-pending', reason: '历史成交尚未完整读取，暂不估算，可手动填写成本' };
        trades.push(...state.trades);
      }
      diagnostics.historyComplete = true;
      const cost = reconstructSpotCost(asset, amount, trades, Date.now());
      return cost ? { cost } : trades.length === 0 ? { code: 'no-trades', reason: '币安 API 查询成功，但可查询的交易对没有成交记录；转入、兑换或其他交易对买入的资产无法由这些记录还原成本' } : { code: 'quantity-mismatch', reason: '成交净数量与当前现货、理财及资金账户数量不一致，或存在无法折算的成交，可手动填写成本' };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const apiCode = Number(message.match(/"code"\s*:\s*(-?\d+)/)?.[1]);
      if ([-2015, -2014].includes(apiCode) || /myTrades \((?:401|403)\)/.test(message)) return { code: 'auth', reason: '币安拒绝读取成交记录：请检查 API Key、IP 白名单及读取权限' };
      if (apiCode === -1022) return { code: 'signature', reason: '币安签名校验失败：请检查 API Key 与 Secret 是否匹配' };
      if (apiCode === -1021) return { code: 'clock', reason: '服务器时间与币安不同步，成交查询被拒绝' };
      if (apiCode === -1003 || /\((?:429|418)\)/.test(message)) return { code: 'rate-limit', reason: '币安成交查询被限流，请稍后重试' };
      if (/交易对信息请求失败 \((?:401|403|451)\)/.test(message)) return { code: 'network', reason: '币安交易对接口拒绝访问，请检查服务器出口 IP 或地区限制' };
      return { code: 'network', reason: '成本查询暂不可用，可手动填写成本；资产估值不受影响' };
    }
  })().then(value => ({ ...value, diagnostics }));
  pending.set(key, job);
  try {
    const value = await job;
    results.set(key, { value, updatedAt: Date.now() });trim(results, 256);
    return value;
  } finally { pending.delete(key); }
}
