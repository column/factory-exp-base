'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { Sheet, SheetContent } from '@/components/ui/sheet';

// RunSheet holds a task's history beside the page. The open task is the
// page's ?run=, so closing it drops that and the page stays put.
export function RunSheet({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (open) return;
        const p = new URLSearchParams(params);
        p.delete('run');
        router.push(p.size ? `${pathname}?${p}` : pathname, { scroll: false });
      }}
    >
      <SheetContent className="top-[var(--column-nav-height,0px)] w-full overflow-y-auto sm:max-w-xl">{children}</SheetContent>
    </Sheet>
  );
}
