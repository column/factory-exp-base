'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Network, Newspaper } from 'lucide-react';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const PAGES = [
  { href: '/', label: 'Chief of staff', icon: Network, match: (p: string) => p === '/' },
  { href: '/briefing', label: 'Briefing', icon: Newspaper, match: (p: string) => p.startsWith('/briefing') },
];

// Nav is the app's slim vertical sidebar: the Chief of staff page, and the
// briefing, full width.
export function Nav() {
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
                  aria-label={label}
                  aria-current={current ? 'page' : undefined}
                  className={cn(
                    'grid size-8 place-items-center rounded-md text-sidebar-foreground/60 transition-colors outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:ring-primary',
                    current && 'bg-sidebar-accent text-sidebar-accent-foreground',
                  )}
                >
                  <Icon className="size-4" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
          );
        })}
      </nav>
    </TooltipProvider>
  );
}
