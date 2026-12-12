// A recipe's flow diagram, laid out for the Workflows page: states in
// layers from left to right, outcomes on the edges. No layout library: a
// depth-first walk from the start splits edges into forward ones and the
// ones that loop back, forward edges set each state's layer by the longest
// path to it, and states keep the order the walk found them in within a
// layer.
//
// Imports stay relative so `npm test` can compile this file on its own.
import type { RecipeInfo, StateKind } from './api';

export const NODE_W = 132;
export const NODE_H = 40;
const COL_GAP = 72;
const ROW_GAP = 28;
const PAD = 16;
const LEFT = 48; // room on the left for edges within a column
const TOP = 16; // room over the states for the start's arrow and labels
const LOOP_STEP = 22; // how far each edge that loops back dips below the last

export type LaidNode = {
  name: string;
  kind: StateKind;
  max?: number;
  final?: string;
  start: boolean;
  escalate: boolean;
  layer: number;
  x: number; // top left
  y: number;
};

// LaidEdge is every outcome from one state to another: outcomes that go to
// the same state share an edge. back is an edge that loops back (to its own
// layer or an earlier one), drawn around the states.
export type LaidEdge = { from: string; to: string; outcomes: string[]; back: boolean; path: string; label: { x: number; y: number } };

export type Layout = { nodes: LaidNode[]; edges: LaidEdge[]; width: number; height: number };

