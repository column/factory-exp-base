'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { Sheet, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

// SideSheet holds a task's or an agent's panel beside the page. What is open
// is the page's ?run=, ?agent= or ?proj= (param), so closing drops that and the page
// stays put.
export function SideSheet({ param, wide, children }: { param: string; wide?: boolean; children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (open) return;
        const p = new URLSearchParams(params);
        p.delete(param);
        p.delete('tab');
        router.push(p.size ? `${pathname}?${p}` : pathname, { scroll: false });
      }}
    >
      <SheetContent
        onOpenAutoFocus={(e) => e.preventDefault()}
        className={cn(
          'top-[var(--column-nav-height,0px)] h-[calc(100svh_-_var(--column-nav-height,0px))] w-full',
          wide ? 'flex flex-col gap-0 sm:max-w-3xl' : 'overflow-y-auto sm:max-w-xl',
        )}
      >
        {children}
      </SheetContent>
    </Sheet>
  );
}
