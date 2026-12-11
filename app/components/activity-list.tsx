import { GitPullRequest } from 'lucide-react';

import { ParamLink } from '@/components/param-link';
import { RunStatus } from '@/components/run-status';
import { Badge } from '@/components/ui/badge';
import { prUrl, type Project, type Run } from '@/lib/api';
import { ago } from '@/lib/time';
import type { ActivityItem } from '@/lib/view';

// ActivityList is what an agent has done, from the factory's records: the
// tasks it started with where each stands, the questions put to it and its
// answers, and its notebook writes, newest first. Repeated writes to one
// document in a row read as one line. The raw tool calls stay in Chat.
export function ActivityList({ items, agentId, projects, now }: { items: ActivityItem[]; agentId: number; projects: Project[]; now: Date }) {
  const rows = squash(items);
  if (!rows.length) {
    return (
      <p className="p-4 text-paragraph-sm text-muted-foreground">
        Nothing recorded yet. Tasks it starts, questions it answers and what it writes to the notebook show here.
      </p>
    );
  }
  const where = (scope: string) =>
    scope === `agent:${agentId}`
      ? 'its notebook'
      : scope === 'factory'
        ? "the factory's notebook"
        : `the ${projects.find((p) => `project:${p.id}` === scope)?.name ?? 'project'} notebook`;
  return (
    <ol className="min-h-0 flex-1 space-y-3 overflow-y-auto border-l py-4 pr-4 pl-4 ml-4">
      {rows.map(({ item: i, times }, n) => (
        <li key={n} className="relative space-y-1">
          <span className="absolute top-2 -left-[19px] size-1.5 rounded-full bg-gray-400" aria-hidden />
          <div className="flex items-baseline justify-between gap-3">
            <p className="min-w-0 text-paragraph-sm">
              {i.kind === 'started' ? (
                <>
                  Started <Task run_id={i.run_id} run={i.run} />
                </>
              ) : i.kind === 'asked' ? (
                <>
                  Asked about <Task run_id={i.run_id} run={i.run} />
                </>
              ) : (
                <>
                  {i.action === 'delete' ? 'Deleted' : i.action === 'rename' ? 'Renamed' : i.version === 1 ? 'Wrote' : 'Rewrote'}{' '}
                  <span className="font-medium">{i.name}</span> in {where(i.scope)}
                  {times > 1 ? <span className="text-muted-foreground"> · {times} times</span> : null}
                </>
              )}
            </p>
            <time className="shrink-0 text-paragraph-sm text-muted-foreground" title={i.at.toISOString()}>
              {ago(i.at, now)} ago
            </time>
          </div>
          {i.kind === 'asked' ? (
            <p className="text-paragraph-sm text-muted-foreground">
              {i.answered ? (
                <>
                  Answered <Badge variant="outline">{i.answered.outcome}</Badge>
                  {i.answered.note ? <span className="whitespace-pre-wrap"> {i.answered.note}</span> : null}
                </>
              ) : i.left !== undefined ? (
                <>Left it for you{i.left ? `: ${i.left}` : ''}</>
              ) : (
                'Not answered yet'
              )}
            </p>
          ) : null}
          {i.kind !== 'wrote' && i.run ? <RunLine run={i.run} /> : null}
        </li>
      ))}
    </ol>
  );
}

// squash folds runs of writes to the same document into one row.
function squash(items: ActivityItem[]): { item: ActivityItem; times: number }[] {
  const out: { item: ActivityItem; times: number }[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.kind === 'wrote' && last?.item.kind === 'wrote' && last.item.note_id === item.note_id && item.action === 'write' && last.item.action === 'write') {
      last.times++;
      continue;
    }
    out.push({ item, times: 1 });
  }
  return out;
}

function Task({ run_id, run }: { run_id: string; run?: Run }) {
  return (
    <ParamLink set={{ run: run_id }} className="font-medium hover:underline">
      {run?.task ?? run_id}
    </ParamLink>
  );
}

// RunLine is where a task stands: its status and step, and its PR.
function RunLine({ run }: { run: Run }) {
  const pr = prUrl(run.pr);
  return (
    <div className="flex flex-wrap items-center gap-2 text-paragraph-sm text-muted-foreground">
      <RunStatus status={run.status} />
      {run.state ? <span>at {run.state}</span> : null}
      {run.reason && run.status !== 'running' ? <span className="truncate">{run.reason}</span> : null}
      {pr ? (
        <a href={pr} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
          <GitPullRequest className="size-3.5" />
          {pr.replace('https://github.com/', '')}
        </a>
      ) : null}
    </div>
  );
}
