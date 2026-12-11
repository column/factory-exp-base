import { needs, parseBrief, type BriefLine } from '@/lib/brief';
import { ago } from '@/lib/time';
import { cn } from '@/lib/utils';

// BriefCard is a brief read at a glance: each labelled line with its label
// in a narrow column, what's needed from the person in blue, and when it was
// last rewritten and by whom. Without one it says so, in empty.
export function BriefCard({
  body,
  at,
  by,
  now,
  empty,
  tall,
  className,
}: {
  body?: string;
  at?: Date;
  by?: string;
  now: Date;
  empty: string;
  tall?: boolean; // the panel's main view: larger, and no height bound
  className?: string;
}) {
  const lines = body ? parseBrief(body) : [];
  // Not cn: tailwind-merge takes the kit's text-paragraph-sm for a color.
  if (!lines.length) return <p className={`text-paragraph-sm text-muted-foreground ${className ?? ''}`}>{empty}</p>;
  return (
    <div className={cn('space-y-1', className)}>
      <dl
        className={
          tall
            ? 'grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-paragraph'
            : 'grid max-h-40 grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 overflow-y-auto text-paragraph-sm'
        }
      >
        {lines.map((l, i) => (
          <Line key={i} line={l} you={!!needs([l])} />
        ))}
      </dl>
      {at ? (
        <p className={`text-[11px] text-muted-foreground ${tall ? 'pt-2' : ''}`}>
          Brief rewritten {ago(at, now)} ago{by ? ` by ${by}` : ''}
        </p>
      ) : null}
    </div>
  );
}

function Line({ line, you }: { line: BriefLine; you: boolean }) {
  return (
    <>
      <dt className="truncate text-muted-foreground">{line.label ?? ''}</dt>
      <dd className={you ? 'font-medium text-primary' : 'text-foreground'}>{line.text}</dd>
    </>
  );
}
