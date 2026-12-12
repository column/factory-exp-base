// The tree pane on the Chief of staff page: how wide the person has dragged
// it and whether it is folded to a rail, kept per browser. Its widest is
// the pane's default width (see panes.ts), which follows the window.

export const PANE_KEY = 'factory.treePane';
export const MIN_WIDTH = 220;
export const RAIL_WIDTH = 40;
export const STEP = 16;

// The CSS variable the pane, and the panels beside it, read its width from.
export const PANE_VAR = '--tree-pane';

export type Pane = { width?: number; collapsed: boolean };

// maxWidth is the pane's default width for a window this wide: the same
// clamp as TREE in panes.ts, less the 3rem nav.
export function maxWidth(viewport: number): number {
  return Math.round(Math.min(640, Math.max(360, (viewport - 48) * 0.44)));
}

export function clampWidth(width: number, max: number): number {
  if (!Number.isFinite(width)) return max;
  return Math.round(Math.min(Math.max(width, MIN_WIDTH), Math.max(max, MIN_WIDTH)));
}

// parsePane reads what was saved, ignoring anything malformed. It runs
// inline before paint too (see paneScript), so it uses nothing outside.
export function parsePane(raw: string | null | undefined): { width?: number; collapsed: boolean } {
  let v: unknown;
  try {
    v = JSON.parse(raw || '{}');
  } catch {
    return { collapsed: false };
  }
  if (!v || typeof v !== 'object') return { collapsed: false };
  const o = v as { width?: unknown; collapsed?: unknown };
  const out: { width?: number; collapsed: boolean } = { collapsed: o.collapsed === true };
  if (typeof o.width === 'number' && Number.isFinite(o.width) && o.width > 0) out.width = Math.round(o.width);
  return out;
}

// paneVar is the CSS width the pane takes; undefined leaves it at its default.
export function paneVar(p: Pane): string | undefined {
  if (p.collapsed) return `${RAIL_WIDTH}px`;
  return p.width ? `${Math.max(p.width, MIN_WIDTH)}px` : undefined;
}

// paneScript applies the saved pane to <html> before the page paints, so
// it opens at the person's width with no jump.
export function paneScript(): string {
  return `(function(){try{var p=(${parsePane.toString()})(localStorage.getItem(${JSON.stringify(PANE_KEY)}));var s=document.documentElement;if(p.collapsed){s.style.setProperty(${JSON.stringify(PANE_VAR)},'${RAIL_WIDTH}px');s.dataset.treeCollapsed='';}else if(p.width){s.style.setProperty(${JSON.stringify(PANE_VAR)},Math.max(p.width,${MIN_WIDTH})+'px');}}catch(e){}})();`;
}
