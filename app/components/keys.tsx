'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// Keys refreshes the page every few seconds while it is visible and nobody
// is typing.
export function Keys() {
  const router = useRouter();

  useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden || document.activeElement?.matches('input, textarea, select')) return;
      router.refresh();
    }, 10_000);
    return () => clearInterval(id);
  }, [router]);

  return null;
}
