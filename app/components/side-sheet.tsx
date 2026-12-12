'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { Sheet, SheetContent } from '@/components/ui/sheet';
import { overChat as besideTree } from '@/lib/panes';
import { cn } from '@/lib/utils';

// SideSheet holds a panel beside the page: a task's, an agent's, a
// project's or a notebook. What is open is one of the page's search params
// (param, see Panels), so closing drops that and the page stays put.
// With overChat, as on the Chief of staff page, it covers the chat instead
// and leaves the tree beside it to click through: clicking another node
// swaps what it shows, and Escape or its close button closes it.
export function SideSheet({
  param,
  wide,
  overChat,
  children,
}: {
  param: string;
  wide?: boolean;
  overChat?: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <Sheet
      open
      modal={!overChat}
      onOpenChange={(open) => {
        if (open) return;
        const p = new URLSearchParams(params);
        p.delete(param);
        p.delete('tab');
        router.push(p.size ? `${pathname}?${p}` : pathname, { scroll: false });
      }}
    >
      <SheetContent
        data-side-panel
        side={overChat ? 'left' : 'right'}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={overChat ? (e) => e.preventDefault() : undefined}
        // The kit's sheet pins its edges inline, so where it sits goes inline too.
        style={{ top: 'var(--column-nav-height, 0px)', ...(overChat ? besideTree : {}) }}
        className={cn(
          'h-[calc(100svh_-_var(--column-nav-height,0px))] w-full',
          wide || overChat ? 'flex flex-col gap-0' : 'overflow-y-auto',
          overChat ? 'w-auto shadow-none after:hidden sm:max-w-none' : wide ? 'sm:max-w-3xl' : 'sm:max-w-xl',
        )}
      >
        {children}
      </SheetContent>
    </Sheet>
  );
}
