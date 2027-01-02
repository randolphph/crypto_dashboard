'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  BENCHMARK_GROUPS,
  BENCHMARK_INSTRUMENTS,
  calculateBenchmarkComparison,
  parseBenchmarkWeights,
  utcDay,
  type BenchmarkHistory,
  type BenchmarkWeights,
  type BenchmarkId,
} from '@/lib/portfolio/benchmark';
import type { TimeWeightedReturnPoint } from '@/lib/portfolio/history';
import { usePortfolioBenchmarkStore } from '@/stores/portfolioBenchmarkStore';

type WeightFields = Partial<Record<BenchmarkId, string>>;

function formatPercent(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

export function BenchmarkSettings() {
  const weights = usePortfolioBenchmarkStore((state) => state.weights);
  const setWeights = usePortfolioBenchmarkStore((state) => state.setWeights);
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<WeightFields>({});
  const draft: BenchmarkWeights = Object.fromEntries(
    Object.entries(fields).map(([id, value]) => [id, Number(value)]),
  );
  const total = Object.values(draft).reduce((sum, weight) => sum + weight, 0);
  const validWeights = parseBenchmarkWeights(draft);

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setFields(Object.fromEntries(Object.entries(weights ?? {}).map(([id, weight]) => [id, String(weight)])));
    }
    setOpen(nextOpen);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        {weights ? '编辑基准' : '设置比较基准'}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>设置比较基准</DialogTitle>
          <DialogDescription>为选中的指数或币种填写权重，合计须为 100%。其余可以留空。</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!validWeights) return;
            setWeights(validWeights);
            setOpen(false);
          }}
        >
          <div className="grid gap-5 sm:grid-cols-2">
            {BENCHMARK_GROUPS.map(({ label, instruments }) => (
              <fieldset key={label} className="min-w-0 space-y-2">
                <legend className="mb-2 text-xs font-medium text-muted-foreground">{label}</legend>
                {instruments.map(({ id, label: name }) => (
                  <label key={id} className="flex items-center justify-between gap-2">
                    <span>{name}</span>
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step={0.01}
                        inputMode="decimal"
                        aria-label={`${name}权重（%）`}
                        value={fields[id] ?? ''}
                        onChange={(event) => setFields((previous) => ({ ...previous, [id]: event.target.value }))}
                        placeholder="0"
                        className="w-20 text-right tabular-nums"
                      />
                      %
                    </span>
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <p role="status" className="text-xs text-muted-foreground">
            权重合计 <span className="font-medium tabular-nums text-foreground">{total.toFixed(2)}%</span> / 100%
          </p>
          <DialogFooter>
            {weights && (
              <Button type="button" variant="outline" onClick={() => { setWeights(null); setOpen(false); }}>
                移除基准
              </Button>
            )}
            <Button type="submit" disabled={!validWeights}>保存基准</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PortfolioBenchmarkComparison({ portfolio }: {
  portfolio: TimeWeightedReturnPoint[] | null;
}) {
  const weights = usePortfolioBenchmarkStore((state) => state.weights);
  const active = BENCHMARK_INSTRUMENTS.filter(({ id }) => weights?.[id]);
  const ids = active.map(({ id }) => id).join(',');
  const spansDays = portfolio && utcDay(portfolio[0].timestamp) < utcDay(portfolio[portfolio.length - 1].timestamp);
  const history = useQuery<BenchmarkHistory>({
    queryKey: ['portfolio-benchmark', ids],
    enabled: Boolean(ids && spansDays),
    staleTime: 30 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/benchmark?ids=${encodeURIComponent(ids)}`, { signal });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(response.status === 503 && body?.error ? body.error : '暂时无法获取基准行情');
      }
      return response.json();
    },
  });
  const data = useMemo(() => (
    portfolio && weights && history.data ? calculateBenchmarkComparison(portfolio, weights, history.data) : null
  ), [portfolio, weights, history.data]);

  if (!weights) return null;
  const last = data?.at(-1);

  return (
    <section aria-label="收益对比" className="mt-4 min-w-0 rounded-lg border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">收益对比</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {active.map(({ id, label }) => `${label} ${weights[id]}%`).join(' · ')}
          </p>
        </div>
        {last && (
          <p className="text-xs tabular-nums text-muted-foreground">
            相对基准 <span className="font-medium text-foreground">
              {last.portfolioPercent - last.benchmarkPercent >= 0 ? '+' : ''}
              {(last.portfolioPercent - last.benchmarkPercent).toFixed(2)} 个百分点
            </span>
          </p>
        )}
      </div>
      {!portfolio ? (
        <p className="mt-3 text-xs text-muted-foreground">当前区间缺少可计算的资产收益，请尝试切换时间范围。</p>
      ) : !spansDays ? (
        <p className="mt-3 text-xs text-muted-foreground">基准使用日线，请选择包含至少两天资产快照的区间。</p>
      ) : history.isPending ? (
        <p role="status" className="mt-3 text-xs text-muted-foreground">正在加载基准行情</p>
      ) : history.isError ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="status" className="text-xs text-muted-foreground">{history.error.message}</p>
          <Button size="sm" variant="outline" onClick={() => void history.refetch()} disabled={history.isFetching}>重试</Button>
        </div>
      ) : !data || !last ? (
        <p className="mt-3 text-xs text-muted-foreground">基准标的或汇率缺少当前区间的历史数据。</p>
      ) : (
        <>
          <div className="my-3 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
            <span><span aria-hidden className="mr-1.5 inline-block w-4 border-t-2 border-chart-1 align-middle" />我的收益{last.estimated ? '（估算）' : ''} {formatPercent(last.portfolioPercent)}</span>
            <span><span aria-hidden className="mr-1.5 inline-block w-4 border-t-2 border-dashed border-chart-2 align-middle" />比较基准 {formatPercent(last.benchmarkPercent)}</span>
          </div>
          <ResponsiveContainer width="100%" height={200} minWidth={0}>
            <LineChart data={data}>
              <CartesianGrid vertical={false} stroke="var(--border)" opacity={0.5} />
              <XAxis dataKey="timestamp" type="number" domain={['dataMin', 'dataMax']} tickFormatter={formatDate} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={30} />
              <YAxis tickFormatter={(value: number) => `${value}%`} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={50} />
              <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.5} />
              <Tooltip
                labelFormatter={(timestamp) => new Date(Number(timestamp)).toLocaleString('zh-CN')}
                formatter={(value) => formatPercent(Number(value))}
                contentStyle={{ background: 'var(--popover)', color: 'var(--popover-foreground)', borderColor: 'var(--border)', borderRadius: 8 }}
              />
              <Line name="我的收益" dataKey="portfolioPercent" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line name="比较基准" dataKey="benchmarkPercent" stroke="var(--chart-2)" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        基准按已完成的 UTC 日线计算美元价格收益，每日按设定权重再平衡，休市沿用最近收盘价。指数收益不含股息。
        {weights.btc ? 'BTC 优先使用币安 BTC/USDT，按 1 USDT ≈ 1 USD 计算，备用为 Yahoo BTC/USD。' : ''}
      </p>
    </section>
  );
}
