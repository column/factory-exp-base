'use client';

import { useEffect, useRef } from 'react';

// Home's chrome around a session's conversation and composer: its toasts,
// the platform navbar, its sidebar (and the header that stands in for it
// on narrow screens), and the session's title bar.
//
// ponytail: ?embed=1 (column/column#40378) draws none of it. Drop this
// once Home's live version has embed mode.
const TRIM = `
[data-sonner-toaster], #__column-nav-host, [data-slot="sidebar"], main > header, main div:has(> div > h1) {
  display: none !important;
}
:root { --column-nav-height: 0px !important; }
`;
const ID = 'factory-embed';

// HomeFrame is a Home page in an iframe, cut down to the conversation. Home
// is same-origin, so each document the frame loads gets a style that hides
// Home's chrome. Anything else is left as it is.
export function HomeFrame({ src, title, className }: { src: string; title: string; className?: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const trim = () => {
      try {
        const doc = frame.contentDocument;
        if (!doc?.head || doc.getElementById(ID)) return;
        const style = doc.createElement('style');
        style.id = ID;
        style.textContent = TRIM;
        doc.head.append(style);
      } catch {
        // not same-origin after all
      }
    };
    trim(); // it may have loaded before this ran
    frame.addEventListener('load', trim);
    return () => frame.removeEventListener('load', trim);
  }, []);
  return <iframe ref={ref} src={src} title={title} loading="lazy" className={className} />;
}
