'use client';

import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { Download, Upload, Trash2, X } from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import {
  usePortfolioHistoryStore,
  type PortfolioSnapshot,
} from '@/stores/portfolioHistoryStore';
import { useCashFlowStore, netFlowInRange, type CashFlowEvent } from '@/stores/cashFlowStore';
import {
  useTradeStore,
  bucketTradesByDay,
  type TradeDayBucket,
} from '@/stores/tradeStore';
import { usePrivacyFormat } from '@/hooks/usePrivacyFormat';
import { exportHistoryCsv, parseHistoryCsv, timeWeightedReturnSeries, type HistoryRecording } from '@/lib/portfolio/history';
import { BenchmarkSettings, PortfolioBenchmarkComparison } from './PortfolioBenchmark';

const RANGES = [
  { id: 'hour', label: '小时', ms: 60 * 60 * 1000 },
  { id: 'day', label: '日', ms: 24 * 60 * 60 * 1000 },
  { id: 'week', label: '周', ms: 7 * 24 * 60 * 60 * 1000 },
  { id: 'month', label: '月', ms: 30 * 24 * 60 * 60 * 1000 },
  { id: 'quarter', label: '季', ms: 90 * 24 * 60 * 60 * 1000 },
  { id: 'year', label: '年', ms: 365 * 24 * 60 * 60 * 1000 },
] as const;

type RangeId = (typeof RANGES)[number]['id'];

interface DayBucket {
  timestamp: number;
  events: CashFlowEvent[];
  net: number; // signed: deposit positive, withdraw negative
}

type ChartPoint = PortfolioSnapshot & {
  bucket?: DayBucket;
  tradeBucket?: TradeDayBucket;
};

function dateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function bucketByDay(events: CashFlowEvent[]): DayBucket[] {
  const groups = new Map<string, CashFlowEvent[]>();
  for (const e of events) {
    const k = dateKey(e.timestamp);
    const arr = groups.get(k);
    if (arr) arr.push(e);
    else groups.set(k, [e]);
  }
  return [...groups.values()].map((es) => ({
    timestamp: es[0].timestamp,
    events: es.slice().sort((a, b) => a.timestamp - b.timestamp),
    net: es.reduce(
      (s, e) => s + (e.type === 'deposit' ? e.amount : -e.amount),
      0
    ),
  }));
}

