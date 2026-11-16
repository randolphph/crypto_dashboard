'use client';

import { useIsFetching, useQueryClient, type Query } from '@tanstack/react-query';
import type { BinanceCostResponse } from '@/lib/portfolio/binanceCostPolicy';
import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { useManualExchangeCostStore, exchangeManualCostKey } from '@/stores/manualExchangeCostStore';
import { useVaultStore } from '@/stores/vaultStore';
import { usePrivacyFormat } from '@/hooks/usePrivacyFormat';
import { valueAcquisitionCost, COST_SOURCE_LABEL, formatCostPriceUsd } from '@/lib/portfolio/acquisitionCost';
import type { AssetBalance } from '@/types/common';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function ExchangeCostEditor({ balance, assetId, exchange }: { balance: AssetBalance; assetId: string; exchange: 'binance' | 'okx' }) {
  const wallet = useVaultStore(s => s.address);
  const queryClient = useQueryClient();
  const costFilter = { predicate: (query: Query) => query.queryKey[0] === 'binance-cost' && query.queryKey[1] === wallet && query.queryKey[3] === balance.asset && query.isActive() };
  const fetching = useIsFetching(costFilter) > 0;
  const response = queryClient.getQueriesData<BinanceCostResponse>(costFilter).at(-1)?.[1];
  const key = exchangeManualCostKey(wallet, assetId);
  const saved = useManualExchangeCostStore(s => s.costs[key]);
  const setCost = useManualExchangeCostStore(s => s.setCost), removeCost = useManualExchangeCostStore(s => s.removeCost);
  const cost = valueAcquisitionCost(balance);
  const { hidden } = usePrivacyFormat();
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(''), [error, setError] = useState('');
  return <>
    <button type="button" aria-label={`设置 ${balance.asset} 成本价`} title={cost ? `${COST_SOURCE_LABEL[cost.source]}${cost.complete ? '' : '，仅覆盖部分持仓；总盈亏暂不计算'}${cost.note ? `；${cost.note}` : ''}` : balance.costUnavailableReason ?? '自动成本暂不可用，可手动填写'} onClick={() => { setDraft(cost ? String(cost.averagePriceUsd) : ''); setError(''); setOpen(true); }} className="inline-flex flex-col items-end rounded px-1 py-0.5 text-xs tabular-nums hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className="inline-flex items-center gap-1">{cost ? hidden ? '****' : formatCostPriceUsd(cost.averagePriceUsd) : '填写成本价'}<Pencil className="h-3 w-3 text-muted-foreground" /></span>
      {cost ? <span className="text-[10px] text-muted-foreground">{COST_SOURCE_LABEL[cost.source]}{!cost.complete ? ' · 部分' : ''}</span> : balance.costUnavailableReason && <span className="text-[10px] text-muted-foreground">{balance.costUnavailableReason.startsWith('正在') ? '查询中' : '未获取 · 查看原因'}</span>}
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-sm">
        <DialogTitle>成本价 · {balance.asset}</DialogTitle>
        <DialogDescription className="text-xs">以美元记录每枚资产的平均买入成本；手动值优先，清除后恢复自动成本。</DialogDescription>
        <form className="space-y-4" noValidate onSubmit={event => {
          event.preventDefault();
          try { setCost(key, { asset: balance.asset, averagePriceUsd: draft.trim() ? Number(draft) : NaN }); setOpen(false); }
          catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败'); }
        }}>
          <label className="block space-y-2 text-sm">平均成本价 (USD)<Input aria-label="平均成本价 USD" autoFocus type="number" min="0" step="any" inputMode="decimal" value={draft} onChange={event => { setDraft(event.target.value); setError(''); }} /></label>
          {balance.costUnavailableReason && <p className="text-xs text-muted-foreground">{balance.costUnavailableReason}</p>}
          {exchange === 'binance' && response?.diagnostics && <p className="text-xs text-muted-foreground">已查询 {response.diagnostics.pairCount} 个交易对，读取 {response.diagnostics.tradeCount} 条成交记录{response.diagnostics.historyComplete ? '' : '（未完整读取）'}。</p>}
          {exchange === 'binance' && response && <Button type="button" variant="outline" disabled={fetching} onClick={() => { void queryClient.invalidateQueries(costFilter); }}>{fetching ? '查询中…' : '重新查询自动成本'}</Button>}
          {cost?.note && <p className="text-xs text-muted-foreground">{cost.note}</p>}
          {error && <p role="alert" className="text-xs text-negative">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">{saved?.asset === balance.asset && <Button type="button" variant="ghost" className="mr-auto" onClick={() => { removeCost(key); setOpen(false); }}>清除手动值</Button>}<Button type="button" variant="ghost" onClick={() => setOpen(false)}>取消</Button><Button type="submit">保存</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
