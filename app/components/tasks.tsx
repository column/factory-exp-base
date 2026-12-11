import Link from 'next/link';
import { ChevronRight, GitPullRequest } from 'lucide-react';

import { RunRow } from '@/components/run-row';
import { RunStatus } from '@/components/run-status';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { prUrl, type Run } from '@/lib/api';
import { active, elapsed } from '@/lib/view';

// Tasks is a project's tasks, folded away below its lead: the way into a
// task's details, which open beside the page. more links to the tasks that
// ended a while ago.
export function Tasks({
  runs,
  older,
  more,
  open,
  now,
}: {
  runs: Run[];
  older: number;
  more?: string;
  open?: boolean;
  now: Date;
}) {
  const working = runs.filter(active).length;
  const failed = runs.filter((r) => r.status === 'failed' || r.status === 'exhausted').length;
  return (
    <Collapsible defaultOpen={open} className="shrink-0 rounded-lg border">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2 text-paragraph-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        <ChevronRight className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
        <span className="font-medium">Tasks</span>
        <span className="text-muted-foreground">
          {runs.length ? `${working} active, ${runs.length} in all` : 'none yet'}
        </span>
        {failed ? <span className="text-destructive">{failed} failed</span> : null}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="max-h-[40svh] overflow-y-auto border-t p-1">
          {runs.map((r) => (
            <TaskRow key={r.run_id} run={r} now={now} />
          ))}
          {older && more ? (
            <Link href={more} scroll={false} className="block px-2 py-1.5 text-paragraph-sm text-primary hover:underline">
              Show {older} older {older === 1 ? 'task' : 'tasks'}
            </Link>
          ) : null}
          {!runs.length && !older ? <p className="px-2 py-1.5 text-paragraph-sm text-muted-foreground">No tasks yet.</p> : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

// TaskRow is one task: what it is, where it stands, and its PR. A click
// opens its details beside the page.
export function TaskRow({ run, now }: { run: Run; now: Date }) {
  const pr = prUrl(run.pr);
  return (
    <RunRow run={run.run_id} className="flex items-center gap-3 px-2 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-paragraph" title={run.description}>
          {run.name} <span className="text-muted-foreground">{run.description}</span>
        </p>
        <p className="truncate text-paragraph-sm text-muted-foreground" title={run.reason}>
          at {run.state || 'start'}
          {run.reason ? ` · ${run.reason}` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 text-paragraph-sm text-muted-foreground">
        <RunStatus status={run.status} />
        <span>{run.turns === 1 ? '1 turn' : `${run.turns} turns`}</span>
        <span>{elapsed(run, now)}</span>
        {pr ? (
          <a href={pr} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline" title={pr}>
            <GitPullRequest className="size-3.5" />#{pr.split('/').pop()}
          </a>
        ) : null}
      </div>
    </RunRow>
  );
}
