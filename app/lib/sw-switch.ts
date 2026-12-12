// The service worker's per-browser kill switch (public/sw.js). `?sw=off` on
// any page turns it off and `?sw=on` turns it back on; the choice is kept in
// localStorage under SW_KEY. Pure, so the tests can run it.

export const SW_KEY = 'factory-sw';

export interface SwSwitch {
  // Unregister the worker and don't register it.
  off: boolean;
  // What to write to localStorage: 'off' to set it, 'on' to clear it, null
  // to leave it.
  store: 'off' | 'on' | null;
}

export function swSwitch(search: string, stored: string | null): SwSwitch {
  const param = new URLSearchParams(search).get('sw');
  if (param === 'off') return { off: true, store: 'off' };
  if (param === 'on') return { off: false, store: 'on' };
  return { off: stored === 'off', store: null };
}
