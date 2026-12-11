import Link from 'next/link';
import { GitPullRequest } from 'lucide-react';

import { Lead } from '@/components/lead';
import { RunRow } from '@/components/run-row';
import { RunStatus } from '@/components/run-status';
import { StageLine } from '@/components/stage-line';
import { homeUrl, prUrl, type RecipeInfo, type Run } from '@/lib/api';
import { mainPath } from '@/lib/graph';
import { elapsed, type Lane } from '@/lib/view';

// RunMap is the map: one lane per project, and in each, its tasks grouped by
// workflow. Each task is a track along its workflow's steps, so tasks of one
// workflow line up step by step.
export function RunMap({
  lanes,
  recipes,
  now,
  all,
  canLead,
}: {
  lanes: Lane[];
  recipes: RecipeInfo[];
  now: Date;
  all: boolean;
  canLead: boolean;
}) {
  return (
    <div className="space-y-4">
      {lanes.map((lane) => (
        <ProjectLane key={lane.effort || '-'} lane={lane} recipes={recipes} now={now} all={all} canLead={canLead} />
      ))}
    </div>
  );
}

function ProjectLane({
  lane,
  recipes,
  now,
  all,
  canLead,
}: {
  lane: Lane;
  recipes: RecipeInfo[];
  now: Date;
  all: boolean;
  canLead: boolean;
}) {
  const { project } = lane;
  const groups = new Map<string, Run[]>();
  for (const r of lane.runs) groups.set(r.recipe, [...(groups.get(r.recipe) ?? []), r]);
  const working = lane.runs.filter((r) => r.status === 'running' || r.status === 'waiting').length;
  return (
    <section className="rounded-lg border">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-headline-sm">{lane.effort || 'Unfiled'}</h2>
          {project?.brief ? <p className="text-paragraph-sm text-muted-foreground">{project.brief}</p> : null}
          {!project && lane.effort ? (
            <p className="text-paragraph-sm text-muted-foreground">Tasks filed under a project name that isn&apos;t a project.</p>
          ) : null}
        </div>
        <div className="flex items-center gap-3 text-paragraph-sm text-muted-foreground">
          <span>
            {lane.runs.length} {lane.runs.length === 1 ? 'task' : 'tasks'}
            {working ? `, ${working} active` : ''}
          </span>
          {project ? (
            <Lead project={project.id} lead={lane.lead} canLead={canLead} />
          ) : null}
        </div>
      </header>
      <div className="space-y-3 p-2">
        {[...groups].map(([name, runs]) => {
          const recipe = recipes.find((x) => x.name === name);
          const path = recipe ? mainPath(recipe) : [];
          return (
            <div key={name} className="space-y-0.5">
              <div className="grid grid-cols-1 items-end gap-4 px-2 sm:grid-cols-[minmax(0,1fr)_auto_14rem]">
                <span className="text-paragraph-sm font-medium text-muted-foreground">{name}</span>
                <div className="hidden overflow-x-auto sm:block">
                  <StageLine path={path} />
                </div>
                <span />
              </div>
              {runs.map((r) => (
                <Track key={r.run_id} run={r} path={path} escalate={recipe?.escalate} now={now} />
              ))}
            </div>
          );
        })}
        {lane.runs.length === 0 && !lane.older ? (
          <p className="px-2 py-1 text-paragraph-sm text-muted-foreground">No tasks yet. Press n to start one.</p>
        ) : null}
        {lane.older && !all ? (
          <Link href="/?all=1" scroll={false} className="block px-2 text-paragraph-sm text-primary hover:underline">
            Show {lane.older} older {lane.older === 1 ? 'task' : 'tasks'}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function Track({ run, path, escalate, now }: { run: Run; path: string[]; escalate?: string; now: Date }) {
  const pr = prUrl(run.pr);
  const agent = homeUrl(run.point?.url);
  return (
    <RunRow run={run.run_id} point={agent} className="grid grid-cols-1 items-center gap-x-4 gap-y-1 px-2 py-1.5 sm:grid-cols-[minmax(0,1fr)_auto_14rem]">
      <div className="min-w-0">
        <p className="truncate text-paragraph" title={run.task}>
          {run.task}
        </p>
        <p className="truncate text-paragraph-sm text-muted-foreground" title={run.reason}>
          at {run.state || 'start'}
          {run.reason ? ` · ${run.reason}` : ''}
        </p>
      </div>
      <div className="overflow-x-auto">
        {path.length ? <StageLine path={path} run={run} escalate={escalate} /> : null}
      </div>
      <div className="flex items-center gap-2 text-paragraph-sm text-muted-foreground">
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
