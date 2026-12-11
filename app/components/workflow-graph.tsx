import Link from 'next/link';
import { Bot, Flag, Terminal, User } from 'lucide-react';

import type { StateKind } from '@/lib/api';
import type { Layout, Placed } from '@/lib/graph';
import { cn } from '@/lib/utils';

const W = 136;
const H = 52;
const GX = 64;
const GY = 44;
const PAD = 32;

const icons: Record<StateKind, typeof Bot> = { agent: Bot, script: Terminal, human: User, final: Flag };
const kinds: Record<StateKind, string> = { agent: 'agent', script: 'script', human: 'you', final: 'end' };

export type StepStats = { here: number; stepIns: number; visits: number };

// WorkflowGraph draws a workflow as its state machine: steps as boxes in
// columns from the start, transitions as lines labelled with their outcome,
// and dashed lines where a step escalates. Each step shows how many tasks
// are at it now and how often it made the person step in; clicking one
// lists its tasks.
export function WorkflowGraph({
  name,
  layout,
  escalate,
  stats,
  selected,
}: {
  name: string;
  layout: Layout;
  escalate?: string;
  stats: Map<string, StepStats>;
  selected?: string;
}) {
  const at = new Map(layout.states.map((s) => [s.name, s]));
  const x = (s: Placed) => PAD + s.col * (W + GX);
  const y = (s: Placed) => PAD + s.row * (H + GY);
  const width = PAD * 2 + layout.cols * W + (layout.cols - 1) * GX;
  const height = PAD * 2 + layout.rows * H + (layout.rows - 1) * GY;
  const esc = escalate ? at.get(escalate) : undefined;

  return (
    <div className="relative" style={{ width, height }}>
      <svg width={width} height={height} className="absolute inset-0 overflow-visible text-gray-400" aria-hidden>
        <defs>
          <marker id={`arrow-${name}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
          </marker>
        </defs>
        {layout.edges.map((e, i) => {
          const a = at.get(e.from)!;
          const b = at.get(e.to)!;
          const { d, mx, my } = route(a, b, x, y, !!e.escalate);
          return (
            <g key={i}>
              <path
                d={d}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.25}
                strokeDasharray={e.escalate ? '4 4' : undefined}
                opacity={e.escalate ? 0.6 : 1}
                markerEnd={`url(#arrow-${name})`}
              />
              {e.label ? (
                <text
                  x={mx}
                  y={my}
                  dy="0.35em"
                  textAnchor="middle"
                  className="fill-muted-foreground text-[11px]"
                  style={{ paintOrder: 'stroke', stroke: 'var(--color-background)', strokeWidth: 4 }}
                >
                  {e.label}
                </text>
              ) : null}
            </g>
          );
        })}
        {esc && layout.edges.some((e) => e.escalate) ? (
          <text x={x(esc) + W + 8} y={y(esc) + 14} className="fill-muted-foreground text-[11px]">
            stuck · error · max
          </text>
        ) : null}
      </svg>
      {layout.states.map((s) => {
        const Icon = icons[s.kind];
        const st = stats.get(s.name);
        const params = new URLSearchParams({ recipe: name, state: s.name });
        return (
          <Link
            key={s.name}
            href={`/workflows?${params}`}
            scroll={false}
            className={cn(
              'absolute flex flex-col justify-center gap-0.5 rounded-lg border bg-background px-3 shadow-surface-raised transition-colors hover:border-gray-400',
              s.name === escalate && 'border-dashed',
              selected === s.name && 'border-primary ring-2 ring-primary/20',
            )}
            style={{ left: x(s), top: y(s), width: W, height: H }}
          >
            <span className="flex items-center gap-1.5">
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-paragraph font-medium">{s.name}</span>
              {st?.here ? (
                <span className="ml-auto rounded-full bg-primary px-1.5 text-[11px] leading-4 font-medium text-primary-foreground" title={`${st.here} tasks here now`}>
                  {st.here}
                </span>
              ) : null}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              {s.kind === 'final' ? (s.final ?? kinds.final) : kinds[s.kind]}
              {s.max ? ` · max ${s.max}` : ''}
              {st?.stepIns ? <span className="text-primary"> · {st.stepIns} step-ins</span> : null}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

// route is the line from one step to another, and where its label goes.
function route(a: Placed, b: Placed, x: (s: Placed) => number, y: (s: Placed) => number, escalate: boolean) {
  const [ax, ay, bx, by] = [x(a), y(a), x(b), y(b)];
  let p: number[];
  if (escalate) {
    // Out of the bottom, into the escalate step from above or below.
    const down = b.row > a.row;
    const sx = ax + W / 2 + 14;
    const tx = bx + W / 2 + (a.col - b.col) * 6;
    const ty = down ? by : by + H;
    p = [sx, ay + H, sx, ay + H + GY / 1.5, tx, down ? ty - GY / 1.5 : ty + GY, tx, ty];
  } else if (a.col === b.col) {
    // Straight up or down, offset so a pair of opposite edges doesn't overlap.
    const down = b.row > a.row;
    const sx = ax + W / 2 + (down ? 12 : -12);
    const sy = down ? ay + H : ay;
    const ty = down ? by : by + H;
    p = [sx, sy, sx, (sy + ty) / 2, sx, (sy + ty) / 2, sx, ty];
  } else if (b.col > a.col) {
    const sx = ax + W;
    const sy = ay + H / 2;
    const ty = by + H / 2;
    const mx = (sx + bx) / 2;
    p = [sx, sy, mx, sy, mx, ty, bx, ty];
  } else if (a.row === b.row) {
    // Back along the same row: an arc over the top.
    const sx = ax + W / 2 - 12;
    const tx = bx + W / 2 + 12;
    p = [sx, ay, sx, ay - GY, tx, by - GY, tx, by];
  } else {
    // Back to an earlier column on another row: from the side into the bottom.
    const sy = ay + H / 2;
    const tx = bx + W / 2 + 16;
    const ty = b.row < a.row ? by + H : by;
    p = [ax, sy, ax - GX / 2, sy, tx, b.row < a.row ? ty + GY / 2 : ty - GY / 2, tx, ty];
  }
  const [x0, y0, x1, y1, x2, y2, x3, y3] = p;
  return {
    d: `M ${x0} ${y0} C ${x1} ${y1}, ${x2} ${y2}, ${x3} ${y3}`,
    mx: (x0 + 3 * x1 + 3 * x2 + x3) / 8,
    my: (y0 + 3 * y1 + 3 * y2 + y3) / 8,
  };
}
