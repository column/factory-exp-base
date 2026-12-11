'use client';

import { useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

// Keys makes the command view keyboard first: j and k move between tasks
// (and flip the open history along), Enter opens one, o opens its agent in
// Home, n goes to the command bar. It also refreshes the page every few
// seconds while it is visible and nobody is typing.
export function Keys() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable]')) return;
      const rows = [...document.querySelectorAll<HTMLElement>('[data-run]')];
      const open = params.get('run');
      let i = rows.findIndex((r) => r === document.activeElement);
      if (i < 0 && open) i = rows.findIndex((r) => r.dataset.run === open);
      switch (e.key) {
        case 'j':
        case 'k': {
          if (rows.length === 0) return;
          e.preventDefault();
          const next = rows[i < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, i + (e.key === 'j' ? 1 : -1)))];
          next.focus({ preventScroll: true });
          next.scrollIntoView({ block: 'nearest' });
          if (open && next.dataset.run !== open) {
            const p = new URLSearchParams(params);
            p.set('run', next.dataset.run!);
            router.replace(`${pathname}?${p}`, { scroll: false });
          }
          return;
        }
        case 'o': {
          const url = i >= 0 ? rows[i].dataset.point : undefined;
          if (url) {
            e.preventDefault();
            window.open(url, '_blank', 'noopener,noreferrer');
          }
          return;
        }
        case 'n': {
          const bar = document.getElementById('task-input');
          if (bar) {
            e.preventDefault();
            bar.focus();
          }
          return;
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [router, pathname, params]);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden || document.activeElement?.matches('input, textarea, select')) return;
      router.refresh();
    }, 10_000);
    return () => clearInterval(id);
  }, [router]);

  return null;
}