// layout places every state of a recipe and draws every transition between
// states it has. Outcomes that go nowhere (a recipe posted before graphs)
// have no edge.
export function layout(recipe: Pick<RecipeInfo, 'start' | 'escalate' | 'states'>): Layout {
  const states = new Map(recipe.states.map((s) => [s.name, s]));
  const out = new Map<string, Map<string, string[]>>(); // from, to, outcomes
  for (const s of recipe.states) {
    const to = new Map<string, string[]>();
    for (const [outcome, target] of Object.entries(s.on ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      if (!states.has(target)) continue;
      to.set(target, [...(to.get(target) ?? []), outcome]);
    }
    out.set(s.name, to);
  }

  // Walk from the start, then from every state the walk missed (the
  // escalate state, and what only it leads to), in the order posted.
  const order: string[] = [];
  const done = new Set<string>();
  const onPath = new Set<string>();
  const back = new Set<string>(); // "from\0to"
  const post: string[] = [];
  const walk = (n: string) => {
    done.add(n);
    onPath.add(n);
    order.push(n);
    for (const to of out.get(n)!.keys()) {
      if (onPath.has(to)) back.add(`${n}\0${to}`);
      else if (!done.has(to)) walk(to);
    }
    onPath.delete(n);
    post.push(n);
  };
  const roots = [recipe.start, ...recipe.states.filter((s) => s.kind !== 'final').map((s) => s.name), ...states.keys()];
  for (const r of roots) if (states.has(r) && !done.has(r)) walk(r);

  // An edge that the walk crossed from a later root into an earlier tree
  // (such as escalate's back to the start) also loops back, so the start's
  // tree keeps its place at the left.
  const tree = new Map<string, number>();
  {
    let t = 0;
    const seen = new Set<string>();
    for (const n of order) {
      if (!seen.has(n)) t++;
      const stack = [n];
      while (stack.length) {
        const m = stack.pop()!;
        if (seen.has(m)) continue;
        seen.add(m);
        tree.set(m, t);
        for (const to of out.get(m)!.keys()) if (!seen.has(to)) stack.push(to);
      }
    }
  }
  for (const [from, tos] of out) {
    for (const to of tos.keys()) if (tree.get(to)! < tree.get(from)!) back.add(`${from}\0${to}`);
  }

  // Longest path over forward edges, in topological order (reverse
  // post-order). Trees after the first start at the left too, under it.
  const layer = new Map<string, number>(order.map((n) => [n, 0]));
  for (const n of [...post].reverse()) {
    for (const to of out.get(n)!.keys()) {
      if (!back.has(`${n}\0${to}`)) layer.set(to, Math.max(layer.get(to)!, layer.get(n)! + 1));
    }
  }

  const columns: string[][] = [];
  for (const n of order) (columns[layer.get(n)!] ??= []).push(n);
  const rows = Math.max(...columns.map((c) => c?.length ?? 0), 1);

  // An edge that loops back between columns runs under the states, or over
  // them when both ends top their columns and a state sits under one.
  const row = (n: string) => columns[layer.get(n)!].indexOf(n);
  const lastRow = (n: string) => row(n) === columns[layer.get(n)!].length - 1;
  const over = new Set<string>();
  for (const n of order) {
    for (const to of out.get(n)!.keys()) {
      const key = `${n}\0${to}`;
      const between = back.has(key) && n !== to && layer.get(n) !== layer.get(to);
      if (between && !(lastRow(n) && lastRow(to)) && row(n) === 0 && row(to) === 0) over.add(key);
    }
  }

  const top = PAD + TOP + over.size * LOOP_STEP;
  const span = rows * NODE_H + (rows - 1) * ROW_GAP;
  const nodes: LaidNode[] = [];
  const at = new Map<string, LaidNode>();
  columns.forEach((col = [], l) => {
    const y0 = top + (span - (col.length * NODE_H + (col.length - 1) * ROW_GAP)) / 2;
    col.forEach((n, i) => {
      const s = states.get(n)!;
      const node: LaidNode = {
        name: n,
        kind: s.kind,
        ...(s.max ? { max: s.max } : {}),
        ...(s.final ? { final: s.final } : {}),
        start: n === recipe.start,
        escalate: n === recipe.escalate,
        layer: l,
        x: LEFT + l * (NODE_W + COL_GAP),
        y: y0 + i * (NODE_H + ROW_GAP),
      };
      nodes.push(node);
      at.set(n, node);
    });
  });

  const bottom = top + span;
  const edges: LaidEdge[] = [];
  let unders = 0;
  let overs = 0;
  for (const n of order) {
    for (const [to, outcomes] of out.get(n)!) {
      const a = at.get(n)!;
      const b = at.get(to)!;
      const key = `${n}\0${to}`;
      const isBack = back.has(key);
      let path: string;
      let label: { x: number; y: number };
      if (n === to) {
        // A state that loops on itself: a small loop over its top right.
        const x = a.x + NODE_W - 24;
        path = `M ${x} ${a.y} C ${x} ${a.y - 28}, ${x + 24} ${a.y - 28}, ${x + 24} ${a.y}`;
        label = { x: x + 12, y: a.y - 26 };
      } else if (a.layer === b.layer) {
        // Within a column: around its left side, clear of the states between.
        const [x, y1, y2] = [a.x, a.y + NODE_H / 2, b.y + NODE_H / 2];
        path = `M ${x} ${y1} C ${x - 40} ${y1}, ${x - 40} ${y2}, ${x} ${y2}`;
        label = { x: x - 30, y: (y1 + y2) / 2 };
      } else if (isBack) {
        // From the bottom of one to the bottom of the other, under the
        // states, or from top to top over them.
        const up = over.has(key);
        const depth = up ? top - TOP / 2 - LOOP_STEP * ++overs : bottom + LOOP_STEP * ++unders;
        const edge = up ? 0 : NODE_H;
        const [x1, y1, x2, y2] = [a.x + NODE_W / 2, a.y + edge, b.x + NODE_W / 2, b.y + edge];
        path = `M ${x1} ${y1} C ${x1} ${depth}, ${x2} ${depth}, ${x2} ${y2}`;
        label = { x: (x1 + x2) / 2, y: (y1 + y2) / 8 + (depth * 3) / 4 };
      } else {
        const [x1, y1, x2, y2] = [a.x + NODE_W, a.y + NODE_H / 2, b.x, b.y + NODE_H / 2];
        const mid = (x1 + x2) / 2;
        path = `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
        label = { x: mid, y: (y1 + y2) / 2 - 6 };
      }
      edges.push({ from: n, to, outcomes, back: isBack, path, label });
    }
  }

  const width = LEFT + PAD + Math.max(columns.length, 1) * NODE_W + Math.max(columns.length - 1, 0) * COL_GAP;
  const height = bottom + PAD + unders * LOOP_STEP;
  return { nodes, edges, width, height };
}
