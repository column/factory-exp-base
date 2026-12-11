'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { PANELS } from '@/components/param-link';
import { cn } from '@/lib/utils';

// RunRow is one task on the page: click it, or focus it and press Enter, to
// open its history beside the page. j and k move between rows (see Keys);
// data-point is its agent's session, which o opens.
export function RunRow({
  run,
  point,
  className,
  children,
}: {
  run: string;
  point?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = params.get('run') === run;
  const open = () => {
    const p = new URLSearchParams(params);
    for (const k of PANELS) p.delete(k);
    p.set('run', run);
    router.push(`${pathname}?${p}`, { scroll: false });
  };
  return (
    <div
      role="link"
      tabIndex={0}
      data-run={run}
      data-point={point}
      aria-current={selected || undefined}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('a, button, input, textarea, select, label')) open();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) {
          e.preventDefault();
          open();
        }
      }}
      className={cn(
        'cursor-pointer rounded-md outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted focus-visible:ring-1 focus-visible:ring-primary aria-[current]:bg-muted',
        className,
      )}
    >
      {children}
    </div>
  );
}
