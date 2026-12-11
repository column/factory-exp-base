import { GitPullRequest } from 'lucide-react';

import { RunRow } from '@/components/run-row';
import { RunStatus } from '@/components/run-status';
import { prUrl, type Run } from '@/lib/api';
import { elapsed } from '@/lib/view';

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
