'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Activity, BarChart3, Bitcoin, RadioTower, Target, Settings, ScrollText } from 'lucide-react';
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
  { href: '/accumulation', label: 'AI 仓位', icon: Target },
  { href: '/crypto', label: 'Crypto 仓位', icon: Bitcoin },
  { href: '/settings', label: '设置', icon: Settings },
];

export function Header() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="flex h-14 items-center px-3 sm:px-6">
        <div className="mr-2 flex items-center gap-2 sm:mr-8">
          <BarChart3 className="h-6 w-6" />
          <span className="hidden text-lg font-bold xl:inline">Crypto Dashboard</span>
        </div>
        <nav className="flex min-w-0 items-center gap-0 overflow-x-auto sm:gap-1">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              className={cn(
                'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground sm:px-3',
                pathname === item.href
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground'
              )}
            >
              <item.icon className="h-4 w-4" />
              <span className="hidden md:inline">{item.label}</span>
            </Link>
          ))}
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