function formatTime(ts: number, range: RangeId): string {
  const d = new Date(ts);
  if (range === 'hour') {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (range === 'day') {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (range === 'week') {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  if (range === 'year') {
    return d.toLocaleDateString([], { year: 'numeric', month: 'short' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function PortfolioChart({ recording }: { recording: HistoryRecording }) {
  const snapshots = usePortfolioHistoryStore((s) => s.snapshots);
  const removeSnapshot = usePortfolioHistoryStore((s) => s.removeSnapshot);
  const importSnapshots = usePortfolioHistoryStore((s) => s.importSnapshots);
  const cashFlowEvents = useCashFlowStore((s) => s.events);
  const trades = useTradeStore((s) => s.trades);
  const { fmtUsd, hidden, percentHidden } = usePrivacyFormat();
  const [range, setRange] = useState<RangeId>('month');
  const [selected, setSelected] = useState<PortfolioSnapshot | null>(null);
  const [mounted, setMounted] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const exportCsv = useCallback(() => {
    if (snapshots.length === 0) return;
    const csv = exportHistoryCsv(snapshots);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `portfolio-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [snapshots]);

  const handleImportCsv = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = reader.result as string;
        const parsed = parseHistoryCsv(text);
        if (parsed.length > 0) {
          importSnapshots(parsed);
        }
      };
      reader.readAsText(file);
      // reset so the same file can be re-imported
      e.target.value = '';
    },
    [importSnapshots]
  );

  const visibleSnapshots = useMemo(() => {
    const now = Date.now();
    const rangeMs = RANGES.find((r) => r.id === range)!.ms;
    const cutoff = now - rangeMs;
    return snapshots
      .filter((s) => s.timestamp >= cutoff)
      .sort((a, b) => a.timestamp - b.timestamp);
  }, [snapshots, range]);

  const portfolioReturns = useMemo(
    () => timeWeightedReturnSeries(visibleSnapshots, cashFlowEvents),
    [visibleSnapshots, cashFlowEvents],
  );
  const timeWeightedReturn = portfolioReturns?.at(-1);

  const data = useMemo<ChartPoint[]>(() => {
    const base = visibleSnapshots;
    if (base.length === 0) return base;

    const lo = base[0].timestamp;
    const hi = base[base.length - 1].timestamp;
    const cashBuckets = bucketByDay(
      cashFlowEvents.filter((e) => e.timestamp >= lo && e.timestamp <= hi)
    );
    const tradeBuckets = bucketTradesByDay(
      trades.filter((t) => t.timestamp >= lo && t.timestamp <= hi)
    );
    if (cashBuckets.length === 0 && tradeBuckets.length === 0) return base;

    // Interpolate a value on the snapshot curve for a given ts so bucket
    // markers land on the line rather than at 0.
    const valueAt = (ts: number): number => {
      let before: ChartPoint | null = null;
      let after: ChartPoint | null = null;
      for (const p of base) {
        if (p.timestamp <= ts) before = p;
        else {
          after = p;
          break;
        }
      }
      if (before && after) {
        const t = (ts - before.timestamp) / (after.timestamp - before.timestamp);
        return before.value + (after.value - before.value) * t;
      }
      if (before) return before.value;
      if (after) return after.value;
      return 0;
    };

    const augmented: ChartPoint[] = [...base];
    for (const bucket of cashBuckets) {
      augmented.push({
        timestamp: bucket.timestamp,
        value: valueAt(bucket.timestamp),
        bucket,
      });
    }
    for (const tb of tradeBuckets) {
      augmented.push({
        timestamp: tb.timestamp,
        value: valueAt(tb.timestamp),
        tradeBucket: tb,
      });
    }
    augmented.sort((a, b) => a.timestamp - b.timestamp);
    return augmented;
  }, [visibleSnapshots, cashFlowEvents, trades]);

  const lastSnapshot = snapshots.at(-1);
  const recordingNotice = recording.canRecord ? null : (
    <div role="status" data-history-recording-notice className={`mb-2 rounded-md border px-3 py-2 text-xs ${recording.status === 'blocked' ? 'border-warning/30 bg-warning/5 text-warning dark:text-warning classic:border-amber-500/30 classic:bg-amber-500/5 classic:text-amber-700 classic:dark:text-amber-400' : 'text-muted-foreground'}`}>
      <p>{recording.status === 'loading' ? '资产曲线等待数据加载完成' : '资产曲线暂停记录：部分资产尚无可用估值'}{lastSnapshot ? ` · 最近记录 ${new Date(lastSnapshot.timestamp).toLocaleString()}` : ''}</p>
      {recording.warnings.length > 0 || recording.blockers.length > 0 ? <details className="mt-1"><summary className="cursor-pointer">查看数据来源与原因</summary><ul className="mt-1 space-y-1 break-words">{[...recording.blockers, ...recording.warnings].map((reason) => <li key={reason}>{reason}</li>)}</ul></details> : null}
    </div>
  );

  if (!mounted) {
    return (
      <div className="mt-4">
        <div className="flex items-center justify-between mb-2">
          <div className="h-4 w-32 animate-pulse rounded bg-muted" />
          <div className="h-5 w-48 animate-pulse rounded bg-muted" />
        </div>
        <div className="h-[200px] animate-pulse rounded-lg bg-muted" />
      </div>
    );
  }

  if (snapshots.length < 2) {
    return (
      <div className="mt-4">
        {recordingNotice}
        <div className="mb-2 flex justify-end"><BenchmarkSettings /></div>
        <div className="flex items-center justify-center rounded-lg border border-dashed p-6 text-sm text-muted-foreground">数据记录中，至少需要两个数据点才能生成图表</div>
      </div>
    );
  }

  // Calculate value change
  const change = data.length >= 2 ? data[data.length - 1].value - data[0].value : 0;
  const isPositive = change >= 0;

  // Cash flow within visible range
  const rangeStart = data.length >= 2 ? data[0].timestamp : 0;
  const rangeEnd = data.length >= 2 ? data[data.length - 1].timestamp : 0;
  const netFlow = netFlowInRange(cashFlowEvents, rangeStart, rangeEnd);
  // Real performance = raw change minus net flow (deposits inflate value, withdrawals deflate it)
  const adjustedChange = change - netFlow;
  const isAdjustedPositive = adjustedChange >= 0;
  const visibleEvents = cashFlowEvents.filter(
    (e) => e.timestamp >= rangeStart && e.timestamp <= rangeEnd
  );
  const visibleBuckets = bucketByDay(visibleEvents);
  const hasFlow = visibleEvents.length > 0;
  const returnPercent = timeWeightedReturn ? timeWeightedReturn.rate * 100 : null;
  const formattedReturn = returnPercent === null
    ? '—'
    : `${returnPercent > 0 ? '+' : ''}${returnPercent.toFixed(2)}%`;
  const visibleTradeBuckets = bucketTradesByDay(
    trades.filter((t) => t.timestamp >= rangeStart && t.timestamp <= rangeEnd)
  );

  // Compute Y-axis domain with padding
  const values = data.map((d) => d.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const padding = (maxVal - minVal) * 0.1 || Math.abs(maxVal) * 0.01 || 1;
  const yDomain: [number, number] = [
    minVal - padding,
    maxVal + padding,
  ];

  return (
    <div className="mt-4">
      {recordingNotice}
      {!recording.canRecord && data.some((point) => point.quality === 'estimated') ? <p className="mb-2 text-xs text-warning dark:text-warning classic:text-amber-700 classic:dark:text-amber-400">此区间含估算记录，涨跌可能受到缓存或部分数据影响。</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          {data.length >= 2 && (
            <span className={isPositive ? 'text-positive classic:text-green-500' : 'text-negative classic:text-red-500'}>
              {hidden ? '******' : `${isPositive ? '+' : ''}${fmtUsd(change)}`}
            </span>
          )}
          {data.length >= 2 && hasFlow && !percentHidden && (
            <span
              className={`text-xs px-1.5 py-0.5 rounded border ${
                isAdjustedPositive
                  ? 'text-positive border-positive/30 classic:text-green-600 classic:border-green-500/30'
                  : 'text-negative border-negative/30 classic:text-red-600 classic:border-red-500/30'
              }`}
              title={`已扣除区间内 ${netFlow >= 0 ? '净流入' : '净流出'} ${fmtUsd(Math.abs(netFlow))}`}
            >
              调整后 {hidden ? '******' : `${isAdjustedPositive ? '+' : ''}${fmtUsd(adjustedChange)}`}
            </span>
          )}
          {visibleSnapshots.length >= 2 && (
            <span
              className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground"
              title={returnPercent === null
                ? '部分子区间的净资产或投入资本无法计算有效收益率'
                : '连乘相邻快照之间的收益率。出入金时点缺少快照时，按资金在子区间内的停留时间加权估算。'}
            >
              时间加权收益率{!percentHidden && timeWeightedReturn?.estimated ? '（估算）' : ''} {percentHidden ? '**%' : formattedReturn}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BenchmarkSettings />
          <div className="flex gap-1">
            {RANGES.map((r) => (
              <button
                key={r.id}
                onClick={() => setRange(r.id)}
                className={`px-2 py-0.5 text-xs rounded transition-colors ${
                  range === r.id
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-secondary'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => fileInputRef.current?.click()}
            title="导入 CSV"
            className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
          >
            <Upload className="h-3.5 w-3.5" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv"
            className="hidden"
            onChange={handleImportCsv}
          />
          <button
            onClick={exportCsv}
            title="导出 CSV"
            className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {selected && (
        <div className="flex items-center justify-between rounded-md border bg-popover px-3 py-1.5 mb-2 text-sm">
          <div className="flex items-center gap-3">
            <span className="text-muted-foreground">{new Date(selected.timestamp).toLocaleString()}</span>
            <span className="font-semibold">{fmtUsd(selected.value)}</span>
            {selected.quality === 'estimated' ? <span className="text-xs text-warning dark:text-warning classic:text-amber-700 classic:dark:text-amber-400" title={selected.warnings?.join('；')}>估算记录</span> : null}
          </div>
          <div className="flex items-center gap-1">
            <button
              className="flex items-center gap-1 px-2 py-0.5 text-xs text-negative hover:bg-negative/10 rounded transition-colors classic:text-red-500 classic:hover:bg-red-500/10"
              onClick={() => {
                removeSnapshot(selected.timestamp);
                setSelected(null);
              }}
            >
              <Trash2 className="h-3 w-3" />
              删除
            </button>
            <button
              className="p-0.5 text-muted-foreground hover:text-foreground rounded transition-colors"
              onClick={() => setSelected(null)}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {data.length < 2 ? (
        <div className="flex items-center justify-center rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          该时间范围内数据不足
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={200}>
          <AreaChart data={data}>
            <defs>
              <linearGradient id="valueGradient" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor={isAdjustedPositive ? 'var(--portfolio-positive)' : 'var(--portfolio-negative)'}
                  stopOpacity={0.2}
                />
                <stop
                  offset="100%"
                  stopColor={isAdjustedPositive ? 'var(--portfolio-positive)' : 'var(--portfolio-negative)'}
                  stopOpacity={0}
                />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} />
            <XAxis
              dataKey="timestamp"
              tickFormatter={(ts: number) => formatTime(ts, range)}
              tick={{ fontSize: 11 }}
              stroke="var(--muted-foreground)"
              tickLine={false}
              axisLine={false}
            />
            <YAxis
              domain={yDomain}
              tickFormatter={(v: number) => fmtUsd(v)}
              tick={{ fontSize: 11 }}
              stroke="var(--muted-foreground)"
              tickLine={false}
              axisLine={false}
              width={hidden ? 60 : 90}
            />
            <Tooltip
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const point = payload[0].payload as ChartPoint;
                if (point.bucket) {
                  const b = point.bucket;
                  const netPositive = b.net >= 0;
                  return (
                    <div className="rounded-md border bg-popover px-3 py-2 text-sm shadow-md">
                      <p className="text-muted-foreground text-xs">
                        {new Date(b.timestamp).toLocaleDateString()} · {b.events.length} 笔
                      </p>
                      <p
                        className="font-semibold"
                        style={{ color: netPositive ? 'var(--portfolio-positive)' : 'var(--portfolio-negative)' }}
                      >
                        净 {netPositive ? '+' : ''}{fmtUsd(b.net)}
                      </p>
                      <div className="mt-1.5 space-y-0.5">
                        {b.events.map((ev) => {
                          const isWithdraw = ev.type === 'withdraw';
                          return (
                            <div
                              key={ev.id}
                              className="text-xs"
                              style={{ color: isWithdraw ? 'var(--portfolio-negative)' : 'var(--portfolio-positive)' }}
                            >
                              {isWithdraw ? '↓ 提现' : '↑ 充值'} {fmtUsd(ev.amount)}
                              {ev.note && (
                                <span className="text-muted-foreground ml-1">
                                  · {ev.note}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                }
                if (point.tradeBucket) {
                  const tb = point.tradeBucket;
                  const netBuy = tb.netUsd >= 0;
                  const netColor =
                    Math.abs(tb.netUsd) < 1
                      ? 'var(--portfolio-neutral)'
                      : netBuy
                        ? 'var(--portfolio-positive)'
                        : 'var(--portfolio-negative)';
                  return (
                    <div className="rounded-md border bg-popover px-3 py-2 text-sm shadow-md max-w-[280px]">
                      <p className="text-muted-foreground text-xs">
                        {new Date(tb.timestamp).toLocaleDateString()} ·{' '}
                        {tb.totalCount} 笔交易（买 {tb.buyCount} / 卖 {tb.sellCount}）
                      </p>
                      <p className="font-semibold" style={{ color: netColor }}>
                        净 {netBuy ? '+' : ''}
                        {fmtUsd(tb.netUsd)}
                      </p>
                      <div className="mt-1.5 space-y-0.5">
                        {tb.trades.map((t) => {
                          const isBuy = t.direction === 'buy';
                          return (
                            <div
                              key={t.id}
                              className="text-xs flex items-baseline gap-1.5"
                              style={{ color: isBuy ? 'var(--portfolio-positive)' : 'var(--portfolio-negative)' }}
                            >
                              <span>{isBuy ? '↑ 买' : '↓ 卖'}</span>
                              <span className="text-foreground font-medium">
                                {t.symbol}
                              </span>
                              <span className="text-muted-foreground">
                                {t.quantity} × {t.price} {t.currency}
                              </span>
                              <span className="ml-auto tabular-nums">
                                {isBuy ? '+' : '-'}
                                {fmtUsd(t.usdValue)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                }
                return (
                  <div className="rounded-md border bg-popover px-3 py-2 text-sm shadow-md">
                    <p className="text-muted-foreground">
                      {new Date(point.timestamp).toLocaleString()}
                    </p>
                    <p className="font-semibold">{fmtUsd(point.value)}</p>
                    {point.quality === 'estimated' ? <p className="mt-1 max-w-xs text-xs text-warning dark:text-warning classic:text-amber-700 classic:dark:text-amber-400">估算记录：{point.warnings?.join('；')}</p> : null}
                    <p className="text-xs text-muted-foreground mt-1">点击选中以删除</p>
                  </div>
                );
              }}
            />
            <Area
              type="monotone"
              dataKey="value"
              stroke={isAdjustedPositive ? 'var(--portfolio-positive)' : 'var(--portfolio-negative)'}
              strokeWidth={2}
              fill="url(#valueGradient)"
              dot={false}
              activeDot={{
                r: 4,
                cursor: 'pointer',
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                onClick: (_: any, e: any) => {
                  const p = e?.payload as ChartPoint | undefined;
                  if (p && !p.bucket) setSelected(p as PortfolioSnapshot);
                },
              }}
            />
            {visibleBuckets.map((b) => {
              const netPositive = b.net >= 0;
              const color = netPositive ? 'var(--portfolio-positive)' : 'var(--portfolio-negative)';
              const sign = netPositive ? '↑' : '↓';
              const abs = Math.abs(b.net);
              const amountLabel =
                abs >= 1000 ? `${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1)}k` : `${abs}`;
              const tag =
                b.events.length > 1 ? `${sign}$${amountLabel} (${b.events.length})` : `${sign}$${amountLabel}`;
              return (
                <ReferenceLine
                  key={`cash-${dateKey(b.timestamp)}`}
                  x={b.timestamp}
                  stroke={color}
                  strokeDasharray="3 3"
                  strokeOpacity={0.7}
                  label={{
                    value: tag,
                    position: 'top',
                    fontSize: 10,
                    fill: color,
                  }}
                />
              );
            })}
            {visibleTradeBuckets.map((tb) => {
              const balanced = Math.abs(tb.netUsd) < 1;
              const netBuy = tb.netUsd >= 0;
              const color = balanced
                ? 'var(--portfolio-neutral)'
                : netBuy
                  ? 'var(--portfolio-positive)'
                  : 'var(--portfolio-negative)';
              // Distinguish trade lines from cash-flow lines: dotted instead
              // of dashed, label sits at the BOTTOM of the chart, no $ amount
              // (just direction arrow + count) to keep visual quiet.
              const arrow = balanced ? '·' : netBuy ? '↑' : '↓';
              const tag = `${arrow}${tb.totalCount}`;
              return (
                <ReferenceLine
                  key={`trade-${dateKey(tb.timestamp)}`}
                  x={tb.timestamp}
                  stroke={color}
                  strokeDasharray="1 4"
                  strokeOpacity={0.6}
                  label={{
                    value: tag,
                    position: 'bottom',
                    fontSize: 10,
                    fill: color,
                  }}
                />
              );
            })}
          </AreaChart>
        </ResponsiveContainer>
      )}
      {!percentHidden && <PortfolioBenchmarkComparison portfolio={portfolioReturns} />}
    </div>
  );
}
