import type { ComponentProps, ReactNode } from 'react';
import type { FundingOverview as FundingData } from '@/lib/accumulation/derive';
import { FundingOverview } from './FundingOverview';
import { SectorDonut } from './SectorDonut';

export function AllocationOverview({ funding, targetPortfolioShare, onOpenSettings, sidebar, ...chart }: ComponentProps<typeof SectorDonut> & {
  funding: FundingData;
  targetPortfolioShare: number;
  onOpenSettings: () => void;
  sidebar?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-[12rem_minmax(0,36rem)_12rem] lg:justify-center">
      <FundingOverview funding={funding} targetPortfolioShare={targetPortfolioShare}
        onOpenSettings={onOpenSettings} portfolio={chart.portfolio} />
      <div className="flex min-w-0 justify-center overflow-x-clip">
        <SectorDonut {...chart} />
      </div>
      <div>{sidebar}</div>
    </div>
  );
}
