import type { Run } from '@/lib/api';
import { active } from '@/lib/view';
import { cn } from '@/lib/utils';

// STEP is the width of one step on a stage line. Tracks of one workflow use
// the same path, so their steps line up in columns.
export const STEP = 72;
const Y = 12;

const tone = (r: Run) =>
  r.status === 'succeeded'
    ? 'fill-success stroke-success'
    : r.status === 'failed' || r.status === 'exhausted'
      ? 'fill-destructive stroke-destructive'
      : active(r)
        ? 'fill-primary stroke-primary'
        : 'fill-muted-foreground stroke-muted-foreground';

const short = (s: string) => (s.length > 10 ? s.slice(0, 9) + '…' : s);

// StageLine draws a workflow's main path as a line of steps. With a run, the
// steps it has been through are filled and a marker sits at its step; a run
// off the main path shows as a branch below the last step it passed, dashed
// when it escalated. Without one it labels the steps, as a column header.
export function StageLine({ path, run, escalate }: { path: string[]; run?: Run; escalate?: string }) {
  const x = (i: number) => i * STEP + STEP / 2;
  if (!run) {
    return (
      <svg width={path.length * STEP} height={16} className="shrink-0" aria-hidden>
        {path.map((s, i) => (
          <text key={s} x={x(i)} y={11} textAnchor="middle" className="fill-muted-foreground text-[11px]">
            {short(s)}
          </text>
        ))}
      </svg>
    );
  }
  const seen = new Set(run.trail);
  const at = path.indexOf(run.state);
  // Off the path: branch from the last step on it that the run went through.
  const from = at < 0 ? path.findLastIndex((s) => run.trail.includes(s)) : -1;
  const off = at < 0 && run.state !== '';
  const label = off ? run.state : '';
  const dashed = off && (run.state === escalate || !!run.reason);
  const bx = x(Math.max(from, 0)) + STEP / 2;
  const width = Math.max(path.length * STEP, off ? bx + label.length * 6.5 + 24 : 0);
  return (
    <svg width={width} height={off ? 40 : 24} className="shrink-0 overflow-visible" role="img" aria-label={`at ${run.state}`}>
      {path.slice(1).map((s, i) => (
        <line
          key={s}
          x1={x(i)}
          x2={x(i + 1)}
          y1={Y}
          y2={Y}
          strokeWidth={1.5}
          className={seen.has(path[i]) && seen.has(s) ? 'stroke-gray-400' : 'stroke-border'}
        />
      ))}
      {path.map((s, i) =>
        i === at ? (
          <g key={s} className={tone(run)}>
            <circle cx={x(i)} cy={Y} r={8} className={cn('stroke-none opacity-20', run.status === 'running' && 'animate-pulse')} />
            <circle cx={x(i)} cy={Y} r={4.5} className="stroke-none" />
          </g>
        ) : (
          <circle
            key={s}
            cx={x(i)}
            cy={Y}
            r={3.5}
            strokeWidth={1.5}
            className={seen.has(s) ? 'fill-gray-400 stroke-gray-400' : 'fill-background stroke-border'}
          />
        ),
      )}
      {off ? (
        <g>
          <path
            d={`M ${x(Math.max(from, 0))} ${Y} C ${x(Math.max(from, 0))} ${Y + 18}, ${bx - 12} ${Y + 18}, ${bx} ${Y + 18}`}
            fill="none"
            strokeWidth={1.5}
            strokeDasharray={dashed ? '3 3' : undefined}
            className="stroke-gray-400"
          />
          <g className={tone(run)}>
            <circle cx={bx} cy={Y + 18} r={4.5} className="stroke-none" />
          </g>
          <text x={bx + 10} y={Y + 22} className="fill-foreground text-[11px] font-medium">
            {label}
          </text>
        </g>
      ) : null}
    </svg>
  );
}
