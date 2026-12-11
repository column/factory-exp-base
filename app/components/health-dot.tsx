import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ago, span, type Health } from '@/lib/view';
import { cn } from '@/lib/utils';

// HealthDot is the factory's pulse as one dot: green when the last tick was
// on time and ok, red when it is stale or failed. Hover says why; a click
// shows the last tick, the next one, and whether the watcher is alive.
export function HealthDot({ health, now }: { health: Health; now: Date }) {
  const { tick, due, stale, failed, watching } = health;
  const bad = stale || !!failed;
  const summary = !tick ? 'No tick yet' : failed ? 'Last tick failed' : stale ? 'Stale: no tick for two intervals' : 'Healthy';
  const next = !due ? '—' : due < now ? `overdue by ${span(now.getTime() - due.getTime())}` : `in ${span(due.getTime() - now.getTime())}`;
  const rows: [string, string][] = [
    ['Last tick', tick ? `${ago(tick.at, now)} ago, took ${tick.duration_ms < 1000 ? 'under 1s' : span(tick.duration_ms)}` : 'none yet'],
    ['Next tick', next],
    ['Watcher', watching ? 'alive, answers apply in seconds' : 'not running, answers apply at the next tick'],
  ];
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Factory health: ${summary}`}
        title={summary}
        className="grid size-5 place-items-center rounded-full outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <span className={cn('size-2 rounded-full', bad ? 'bg-destructive' : 'bg-success')} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2 text-paragraph-sm">
        <p className={cn('font-medium', bad ? 'text-destructive' : 'text-foreground')}>{summary}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {failed ? (
          <pre className="max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-[12px] whitespace-pre-wrap text-destructive">{failed}</pre>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
