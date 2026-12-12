'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { TREE_WIDTH } from '@/lib/panes';
import { clampWidth, maxWidth, PANE_KEY, PANE_VAR, paneVar, parsePane, STEP, type Pane } from '@/lib/tree-pane';
import { cn } from '@/lib/utils';
import type { Dot } from '@/lib/view';

const Collapse = createContext<(() => void) | null>(null);

// TOGGLE is the event that folds or unfolds the TreePane (toggleTree).
const TOGGLE = 'factory:toggle-tree';

// toggleTree folds the TreePane on the page to a rail, or unfolds it.
export const toggleTree = () => window.dispatchEvent(new Event(TOGGLE));

// apply puts the pane on <html>, where the page's inline script (paneScript)
// put it before paint: the width variable, and whether it is a rail.
function apply(p: Pane) {
  const s = document.documentElement;
  const v = paneVar(p);
  if (v) s.style.setProperty(PANE_VAR, v);
  else s.style.removeProperty(PANE_VAR);
  if (p.collapsed) s.dataset.treeCollapsed = '';
  else delete s.dataset.treeCollapsed;
}

// TreePane holds the factory's tree on the right of the Chief of staff
// page. Its inner edge drags, or takes the arrow keys, to make it narrower;
// PaneCollapse folds it to a rail that keeps the tree's dot. Both are kept
// per browser. Which of tree and rail shows is CSS on <html>'s attribute,
// so the saved state shows from the first paint.
export function TreePane({ dot, children }: { dot?: Dot; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [pane, setPane] = useState<Pane>({ collapsed: false });
  useLayoutEffect(() => {
    let saved: Pane = { collapsed: false };
    try {
      saved = parsePane(localStorage.getItem(PANE_KEY));
    } catch {}
    setPane(saved);
    apply(saved);
    return () => apply({ collapsed: false });
  }, []);

  const update = (p: Pane, save = true) => {
    setPane(p);
    apply(p);
    if (save) {
      try {
        localStorage.setItem(PANE_KEY, JSON.stringify(p));
      } catch {}
    }
  };
  const resize = (width: number, save = true) => {
    const max = maxWidth(window.innerWidth);
    const w = clampWidth(width, max);
    update({ width: w >= max ? undefined : w, collapsed: false }, save);
  };
  useEffect(() => {
    const toggle = () => update({ ...pane, collapsed: !pane.collapsed });
    window.addEventListener(TOGGLE, toggle);
    return () => window.removeEventListener(TOGGLE, toggle);
  });
  const current = () => ref.current?.getBoundingClientRect().width ?? maxWidth(window.innerWidth);

  return (
    <section ref={ref} className={cn('relative flex shrink-0 flex-col', TREE_WIDTH)}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize your factory"
        tabIndex={0}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-1 after:w-px hover:after:bg-border focus-visible:after:w-0.5 focus-visible:after:bg-ring [html[data-tree-collapsed]_&]:hidden"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !ref.current) return;
          resize(ref.current.getBoundingClientRect().right - e.clientX, false);
        }}
        onPointerUp={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          e.currentTarget.releasePointerCapture(e.pointerId);
          resize(current());
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          // The pane is on the right: left widens it, right narrows it.
          resize(current() + (e.key === 'ArrowLeft' ? STEP : -STEP));
        }}
      />
      <div className="flex min-h-0 flex-1 flex-col [html[data-tree-collapsed]_&]:hidden">
        <Collapse.Provider value={() => update({ ...pane, collapsed: true })}>{children}</Collapse.Provider>
      </div>
      <div className="hidden flex-col items-center gap-3 py-2.5 [html[data-tree-collapsed]_&]:flex">
        <Button
          variant="muted"
          size="icon-xs"
          aria-label="Expand your factory"
          title="Expand your factory"
          onClick={() => update({ ...pane, collapsed: false })}
        >
          <PanelRightOpen />
        </Button>
        <span className="grid size-3 place-items-center" title={dot ? DOT_WORDS[dot] : undefined}>
          <span className={cn('rounded-full', dot ? DOT[dot] : 'size-1.5 bg-gray-300')} />
          {dot ? <span className="sr-only">{DOT_WORDS[dot]}</span> : null}
        </span>
      </div>
    </section>
  );
}

// PaneCollapse folds the TreePane it sits in to a rail.
export function PaneCollapse() {
  const collapse = useContext(Collapse);
  if (!collapse) return null;
  return (
    <Button variant="muted" size="icon-xs" aria-label="Collapse your factory" title="Collapse your factory" onClick={collapse}>
      <PanelRightClose />
    </Button>
  );
}

// As the tree's own dot (factory-tree.tsx).
const DOT: Record<Dot, string> = {
  you: 'size-2 bg-primary',
  failed: 'size-2 bg-destructive',
  lead: 'size-2 border border-primary',
  working: 'size-1.5 bg-success',
};

const DOT_WORDS: Record<Dot, string> = { you: 'needs you', failed: 'failed', lead: 'with the lead', working: 'working' };
