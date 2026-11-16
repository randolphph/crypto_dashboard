'use client';

import { useState } from 'react';
import { useAssetCategoryStore } from '@/stores/assetCategoryStore';
import { useAssetStockMappingStore } from '@/stores/assetStockMappingStore';
import { CryptoAssetPicker } from './CryptoAssetPicker';
import { CRYPTO_CATEGORY_ID, knownCryptoSymbol } from '@/lib/portfolio/cryptoAssets';
import { resolveAssetCategory, US_STOCK_CATEGORY_ID } from '@/lib/portfolio/assetCategories';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { CategoryDropdown } from './CategoryDropdown';

export function AssetCategorySelect({ assetId, label, defaultCategoryId, nativeStockSymbol, nativeCryptoSymbol, compact = false }: { assetId: string; label: string; defaultCategoryId?: string; nativeStockSymbol?: string; nativeCryptoSymbol?: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'stock' | 'crypto'>('stock');
  const [symbol, setSymbol] = useState('');
  const [error, setError] = useState('');
  const categories = useAssetCategoryStore((s) => s.categories);
  const redirects = useAssetCategoryStore((s) => s.redirects);
  const defaultId = useAssetCategoryStore((s) => s.defaultCategoryId);
  const assignment = useAssetCategoryStore((s) => s.assignments[assetId]);
  const cryptoSymbol = useAssetCategoryStore(s => s.cryptoSymbols?.[assetId]);
  const assignCrypto = useAssetCategoryStore(s => s.assignCryptoAsset);
  const savedSymbol = useAssetCategoryStore((s) => s.usStockSymbols?.[assetId]);
  const legacySymbol = useAssetStockMappingStore((s) => assetId.startsWith('balance:') ? s.mappings.find((entry) => entry.key === assetId.slice(8))?.symbol : undefined);
  const assign = useAssetCategoryStore((s) => s.assignCategory);
  const config = { categories, redirects, defaultCategoryId: defaultId, assignments: assignment ? { [assetId]: assignment } : {} };
  const value = resolveAssetCategory(config, assetId, defaultCategoryId);
  const known = nativeStockSymbol ?? savedSymbol ?? legacySymbol;
  const openAssociation = () => { setSymbol(known ?? ''); setError(''); setMode('stock'); setOpen(true); };
  const openCrypto = () => { setSymbol(cryptoSymbol ?? knownCryptoSymbol(nativeCryptoSymbol) ?? ''); setError(''); setMode('crypto'); setOpen(true); };
  return <span className={`inline-flex max-w-full items-center gap-1 ${compact ? 'min-w-0 shrink-0 flex-nowrap' : 'flex-wrap'}`}>
    <CategoryDropdown compact={compact} label={`${label} 的分类`} value={value} categories={categories} onValueChange={(categoryId) => {
      if (categoryId === CRYPTO_CATEGORY_ID) { openCrypto(); return; }
      if (categoryId === US_STOCK_CATEGORY_ID && !nativeStockSymbol) { openAssociation(); return; }
      assign(assetId, categoryId, nativeStockSymbol);
    }} />
    {value === US_STOCK_CATEGORY_ID && !nativeStockSymbol && <button type="button" aria-label={`关联 ${label} 的美股代码`} className={`shrink-0 rounded-md text-xs font-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? 'h-5 max-w-16 truncate px-1 text-[10px]' : 'px-1.5 py-1'}`} onClick={openAssociation}>{known ?? '关联代码'}</button>}
    {value === CRYPTO_CATEGORY_ID && <button type="button" aria-label={`关联 ${label} 的加密资产`} className={`shrink-0 rounded-md font-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? 'h-5 max-w-16 truncate px-1 text-[10px]' : 'px-1.5 py-1 text-xs'}`} onClick={openCrypto}>{cryptoSymbol ?? '关联币种'}</button>}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader><DialogTitle>{mode === 'crypto' ? '关联加密资产' : '关联美股'} · {label}</DialogTitle></DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); try { if (mode === 'crypto') assignCrypto(assetId, symbol); else assign(assetId, US_STOCK_CATEGORY_ID, symbol); setOpen(false); } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败'); } }}>
          {mode === 'crypto' ? <>
            <p className="text-xs text-muted-foreground">关联后在资产分布中按币种合并展示，金额仍使用原资产估值。</p>
            <CryptoAssetPicker value={symbol} onChange={setSymbol} />
          </> : <>
            <p className="text-sm text-muted-foreground">选择美股分类需关联对应代码。数量和估值仍使用原资产口径。</p>
            <label className="block space-y-2 text-sm">对应美股代码<Input value={symbol} onChange={(event) => setSymbol(event.target.value)} placeholder="例如 NVDA" maxLength={20} autoFocus /></label>
          </>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setOpen(false)}>取消</Button><Button type="submit">保存并关联</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  </span>;
}
