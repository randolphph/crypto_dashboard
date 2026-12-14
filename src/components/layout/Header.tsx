'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useRef } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Activity, BarChart3, Bitcoin, Check, ChevronDown, RadioTower, Target, Settings, ScrollText, type LucideIcon } from 'lucide-react';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import { PrivacyToggle } from '@/components/common/PrivacyToggle';
import { RefreshControl } from '@/components/dashboard/RefreshControl';
import { FxBadge } from '@/components/layout/FxBadge';
import { WalletStatus } from '@/components/auth/WalletStatus';
import { cn } from '@/lib/utils';

const navItems = [
  { href: '/', label: '资产看板', icon: BarChart3 },
  { href: '/monitoring', label: '监控', icon: Activity },
  { href: '/copy-trading', label: '量化跟单', icon: RadioTower },
  { href: '/transactions', label: '交易账本', icon: ScrollText },
];

const positionItems = [
  { href: '/accumulation', label: 'AI 仓位', icon: Target },
  { href: '/crypto', label: 'Crypto 仓位', icon: Bitcoin },
];

const navItemClass = 'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-3';
const navItemState = (active: boolean) => active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground';

function NavLink({ href, label, icon: Icon, active }: { href: string; label: string; icon: LucideIcon; active: boolean }) {
  return (
    <Link href={href} title={label} aria-label={label} aria-current={active ? 'page' : undefined} className={cn(navItemClass, navItemState(active))}>
      <Icon aria-hidden="true" className="h-4 w-4" />
      <span className="hidden xl:inline">{label}</span>
    </Link>
  );
}

function PositionMenu({ pathname }: { pathname: string }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const active = positionItems.some(item => item.href === pathname);

  return (
    <Menu.Root modal={false} onOpenChange={(open, { reason }) => {
      if (!open && reason === 'escape-key') requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    }}>
      <Menu.Trigger ref={triggerRef} aria-label="仓位" title="仓位" className={cn(navItemClass, navItemState(active), 'data-popup-open:bg-accent data-popup-open:text-accent-foreground')}>
        <Target aria-hidden="true" className="h-4 w-4" />
        <span className="hidden xl:inline">仓位</span>
        <ChevronDown aria-hidden="true" className="hidden h-3 w-3 xl:block" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start" sideOffset={8} className="z-[60]">
          <Menu.Popup className="min-w-40 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg outline-none">
            {positionItems.map(({ href, label, icon: Icon }) => (
              <Menu.LinkItem key={href} render={<Link href={href} />} closeOnClick aria-current={href === pathname ? 'page' : undefined}
                className="flex items-center gap-2 whitespace-nowrap rounded-md px-2 py-2 outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground aria-[current=page]:font-semibold">
                <Icon aria-hidden="true" className="h-4 w-4" />
                <span className="flex-1">{label}</span>
                {href === pathname && <Check aria-hidden="true" className="h-3.5 w-3.5" />}
              </Menu.LinkItem>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function Header() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="flex h-14 items-center px-2 min-[360px]:px-3 sm:px-6">
        <div className="mr-2 hidden shrink-0 items-center gap-2 min-[360px]:flex sm:mr-5">
          <BarChart3 className="h-6 w-6" />
          <span className="hidden text-lg font-bold xl:inline">Crypto Dashboard</span>
        </div>
        <nav aria-label="主导航" className="flex min-w-0 items-center gap-0 overflow-x-auto sm:gap-1">
          {navItems.map(item => <NavLink key={item.href} {...item} active={pathname === item.href} />)}
          <PositionMenu pathname={pathname} />
          <NavLink href="/settings" label="设置" icon={Settings} active={pathname === '/settings'} />
        </nav>
        <div className="ml-auto flex items-center gap-1 sm:gap-3">
          <div className="hidden 2xl:block"><FxBadge /></div>
          <WalletStatus />
          <div className="hidden sm:block"><RefreshControl /></div>
          <PrivacyToggle />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
