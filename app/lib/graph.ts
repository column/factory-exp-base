// Where a recipe's states go when the pages draw it. Plain functions with
// relative imports, so `npm test` reaches them.
import type { RecipeInfo, StateInfo } from './api';

const targets = (s: StateInfo | undefined) =>
  Object.entries(s?.on ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, t]) => t);

// mainPath is the shortest walk from the start state to a final state that
// succeeds (or, failing that, to any final state): the stages a run goes
// through when nothing goes wrong. It is empty when the recipe has no graph.
export function mainPath(r: RecipeInfo): string[] {
  const states = new Map(r.states.map((s) => [s.name, s]));
  if (!states.has(r.start)) return [];
  const from = new Map<string, string>([[r.start, '']]);
  const queue = [r.start];
  let end = '';
  let fallback = '';
  for (let i = 0; i < queue.length && !end; i++) {
    const s = states.get(queue[i]);
    if (s?.kind === 'final') {
      if (s.final === 'succeeded') end = s.name;
      else fallback ||= s.name;
      continue;
    }
    for (const t of targets(s)) {
      if (!states.has(t) || from.has(t)) continue;
      from.set(t, s!.name);
      queue.push(t);
    }
  }
  end ||= fallback;
  if (!end) return [r.start];
  const path: string[] = [];
  for (let s = end; s; s = from.get(s)!) path.unshift(s);
  return path;
}

// Placed is a state with its column and row in the drawing.
export type Placed = StateInfo & { col: number; row: number };

export type Edge = { from: string; to: string; label: string; escalate?: boolean };

export type Layout = { states: Placed[]; edges: Edge[]; cols: number; rows: number };

// layout puts each state in a column by its distance from the start, and
// stacks states that share a column, the main path on top. States reached only through the
// escalate state (a person deciding) go in a row of their own below,
// starting under the start state. Every agent and script state also gets a
// dashed edge to the escalate state, unless it already leads there.
export function layout(r: RecipeInfo): Layout | undefined {
  const states = new Map(r.states.map((s) => [s.name, s]));
  if (!states.has(r.start)) return undefined;
  const main = new Set(mainPath(r));
  const next = (name: string) => targets(states.get(name)).sort((a, b) => Number(main.has(b)) - Number(main.has(a)));
  const at = new Map<string, { col: number; row: number }>();
  // walk places what first reaches, a column per step, each column filling
  // rows down from top. It returns the first row below everything it placed.
  const walk = (first: string, top: number) => {
    const rows: number[] = [];
    const place = (name: string, col: number) => {
      rows[col] ??= top;
      at.set(name, { col, row: rows[col]++ });
    };
    place(first, 0);
    const queue = [first];
    for (let i = 0; i < queue.length; i++) {
      const { col } = at.get(queue[i])!;
      for (const t of next(queue[i])) {
        if (!states.has(t) || at.has(t)) continue;
        place(t, col + 1);
        queue.push(t);
      }
    }
    return Math.max(...rows);
  };
  let below = walk(r.start, 0);
  if (r.escalate && states.has(r.escalate) && !at.has(r.escalate)) below = walk(r.escalate, below);
  let rest = 0;
  for (const s of r.states) if (!at.has(s.name)) at.set(s.name, { col: rest++, row: below });

  const edges: Edge[] = [];
  for (const s of r.states) {
    for (const [label, to] of Object.entries(s.on ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      if (states.has(to)) edges.push({ from: s.name, to, label });
    }
    if (
      r.escalate &&
      states.has(r.escalate) &&
      (s.kind === 'agent' || s.kind === 'script') &&
      !Object.values(s.on ?? {}).includes(r.escalate)
    ) {
      edges.push({ from: s.name, to: r.escalate, label: '', escalate: true });
    }
  }
  const placed = r.states.map((s) => ({ ...s, ...at.get(s.name)! }));
  return {
    states: placed,
    edges,
    cols: Math.max(...placed.map((s) => s.col)) + 1,
    rows: Math.max(...placed.map((s) => s.row)) + 1,
  };
}
