import { TokenIcon } from '@/components/dashboard/TokenIcon';
import { tokenIconUrl } from '@/lib/portfolio/assetIconSource';
import type { AllocationTarget } from '@/lib/accumulation/derive';
import { StockLogo } from './StockLogo';

export function PositionLogo({ market, symbol, iconSrc, iconSymbol }: AllocationTarget) {
  if (market !== 'CRYPTO') return <StockLogo market={market} symbol={iconSymbol ?? symbol} />;
  const fallback = /^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(symbol) ? tokenIconUrl(symbol) : undefined;
  return <TokenIcon symbol={symbol} src={iconSrc ?? fallback} fallbackSrc={iconSrc ? fallback : undefined} />;
}
