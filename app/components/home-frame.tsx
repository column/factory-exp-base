'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';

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

// DENSE packs Home's transcript for a side panel: smaller text, tighter
// spacing and tool rows, and a column as wide as the frame instead of
// 760px. Every rule is under .jpow-history-scroll, the transcript's scroll
// area, so the composer below it keeps Home's own styles whatever Home
// changes. The selectors are Home's: app/jpow/sessions/[session_id]/
// session-history.tsx and session-timeline-row.tsx.
const DENSE = `
.jpow-history-scroll [data-timeline-row] .mx-auto.max-w-\\[760px\\] { max-width: none !important; }
.jpow-history-scroll [data-timeline-row] { padding-top: 2px !important; padding-bottom: 2px !important; }
.jpow-history-scroll [data-timeline-message-role="user"] { padding-top: 6px !important; padding-bottom: 6px !important; }
.jpow-history-scroll [data-timeline-message-role="user"] .rounded-2xl {
  padding: 6px 10px !important; border-radius: 10px !important; font-size: 13.5px !important; line-height: 1.45 !important;
}
.jpow-history-scroll .jpow-markdown { font-size: 13.5px !important; line-height: 1.45 !important; }
.jpow-history-scroll .jpow-markdown :is(p, ul, ol, blockquote, table, .jpow-code) { margin-top: 6px !important; margin-bottom: 6px !important; }
.jpow-history-scroll .jpow-markdown li { margin-top: 1px !important; margin-bottom: 1px !important; }
.jpow-history-scroll .jpow-markdown :is(h1, h2, h3, h4) { margin-top: 12px !important; margin-bottom: 4px !important; line-height: 1.3 !important; }
.jpow-history-scroll .jpow-markdown h1 { font-size: 16px !important; }
.jpow-history-scroll .jpow-markdown h2 { font-size: 15px !important; }
.jpow-history-scroll .jpow-markdown :is(h3, h4) { font-size: 14px !important; }
.jpow-history-scroll .jpow-markdown hr { margin: 10px 0 !important; }
.jpow-history-scroll .jpow-markdown table { font-size: 12.5px !important; }
.jpow-history-scroll .jpow-markdown :is(th, td) { padding: 3px 8px !important; }
.jpow-history-scroll .jpow-markdown pre { font-size: 12px !important; line-height: 1.45 !important; }
.jpow-history-scroll [data-timeline-row] .min-w-0.py-1\\.5 { padding-top: 1px !important; padding-bottom: 1px !important; }
.jpow-history-scroll [data-timeline-row] .text-xs.leading-5 { line-height: 16px !important; }
.jpow-history-scroll [data-timeline-row] .mx-auto.mt-2 { margin-top: 4px !important; }
`;

const ID = 'factory-embed';

export type Density = 'compact' | 'comfortable';

// The person's density, kept in this browser and shared by every frame on
// the page, so flipping it in one panel changes them all.
const KEY = 'factory-chat-density';
const listeners = new Set<() => void>();

// Where storage is off, the choice lasts until the page reloads.
let fallback: Density = 'compact';

function readDensity(): Density {
  try {
    return localStorage.getItem(KEY) === 'comfortable' ? 'comfortable' : 'compact';
  } catch {
    return fallback;
  }
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function setDensity(d: Density) {
  fallback = d;
  try {
    localStorage.setItem(KEY, d);
  } catch {
    // kept in memory only
  }
  for (const f of listeners) f();
}

export function useDensity(): Density {
  return useSyncExternalStore(subscribe, readDensity, () => 'compact');
}

// HomeFrame is a Home page in an iframe, styled for a side panel. Home is
// same-origin, so each document the frame loads gets a style element: the
// chrome trim, and the dense transcript unless the person picked
// comfortable. Anything else is left as it is.
export function HomeFrame({ src, title, className }: { src: string; title: string; className?: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const density = useDensity();
  const css = useRef('');
  css.current = TRIM + (density === 'compact' ? DENSE : '');

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const style = () => {
      try {
        const doc = frame.contentDocument;
        if (!doc?.head) return;
        let el = doc.getElementById(ID);
        if (!el) {
          el = doc.createElement('style');
          el.id = ID;
          doc.head.append(el);
        }
        if (el.textContent !== css.current) el.textContent = css.current;
      } catch {
        // not same-origin after all
      }
    };
    style(); // it may have loaded before this ran, or the density changed
    frame.addEventListener('load', style);
    return () => frame.removeEventListener('load', style);
  }, [density]);
  return <iframe ref={ref} src={src} title={title} loading="lazy" className={className} />;
}

// DensityToggle flips every chat on the page between compact and Home's
// own comfortable spacing.
export function DensityToggle() {
  const density = useDensity();
  const next: Density = density === 'compact' ? 'comfortable' : 'compact';
  return (
    <button
      type="button"
      onClick={() => setDensity(next)}
      title={`Show the chat ${next}`}
      className="text-muted-foreground hover:text-foreground"
    >
      {density === 'compact' ? 'Compact' : 'Comfortable'}
    </button>
  );
}
