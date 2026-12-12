'use client';

import { useEffect } from 'react';

import { SW_KEY, swSwitch } from '@/lib/sw-switch';

// Registers public/sw.js (production builds only), or unregisters it when
// the kill switch is on. basePath comes from the server layout: BASE_PATH
// isn't inlined into client code.
export function SwRegister({ basePath }: { basePath: string }) {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    const sw = swSwitch(window.location.search, localStorage.getItem(SW_KEY));
    if (sw.store === 'off') localStorage.setItem(SW_KEY, 'off');
    if (sw.store === 'on') localStorage.removeItem(SW_KEY);
    // The manifest's scope: the bare basePath, or / without one.
    const scope = basePath || '/';
    if (sw.off) {
      const prefix = window.location.origin + scope;
      navigator.serviceWorker.getRegistrations().then((regs) => {
        for (const r of regs) if (r.scope.startsWith(prefix)) r.unregister();
      });
      return;
    }
    navigator.serviceWorker.register(`${basePath}/sw.js`, { scope }).catch(() => {});
  }, [basePath]);
  return null;
}
