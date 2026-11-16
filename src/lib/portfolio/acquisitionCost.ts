import Decimal from 'decimal.js';
import type { AssetBalance } from '@/types/common';

export interface AcquisitionCost {
  source: 'okx' | 'binance-trades' | 'manual';
  quantity: number;
  costUsd: number;
  updatedAt: number;
  note?: string;
}
export const SPOT_ACCOUNTS = new Set(['现货', '理财', '资金账户']);
export const USD_QUOTES = new Set(['USD', 'USDT', 'USDC', 'FDUSD', 'TUSD', 'BUSD', 'USDP', 'USD1', 'DAI']);
export function quantitiesMatch(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b), 1e-12) * 1e-7;
}
export function validAcquisitionCost(cost: AcquisitionCost | undefined): cost is AcquisitionCost {
  return !!cost && Number.isFinite(cost.quantity) && cost.quantity > 0 && Number.isFinite(cost.costUsd) && cost.costUsd >= 0;
}
export function mergeAcquisitionCosts(a?: AcquisitionCost, b?: AcquisitionCost): AcquisitionCost | undefined {
  if (!validAcquisitionCost(a)) return validAcquisitionCost(b) ? b : undefined;
  if (!validAcquisitionCost(b)) return a;
  if (a.source !== b.source) return undefined;
  return { ...a, quantity: new Decimal(a.quantity).plus(b.quantity).toNumber(), costUsd: new Decimal(a.costUsd).plus(b.costUsd).toNumber(), updatedAt: Math.min(a.updatedAt, b.updatedAt), note: a.note || b.note };
}
export function valueAcquisitionCost(balance: Pick<AssetBalance, 'amount' | 'usdValue' | 'valuationIncomplete' | 'acquisitionCost'>) {
  const cost = balance.acquisitionCost;
  if (!validAcquisitionCost(cost) || !Number.isFinite(balance.amount) || balance.amount <= 0 || cost.quantity > balance.amount && !quantitiesMatch(cost.quantity, balance.amount)) return undefined;
  const complete = quantitiesMatch(cost.quantity, balance.amount);
  const averagePriceUsd = new Decimal(cost.costUsd).div(cost.quantity).toNumber();
  const pnlUsd = complete && !balance.valuationIncomplete && Number.isFinite(balance.usdValue) ? new Decimal(balance.usdValue).minus(cost.costUsd).toNumber() : null;
  return { ...cost, averagePriceUsd, complete, pnlUsd, pnlPct: pnlUsd !== null && cost.costUsd > 0 ? new Decimal(pnlUsd).div(cost.costUsd).mul(100).toNumber() : null };
}
export function formatCostPriceUsd(price: number): string {
  return price.toLocaleString('en-US', { style: 'currency', currency: 'USD', ...(price > 0 && price < 1 ? { maximumSignificantDigits: 6 } : { minimumFractionDigits: 0, maximumFractionDigits: 2 }) });
}
export const COST_SOURCE_LABEL = { okx: 'OKX 平均成本', 'binance-trades': '成交估算', manual: '手动成本' } as const;

export interface CostTrade {
  id: number; time: number; symbol: string; baseAsset: string; quoteAsset: string;
  qty: string; quoteQty: string; commission: string; commissionAsset: string; isBuyer: boolean;
}
/** Moving average of remaining inventory, not cumulative buy volume or sale proceeds. */
export function reconstructSpotCost(asset: string, amount: number, trades: CostTrade[], updatedAt: number): AcquisitionCost | undefined {
  let quantity = new Decimal(0), cost = new Decimal(0), unknown = false, omittedFees = false;
  const seen = new Set<string>();
  for (const trade of [...trades].sort((a, b) => a.time - b.time || a.id - b.id || a.symbol.localeCompare(b.symbol))) {
    const key = `${trade.symbol}:${trade.id}`;
    if (seen.has(key) || trade.baseAsset !== asset) continue;
    seen.add(key);
    const qty = Number(trade.qty), gross = Number(trade.quoteQty), fee = Number(trade.commission);
    if (![qty, gross, fee].every(Number.isFinite) || qty <= 0 || gross < 0 || fee < 0) return undefined;
    const baseFee = trade.commissionAsset === asset ? fee : 0;
    const quoteFee = trade.commissionAsset === trade.quoteAsset ? fee : 0;
    if (fee > 0 && !baseFee && !quoteFee) omittedFees = true;
    if (trade.isBuyer) {
      const received = new Decimal(qty).minus(baseFee);
      if (received.lte(0)) return undefined;
      quantity = quantity.plus(received);
      if (!USD_QUOTES.has(trade.quoteAsset)) unknown = true;
      cost = cost.plus(gross).plus(quoteFee);
    } else {
      const sold = new Decimal(qty).plus(baseFee);
      if (sold.gt(quantity) && !quantitiesMatch(sold.toNumber(), quantity.toNumber())) return undefined;
      const remaining = Decimal.max(0, quantity.minus(sold));
      cost = quantity.gt(0) ? cost.mul(remaining).div(quantity) : new Decimal(0);
      quantity = remaining;
      if (quantity.isZero()) { cost = new Decimal(0); unknown = false; omittedFees = false; }
    }
  }
  if (unknown || quantity.lte(0) || !quantitiesMatch(quantity.toNumber(), amount)) return undefined;
  return { source: 'binance-trades', quantity: amount, costUsd: cost.div(quantity).mul(amount).toNumber(), updatedAt,
    note: `按可获取的成交记录移动加权估算，美元稳定币按 1 USD 折算；转入、兑换或记录缺失可能影响成本${omittedFees ? '；未计入其他币种支付的手续费' : ''}` };
}
