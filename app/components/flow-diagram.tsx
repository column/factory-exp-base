import type { RecipeInfo, StateKind } from '@/lib/api';
import { layout, NODE_H, NODE_W, type LaidNode } from '@/lib/graph';
import { cn } from '@/lib/utils';

// How each kind of step looks: an agent's turn, a script, a person's
// answer, and the end.
const SHAPES: Record<StateKind, { rx: number; stroke: string; dash?: string; label: string }> = {
  agent: { rx: 8, stroke: 'stroke-chart-1', label: 'Agent' },
  script: { rx: 2, stroke: 'stroke-muted-foreground', dash: '4 3', label: 'Script' },
  human: { rx: NODE_H / 2, stroke: 'stroke-chart-4', label: 'You' },
  final: { rx: 8, stroke: 'stroke-muted-foreground', label: 'End' },
};

const MAX_NAME = 18;

// FlowDiagram draws a recipe's states and the outcomes between them, from
// layout() in lib/graph.ts. Edges that loop back run around the states,
// dashed.
export function FlowDiagram({ recipe, className }: { recipe: RecipeInfo; className?: string }) {
  if (!recipe.states.length) return <p className="text-paragraph-sm text-muted-foreground">No steps posted for this workflow.</p>;
  const g = layout(recipe);
  const arrow = `arrow-${recipe.name.replace(/[^\w-]/g, '_')}`;
  return (
    <div className={cn('space-y-2', className)}>
      <div className="overflow-x-auto">
        <svg
          width={g.width}
          height={g.height}
          viewBox={`0 0 ${g.width} ${g.height}`}
          overflow="visible"
          role="img"
          aria-label={`${recipe.name}: ${g.nodes.length} steps`}
          className="block text-paragraph-sm"
        >
          <defs>
            <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 8 4 L 0 8 z" className="fill-muted-foreground" />
            </marker>
          </defs>
          {g.edges.map((e) => (
            <g key={`${e.from}>${e.to}`}>
              <path
                d={e.path}
                fill="none"
                strokeWidth={1.25}
                strokeDasharray={e.back ? '5 4' : undefined}
                markerEnd={`url(#${arrow})`}
                className="stroke-muted-foreground"
              />
              <text
                x={e.label.x}
                y={e.label.y}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={11}
                strokeWidth={4}
                paintOrder="stroke"
                className="fill-muted-foreground stroke-background"
              >
                {e.outcomes.join(', ')}
              </text>
            </g>
          ))}
          {g.nodes.map((n) => (
            <Node key={n.name} node={n} arrow={arrow} />
          ))}
        </svg>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-paragraph-sm text-muted-foreground">
        {(Object.keys(SHAPES) as StateKind[])
          .filter((k) => g.nodes.some((n) => n.kind === k))
          .map((k) => (
            <li key={k} className="flex items-center gap-1.5">
              <svg width="18" height="12" aria-hidden>
                <rect
                  x="1"
                  y="1"
                  width="16"
                  height="10"
                  rx={Math.min(SHAPES[k].rx, 5)}
                  strokeDasharray={SHAPES[k].dash ? '3 2' : undefined}
                  className={cn('fill-background', SHAPES[k].stroke)}
                  strokeWidth={1.5}
                />
              </svg>
              {SHAPES[k].label}
            </li>
          ))}
        {g.edges.some((e) => e.back) ? <li>Dashed edges loop back</li> : null}
      </ul>
    </div>
  );
}

function Node({ node: n, arrow }: { node: LaidNode; arrow: string }) {
  const shape = SHAPES[n.kind];
  const stroke = n.kind === 'final' && n.final === 'succeeded' ? 'stroke-success' : shape.stroke;
  const name = n.name.length > MAX_NAME ? `${n.name.slice(0, MAX_NAME - 1)}…` : n.name;
  const sub = n.kind === 'final' ? n.final : n.max ? `max ${n.max}` : undefined;
  return (
    <g>
      <title>{`${n.name}: ${shape.label.toLowerCase()} step${n.max ? `, at most ${n.max} times` : ''}${n.final ? `, ends the task ${n.final}` : ''}`}</title>
      {n.start ? (
        <path d={`M ${n.x + NODE_W / 2} ${n.y - 14} L ${n.x + NODE_W / 2} ${n.y - 1}`} strokeWidth={1.25} markerEnd={`url(#${arrow})`} className="stroke-muted-foreground" />
      ) : null}
      {n.escalate ? (
        <text x={n.x + NODE_W / 2} y={n.y - 6} textAnchor="middle" fontSize={10} className="fill-muted-foreground">
          when stuck
        </text>
      ) : null}
      <rect
        x={n.x}
        y={n.y}
        width={NODE_W}
        height={NODE_H}
        rx={shape.rx}
        strokeWidth={1.5}
        strokeDasharray={shape.dash}
        className={cn('fill-background', stroke)}
      />
      {n.kind === 'final' ? (
        <rect x={n.x + 3} y={n.y + 3} width={NODE_W - 6} height={NODE_H - 6} rx={shape.rx - 2} fill="none" strokeWidth={1} className={stroke} />
      ) : null}
      <text
        x={n.x + NODE_W / 2}
        y={sub ? n.y + 16 : n.y + NODE_H / 2}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={12}
        className={cn('fill-foreground', n.kind === 'script' && 'font-mono')}
      >
        {name}
      </text>
      {sub ? (
        <text x={n.x + NODE_W / 2} y={n.y + 29} textAnchor="middle" dominantBaseline="middle" fontSize={10} className="fill-muted-foreground">
          {sub}
        </text>
      ) : null}
    </g>
  );
}
