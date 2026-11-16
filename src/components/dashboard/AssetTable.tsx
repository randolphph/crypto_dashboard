'use client';

import { usePrivacyFormat } from '@/hooks/usePrivacyFormat';
import { TokenIcon } from './TokenIcon';
import type { AssetBalance } from '@/types/common';
import type { AssetLocation } from '@/lib/portfolio/assetStockMapping';
import { AssetCategorySelect } from './AssetCategorySelect';
import { balanceCategoryKey, defaultBalanceCategory } from '@/lib/portfolio/assetCategories';
import { assetIconSource } from '@/lib/portfolio/assetIconSource';
import { ExchangeCostEditor } from './ExchangeCostEditor';
import { valueAcquisitionCost, SPOT_ACCOUNTS } from '@/lib/portfolio/acquisitionCost';
import { StockCostEditor, StockCostPnl } from './StockCostEditor';

interface AssetTableProps {
  balances: AssetBalance[];
  location?: AssetLocation;
}

export function AssetTable({ balances, location }: AssetTableProps) {
  const { fmtUsd, fmtCrypto } = usePrivacyFormat();
  const sorted = [...balances].sort((a, b) => b.usdValue - a.usdValue);
  const exchangeCosts = location?.source === 'okx' || location?.source === 'binance' && SPOT_ACCOUNTS.has(location.account);
  const showStockCosts = !!location && balances.some(item => !!item.stockSymbol && !item.dedupedToDefi);

  const showCosts = showStockCosts || exchangeCosts;

  if (sorted.length === 0) {
    return (
      <p className="py-4 text-center text-sm text-muted-foreground">
        暂无资产数据
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="pb-2 font-medium">资产</th>
            <th className="pb-2 text-right font-medium">数量</th>
            {showCosts && <><th className="pb-2 text-right font-medium">{exchangeCosts ? '成本价 (USD)' : '买入价 (USD)'}</th><th className="pb-2 text-right font-medium">浮动盈亏</th></>}
            <th className="pb-2 text-right font-medium">价值 (USD)</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((item) => (
            <tr
              key={`${item.chainId ?? ''}:${item.tokenAddress ?? item.asset}`}
              className={`border-b last:border-0 ${item.dedupedToDefi ? 'text-muted-foreground' : ''}`}
            >
              <td className="py-2 font-medium">
                <span className="inline-flex flex-wrap items-center gap-2">
                  <TokenIcon {...assetIconSource(item)} symbol={item.asset} />
                  <span>{item.asset}</span>
                  {location && !item.dedupedToDefi && <AssetCategorySelect assetId={balanceCategoryKey(location, item)} label={item.asset} nativeCryptoSymbol={item.asset} defaultCategoryId={defaultBalanceCategory(item, location.source !== 'binance' || ['现货','理财','资金账户'].includes(location.account))} />}
                  {item.dedupedToDefi && (
                    <span
                      className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                      title={item.exclusionReason === 'aave-receipt'
                        ? 'aToken 是 Aave 存款凭证，不计入钱包资产或总资产'
                        : '该代币的价值已计入下方 DeFi 持仓，不重复加总'}
                    >
                      {item.exclusionReason === 'aave-receipt' ? '不计入资产' : '已计入 DeFi'}
                    </span>
                  )}
                </span>
              </td>
              <td className="py-2 text-right tabular-nums">
                {fmtCrypto(item.amount)}
              </td>
              {showCosts && <td className="py-2 text-right tabular-nums">
                {item.stockSymbol && location && !item.dedupedToDefi ? <StockCostEditor assetId={balanceCategoryKey(location, item)} symbol={item.stockSymbol} label={item.asset} amount={item.amount} valueUsd={item.usdValue} incomplete={item.valuationIncomplete} autoCost={exchangeCosts ? item.acquisitionCost : undefined} /> : exchangeCosts && location && !item.dedupedToDefi ? <ExchangeCostEditor exchange={location.source === 'binance' ? 'binance' : 'okx'} balance={item} assetId={balanceCategoryKey(location, item)} /> : <span className="text-muted-foreground">—</span>}
              </td>}
              {showCosts && <td className="py-2 text-right tabular-nums"><StockCostPnl cost={item.stockCost ?? valueAcquisitionCost(item)} /></td>}
              <td className="py-2 text-right tabular-nums">
                {item.valuationIncomplete ? (
                  <span className="text-muted-foreground" title="缺少行情，未估值部分暂未计入总资产">
                    {item.usdValue > 0 ? `${fmtUsd(item.usdValue)} + 待估值` : '待估值'}
                  </span>
                ) : fmtUsd(item.usdValue)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
