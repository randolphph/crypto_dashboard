'use client';

import { useState } from 'react';
import { Check } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { CRYPTO_ASSET_NAMES, CRYPTO_ASSET_SYMBOLS, normalizeCryptoSymbol } from '@/lib/portfolio/cryptoAssets';
import { tokenIconUrl } from '@/lib/portfolio/assetIconSource';
import { TokenIcon } from './TokenIcon';
import { cn } from '@/lib/utils';

export function CryptoAssetPicker({ value, onChange }: { value: string; onChange: (symbol: string) => void }) {
  const [search, setSearch] = useState('');
  const needle = search.trim().toUpperCase();
  const symbols = [...new Set([...(value ? [value] : []), ...CRYPTO_ASSET_SYMBOLS])].filter(symbol => `${symbol} ${CRYPTO_ASSET_NAMES[symbol] ?? ''}`.toUpperCase().includes(needle));
  let custom: string | undefined;
  try { if (needle && !CRYPTO_ASSET_SYMBOLS.includes(needle) && needle !== value) custom = normalizeCryptoSymbol(needle); } catch { /* Search terms can contain names rather than ticker symbols. */ }
  return <div className="space-y-3">
    <Input aria-label="搜索加密资产" placeholder="搜索代码或名称，例如 BTC、ETH、比特币" value={search} autoFocus maxLength={40} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); const next = symbols.find(symbol => symbol === needle) ?? symbols[0] ?? custom; if (next) onChange(next); } }} />
    <div aria-label="加密资产选项" className="max-h-56 space-y-1 overflow-y-auto overscroll-contain rounded-lg border p-1">
      {!needle && <button type="button" aria-pressed={!value} onClick={() => onChange('')} className={cn('flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', !value ? 'bg-accent' : 'hover:bg-muted')}>不关联具体币种{!value && <Check className="h-3.5 w-3.5" />}</button>}
      {symbols.map(symbol => <button type="button" key={symbol} aria-label={`选择 ${symbol}`} aria-pressed={value === symbol} onClick={() => onChange(symbol)} className={cn('flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', value === symbol ? 'bg-accent' : 'hover:bg-muted')}>
        <span className="flex min-w-0 items-center gap-2"><TokenIcon symbol={symbol} src={tokenIconUrl(symbol)} /><span className="text-sm font-medium">{symbol}</span>{CRYPTO_ASSET_NAMES[symbol] && <span className="truncate text-xs text-muted-foreground">{CRYPTO_ASSET_NAMES[symbol]}</span>}</span>{value === symbol && <Check className="h-3.5 w-3.5 shrink-0" />}
      </button>)}
      {custom && <button type="button" aria-label={`使用自定义币种 ${custom}`} onClick={() => onChange(custom!)} className="w-full rounded-md px-2.5 py-2 text-left text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">使用币种代码 {custom}</button>}
      {symbols.length === 0 && !custom && <p className="px-2.5 py-4 text-center text-xs text-muted-foreground">没有匹配的币种，可输入币种代码。</p>}
    </div>
    {value && <p className="text-xs text-muted-foreground">已选择 <span className="font-medium text-foreground">{value}</span></p>}
  </div>;
}
