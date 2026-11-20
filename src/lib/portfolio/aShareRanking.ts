import type { EnrichedPosition, FxRates } from '@/types/stocks';

export function buildAShareRanking(positions: EnrichedPosition[], fx?: Pick<FxRates, 'hkdUsd' | 'cnyUsd'>) {
  const holdings = positions.filter(p => p.broker === 'ths' && Number.isFinite(p.shares) && p.shares !== 0);
  const valued = holdings.filter(p => p.kind !== 'option'
    && Number.isFinite(p.marketValue) && p.marketValue >= 0 && Number.isFinite(p.price)
    && (p.price > 0 || p.price === 0 && (p.priceStatus === 'ok' || p.priceStatus === 'closed')));
  const hkdToCny = fx && fx.hkdUsd > 0 && fx.cnyUsd > 0 ? fx.hkdUsd / fx.cnyUsd : NaN;
  const hasHkdRate = Number.isFinite(hkdToCny) && hkdToCny > 0;
  let missingFxCount = 0;
  const ranked: Array<{ position: EnrichedPosition; valueCny: number }> = [];
  for (const position of valued) {
    if (position.market === 'A' && position.currency === 'CNY') {
      ranked.push({ position, valueCny: position.marketValue });
    } else if (position.market === 'HK' && position.currency === 'HKD') {
      if (!hasHkdRate) {
        missingFxCount++;
        continue;
      }
      const valueCny = position.marketValue * hkdToCny;
      if (Number.isFinite(valueCny)) ranked.push({ position, valueCny });
    }
  }
  ranked.sort((a, b) => b.valueCny - a.valueCny || a.position.id.localeCompare(b.position.id));
  const total = ranked.reduce((sum, row) => sum + row.valueCny, 0);
  const maximum = ranked[0]?.valueCny ?? 0;
  const roughUnit = maximum > 0 ? maximum / 40 : 1;
  const power = 10 ** Math.floor(Math.log10(roughUnit));
  const unit = Math.max(.01, [1, 2, 2.5, 5, 10].map(n => n * power).find(n => n >= roughUnit)!);
  const slots = Math.max(1, Math.ceil(maximum / unit));
  const rows = ranked.map(row => {
    const units = row.valueCny / unit;
    return { ...row, share: total > 0 ? row.valueCny / total * 100 : 0,
      ticks: Array.from({ length: Math.ceil(units) }, (_, index) => Math.min(1, units - index)) };
  });
  const included = new Set(ranked.map(row => row.position));
  return { rows, total, unit, slots, missingFxCount, omitted: holdings.filter(p => !included.has(p)) };
}
