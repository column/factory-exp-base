'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Inbox, Network, Newspaper } from 'lucide-react';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const PAGES = [
  { href: '/desk', label: 'Desk', icon: Inbox, match: (p: string) => p.startsWith('/desk') },
  { href: '/', label: 'Chief of staff', icon: Network, match: (p: string) => p === '/' },
  { href: '/briefing', label: 'Briefing', icon: Newspaper, match: (p: string) => p.startsWith('/briefing') },
];

// Nav is the app's slim vertical sidebar: the desk, with a badge counting
// what's on it, the Chief of staff page, and the briefing, full width.
export function Nav({ desk = 0 }: { desk?: number }) {
  const pathname = usePathname();
  return (
    <TooltipProvider>
      <nav
        aria-label="Pages"
        className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-sidebar-border bg-sidebar py-3"
      >
        {PAGES.map(({ href, label, icon: Icon, match }) => {
          const current = match(pathname);
          return (
            <Tooltip key={href}>
              <TooltipTrigger asChild>
                <Link
                  href={href}
                  aria-label={href === '/desk' && desk > 0 ? `${label}, ${desk} items` : label}
                  aria-current={current ? 'page' : undefined}
                  className={cn(
                    'relative grid size-8 place-items-center rounded-md text-sidebar-foreground/60 transition-colors outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:ring-primary',
                    current && 'bg-sidebar-accent text-sidebar-accent-foreground',
                  )}
                >
                  <Icon className="size-4" />
                  {href === '/desk' && desk > 0 ? (
                    <span className="absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] leading-none font-medium text-primary-foreground tabular-nums">
                      {desk > 99 ? '99+' : desk}
                    </span>
                  ) : null}
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right">{href === '/desk' && desk > 0 ? `${label} (${desk})` : label}</TooltipContent>
            </Tooltip>
          );
        })}
      </nav>
    </TooltipProvider>
  );
}
