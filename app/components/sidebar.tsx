'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@/lib/utils';

const navItems = [
  { href: '/', label: 'Home' },
  { href: '/documents', label: 'Documents' },
  { href: '/components', label: 'Components' },
];

export function Sidebar() {
  const pathname = usePathname();

  return (
    <aside
      className={cn(
        'sticky top-[var(--column-nav-height,0px)] h-[calc(100svh_-_var(--column-nav-height,0px))] w-56 shrink-0',
        'border-r border-sidebar-border bg-sidebar text-sidebar-foreground',
      )}
    >
      <nav className="flex flex-col gap-1 p-3">
        {navItems.map((item) => {
          const isActive =
            item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'w-full rounded-md px-3 py-2 text-sm font-medium',
                'transition-colors duration-200',
                isActive
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
