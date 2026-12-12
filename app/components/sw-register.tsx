'use client';

import { useEffect } from 'react';

import { SW_KEY, swSwitch } from '@/lib/sw-switch';

// The build's basePath, inlined by next.config.js. Not the layout's BASE_PATH:
// that's read at runtime, and unset there it would register /sw.js (a 404).
const BP = process.env.NEXT_PUBLIC_BASE_PATH || '';

// Registers public/sw.js (production builds only), or unregisters it when
// the kill switch is on.
export function SwRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    const sw = swSwitch(window.location.search, localStorage.getItem(SW_KEY));
    if (sw.store === 'off') localStorage.setItem(SW_KEY, 'off');
    if (sw.store === 'on') localStorage.removeItem(SW_KEY);
    // The manifest's scope: the bare basePath, or / without one.
    const scope = BP || '/';
    if (sw.off) {
      const prefix = window.location.origin + scope;
      navigator.serviceWorker.getRegistrations().then((regs) => {
        for (const r of regs) if (r.scope.startsWith(prefix)) r.unregister();
      });
      return;
    }
    navigator.serviceWorker.register(`${BP}/sw.js`, { scope }).catch(() => {});
  }, []);
  return null;
}
