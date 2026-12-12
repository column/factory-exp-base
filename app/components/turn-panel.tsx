import { AgentFrame } from '@/components/agent-frame';
import { ParamLink } from '@/components/param-link';
import { RunStatus } from '@/components/run-status';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { homeUrl, type Run } from '@/lib/api';
import { active, ago } from '@/lib/view';

// TurnPanel is the agent on a task: who it is, the step it is at, and its
// chat. JPow takes a message only between turns.
export function TurnPanel({ run, now }: { run: Run; now: Date }) {
  const t = run.turn ?? run.point;
  const url = homeUrl(t?.url);
  const live = run.turn;
  return (
    <>
      <SheetHeader className="gap-1 border-b pr-12">
        <SheetTitle className="text-headline-sm">{t?.role ?? 'No agent yet'}</SheetTitle>
        <SheetDescription className="truncate" title={run.description}>
          on {run.name}: {run.description}
        </SheetDescription>
        <div className="flex flex-wrap items-center gap-2 text-paragraph-sm text-muted-foreground">
          <RunStatus status={run.status} />
          {t ? (
            <span>
              turn {t.turn} at {t.state}
              {live ? `, ${live.status} for ${ago(live.started_at, now)}` : ''}
            </span>
          ) : null}
          <ParamLink set={{ run: run.run_id }} className="text-primary hover:underline">
            Task details
          </ParamLink>
        </div>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col">
        {url ? (
          <AgentFrame key={url} href={url} title={`${t?.role ?? 'Agent'} on ${run.name}`} fill className="min-h-0 flex-1">
            {active(run) && live ? <span className="text-muted-foreground">Messages reach it between turns.</span> : null}
          </AgentFrame>
        ) : (
          <p className="p-4 text-paragraph-sm text-muted-foreground">
            {t ? 'This step runs a script, not an agent.' : 'No agent has worked on this task yet.'}
          </p>
        )}
      </div>
    </>
  );
}
