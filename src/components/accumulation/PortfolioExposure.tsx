'use client';

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { usePrivacyFormat } from '@/hooks/usePrivacyFormat';
import { DEFAULT_MSTR_BETA } from '@/lib/accumulation/calculatePortfolioExposure';
import { useCryptoAllocationStore, type MstrBetaMode } from '@/stores/cryptoAllocationStore';
import type { ExposureAmount, ExposureRow, PortfolioExposure as PortfolioExposureData } from '@/types/portfolioExposure';

const TYPES = { 'btc-spot': '现货', 'btc-option': 'BTC 期权', 'mstr-stock': '代理股票', 'mstr-option': '美股期权' };
const BTC_AMOUNT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4, signDisplay: 'exceptZero' });
const WHOLE_DOLLARS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const SHARE = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });
const QUANTITY = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const MODES: Array<[MstrBetaMode, string]> = [['off', '1.0× 市值等值'], ['default', `${DEFAULT_MSTR_BETA}× 弹性`], ['custom', '自定义']];

function BetaControl() {
  const betaMode = useCryptoAllocationStore(state => state.betaMode);
  const customBeta = useCryptoAllocationStore(state => state.customBeta);
  const setBetaMode = useCryptoAllocationStore(state => state.setBetaMode);
  const setCustomBeta = useCryptoAllocationStore(state => state.setCustomBeta);

  return (
    <fieldset className="min-w-0 rounded-lg border bg-card p-4">
      <legend className="px-1 text-xs font-medium text-muted-foreground">MSTR Beta 系数</legend>
      <div className="flex w-fit flex-wrap gap-0.5 rounded-md bg-muted/60 p-1">
        {MODES.map(([mode, label]) => (
          <button key={mode} type="button" aria-pressed={betaMode === mode} onClick={() => setBetaMode(mode)}
            className="rounded px-2 py-1.5 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm">
            {label}
          </button>
        ))}
      </div>
      {betaMode === 'custom' && <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        自定义 Beta
        <input type="number" min="0" step="any" defaultValue={customBeta} onChange={event => setCustomBeta(event.currentTarget.valueAsNumber)}
          className="w-20 rounded-md border bg-background px-2 py-1 text-sm text-foreground tabular-nums" />
      </label>}
    </fieldset>
  );
}

function exposureColor(value: number | null, hidden: boolean): string {
  if (hidden || value === null || value === 0) return '';
  return value > 0 ? 'text-positive' : 'text-negative';
}

function SummaryCard({ title, result, description, partialAssets }: {
  title: string; result: ExposureAmount; description?: string; partialAssets: boolean;
}) {
  const { hidden, percentHidden } = usePrivacyFormat();
  const shareLabel = partialAssets ? '占已估值资产' : '占总资产';
  return <section aria-label={title} className="rounded-lg border bg-card p-4">
    <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
    <p className={`mt-1 text-2xl font-semibold tabular-nums ${exposureColor(result.btc, hidden)}`}>
      {result.btc === null ? '—' : hidden ? '**** BTC' : `${BTC_AMOUNT.format(result.btc)} BTC`}
    </p>
    <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground tabular-nums">
      <span>{result.usd === null ? '—' : hidden ? '******' : WHOLE_DOLLARS.format(result.usd)}</span>
      <span>{shareLabel} {result.portfolioShare === null ? '—' : percentHidden ? '**%' : SHARE.format(result.portfolioShare)}</span>
      {description && <span>{description}</span>}
    </p>
  </section>;
}

function positionQuantity(row: ExposureRow, hidden: boolean): string {
  if (row.quantity === null) return '—';
  if (hidden) return '****';
  if (row.kind === 'btc-option' || row.kind === 'mstr-option') {
    const side = row.quantity < 0 ? '卖出' : '买入';
    const unit = row.kind === 'btc-option' && row.unit === 'BTC' ? 'BTC 名义' : row.unit;
    return `${side} ${QUANTITY.format(Math.abs(row.quantity))} ${unit}`;
  }
  return `${QUANTITY.format(row.quantity)} ${row.unit}`;
}

