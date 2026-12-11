'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// Keys makes the command view keyboard first: j and k move between projects
// in the rail. It also refreshes the page every few seconds while it is
// visible and nobody is typing. Keys typed into a lead's chat stay in its
// frame and never reach here.
export function Keys() {
  const router = useRouter();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'j' && e.key !== 'k')) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      const links = [...document.querySelectorAll<HTMLAnchorElement>('a[data-project]')];
      if (links.length === 0) return;
      e.preventDefault();
      const i = links.findIndex((a) => a.getAttribute('aria-current'));
      const next = links[Math.min(links.length - 1, Math.max(0, i + (e.key === 'j' ? 1 : -1)))];
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'nearest' });
      // Through the link itself: its href attribute already carries the
      // app's base path, which the router would add again.
      next.click();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden || document.activeElement?.matches('input, textarea, select')) return;
      router.refresh();
    }, 10_000);
    return () => clearInterval(id);
  }, [router]);

  return null;
}