function ExposureTable({ rows, beta, emptyMessage, partialAssets }: {
  rows: ExposureRow[]; beta: number; emptyMessage: string; partialAssets: boolean;
}) {
  const { hidden, percentHidden } = usePrivacyFormat();
  return <section aria-label="BTC 敞口明细" className="min-w-0 overflow-hidden rounded-lg border bg-card">
    <header className="flex flex-wrap items-baseline justify-between gap-x-3 border-b px-4 py-3">
      <h2 className="text-sm font-semibold">BTC 敞口明细</h2>
      <p className="text-xs text-muted-foreground">MSTR Beta {QUANTITY.format(beta)}×</p>
    </header>
    {rows.length === 0 ? <p className="px-4 py-6 text-sm text-muted-foreground">{emptyMessage}</p> : (
      <Table aria-label="跨账户 BTC 持仓">
        <TableHeader className="bg-muted/35 text-xs">
          <TableRow>
            <TableHead scope="col" className="pl-4">账户 / 标的</TableHead>
            <TableHead scope="col" className="text-right">等效 BTC 敞口</TableHead>
            <TableHead scope="col">类型</TableHead>
            <TableHead scope="col" className="text-right">数量 / 方向</TableHead>
            <TableHead scope="col" className="text-right">账面市值</TableHead>
            <TableHead scope="col" className="text-right">当前 Delta</TableHead>
            <TableHead scope="col" className="pr-4 text-right">{partialAssets ? '占已估值资产' : '占总资产'}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{rows.map(row => {
          const exposure = row.betaAdjusted;
          return <TableRow key={row.id} data-exposure-symbol={row.symbol}>
            <th scope="row" className="py-2 pl-4 pr-2 text-left font-medium whitespace-nowrap">
              {row.symbol}<span className="block text-xs font-normal text-muted-foreground">{row.account}</span>
            </th>
            <TableCell className={`text-right font-semibold tabular-nums ${exposureColor(exposure.btc, hidden)}`}>
              {exposure.btc === null ? '—' : hidden ? '**** BTC' : `${BTC_AMOUNT.format(exposure.btc)} BTC`}
            </TableCell>
            <TableCell><span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{row.kind === 'btc-option' && row.unit === '张' ? '币本位期权' : TYPES[row.kind]}</span></TableCell>
            <TableCell className="text-right tabular-nums">{positionQuantity(row, hidden)}</TableCell>
            <TableCell className="text-right tabular-nums">{row.bookValueUsd === null ? '—' : hidden ? '******' : WHOLE_DOLLARS.format(row.bookValueUsd)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {row.delta === null ? '—' : row.delta.toFixed(2)}
              {row.deltaSource === 'estimate' && <span title="Black–Scholes 估算，默认波动率 85%" className="ml-1 rounded bg-muted px-1 text-[10px] text-muted-foreground">est.</span>}
            </TableCell>
            <TableCell className="pr-4 text-right tabular-nums">{exposure.portfolioShare === null ? '—' : percentHidden ? '**%' : SHARE.format(exposure.portfolioShare)}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    )}
  </section>;
}

export function PortfolioExposure({ exposure, loading, partialAssets }: {
  exposure: PortfolioExposureData; loading: boolean; partialAssets: boolean;
}) {
  const { marketEquivalent, betaAdjusted, effectiveBeta, unavailableAccounts, unavailablePositions } = exposure;
  const incomplete = unavailableAccounts.length > 0 || unavailablePositions > 0;
  const estimatedAssets = partialAssets || unavailableAccounts.length > 0;
  const emptyMessage = loading ? '正在读取持仓' : incomplete ? '暂无可计算的 BTC 相关持仓' : '暂无 BTC 相关持仓';
  return <div className="min-w-0 space-y-3">
    <div className="grid items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto]">
      <SummaryCard title="BTC 净敞口（市值等值）" result={marketEquivalent} partialAssets={estimatedAssets} />
      <SummaryCard title="BTC 净敞口（含 MSTR 弹性）" result={betaAdjusted} partialAssets={estimatedAssets}
        description={`MSTR ${QUANTITY.format(effectiveBeta)}×`} />
      <BetaControl />
    </div>
    {(incomplete || estimatedAssets) && (marketEquivalent.btc !== null || !loading) && (
      <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer">{marketEquivalent.btc !== null ? '按可用数据计算' : '部分数据暂不可用'}</summary>
        <div className="mt-1 space-y-1 pl-3">
          {unavailableAccounts.length > 0 && <p>部分账户数据暂不可用（{unavailableAccounts.join('、')}）</p>}
          {unavailablePositions > 0 && <p>{unavailablePositions} 笔持仓缺少价格、数量或 Delta</p>}
          {estimatedAssets && <p>比例以当前可估值的资产合计为分母。</p>}
        </div>
      </details>
    )}
    <ExposureTable rows={exposure.rows} beta={effectiveBeta} emptyMessage={emptyMessage} partialAssets={estimatedAssets} />
  </div>;
}
