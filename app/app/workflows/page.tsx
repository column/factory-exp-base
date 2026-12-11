import Link from 'next/link';

import { RunStatus } from '@/components/run-status';
import { WorkflowGraph, type StepStats } from '@/components/workflow-graph';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { deriveRuns, stepIns, type RecipeInfo, type Run } from '@/lib/api';
import { layout } from '@/lib/graph';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';
import { active, ago } from '@/lib/view';
import { cn } from '@/lib/utils';

// Workflows: each of the person's workflows drawn as its steps, with the
// tasks at each step now, recent outcomes, and how often each step made the
// person step in. ?recipe=&state= picks a step and lists its tasks.
export const dynamic = 'force-dynamic';

export default async function Workflows({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await getCurrentSession();
  if (!session) return <NoUser />;
  const { recipe: pickedRecipe, state: pickedState } = await searchParams;
  const now = new Date();
  let recipes: RecipeInfo[];
  let runs: Run[];
  let ins: ReturnType<typeof stepIns>;
  try {
    const [events, list] = await Promise.all([dbRepo.events(session.user), dbRepo.recipes(session.user)]);
    recipes = list;
    runs = deriveRuns(events);
    ins = stepIns(events);
  } catch (err) {
    logger.warn({ err }, 'failed to load workflows');
    return <NoDatabase error={err instanceof Error ? err.message : String(err)} />;
  }

  const stats = (recipe: string) => {
    const m = new Map<string, StepStats>();
    const get = (s: string) => m.get(s) ?? m.set(s, { here: 0, stepIns: 0, visits: 0 }).get(s)!;
    for (const r of runs.filter((r) => r.recipe === recipe)) {
      if (active(r)) get(r.state).here++;
      for (const s of r.trail) get(s).visits++;
    }
    for (const i of ins.filter((i) => i.recipe === recipe)) get(i.state).stepIns++;
    return m;
  };
  const picked = recipes.find((r) => r.name === pickedRecipe);
  const pickedRuns = picked
    ? runs
        .filter((r) => r.recipe === picked.name && (!pickedState || r.trail.includes(pickedState)))
        .sort((a, b) => Number(b.state === pickedState && active(b)) - Number(a.state === pickedState && active(a)) || b.updated_at.localeCompare(a.updated_at))
        .slice(0, 30)
    : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-headline">Workflows</h1>
        <p className="text-paragraph-sm text-muted-foreground">
          Each workflow&apos;s steps, the tasks at each step now, and where you step in. Pick a step to see its tasks.
        </p>
      </div>
      {recipes.length === 0 ? (
        <Empty className="rounded-lg border py-16">
          <EmptyHeader>
            <EmptyTitle>No workflows yet</EmptyTitle>
            <EmptyDescription>The workflows in your repo show up here after the next tick.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        // The aside is where a chat to iterate on a workflow goes, once JPow
        // lets the app talk to a session.
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="space-y-4">
            {recipes.map((r) => {
              const l = layout(r);
              const ended = runs.filter((x) => x.recipe === r.name && !active(x)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
              const working = runs.filter((x) => x.recipe === r.name && active(x)).length;
              return (
                <section key={r.name} className={cn('rounded-lg border', picked?.name === r.name && 'border-gray-300')}>
                  <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
                    <Link href={`/workflows?recipe=${encodeURIComponent(r.name)}`} scroll={false} className="text-headline-sm hover:underline">
                      {r.name}
                    </Link>
                    <div className="flex items-center gap-3 text-paragraph-sm text-muted-foreground">
                      <span>{working} active</span>
                      <Outcomes runs={ended.slice(0, 12)} total={ended.length} />
                    </div>
                  </header>
                  <div className="overflow-x-auto p-2">
                    {l?.edges.some((e) => e.escalate) ? (
                      <p className="px-2 pt-1 text-paragraph-sm text-muted-foreground">
                        Dashed lines: a step that gets stuck, fails or uses up its turns goes to {r.escalate}.
                      </p>
                    ) : null}
                    {l ? (
                      <WorkflowGraph
                        name={r.name}
                        layout={l}
                        escalate={r.escalate}
                        stats={stats(r.name)}
                        selected={picked?.name === r.name ? pickedState : undefined}
                      />
                    ) : (
                      <p className="p-2 text-paragraph-sm text-muted-foreground">
                        This workflow came without its steps. It draws after a tick on the new engine.
                      </p>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
          <aside className="space-y-3 rounded-lg border p-4 lg:sticky lg:top-[calc(var(--column-nav-height,0px)+1.5rem)]">
            {picked ? (
              <>
                <div>
                  <h2 className="text-headline-sm">
                    {picked.name}
                    {pickedState ? <span className="text-muted-foreground"> · {pickedState}</span> : null}
                  </h2>
                  {pickedState ? <StepFacts stats={stats(picked.name).get(pickedState)} /> : null}
                </div>
                {pickedRuns.length ? (
                  <ul className="divide-y">
                    {pickedRuns.map((r) => (
                      <li key={r.run_id}>
                        <Link href={`/?run=${r.run_id}`} className="flex items-center justify-between gap-2 py-2 hover:text-primary">
                          <span className="min-w-0">
                            <span className="block truncate text-paragraph">{r.task}</span>
                            <span className="block text-paragraph-sm text-muted-foreground">
                              at {r.state} · {r.effort || 'unfiled'} · {ago(r.updated_at, now)} ago
                            </span>
                          </span>
                          <RunStatus status={r.status} />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-paragraph-sm text-muted-foreground">No task has reached this step.</p>
                )}
              </>
            ) : (
              <StepInSummary recipes={recipes} stats={stats} />
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

function StepFacts({ stats }: { stats?: StepStats }) {
  if (!stats) return <p className="text-paragraph-sm text-muted-foreground">No task has been here.</p>;
  return (
    <p className="text-paragraph-sm text-muted-foreground">
      {stats.here} here now · {stats.visits} visits · {stats.stepIns} step-ins
      {stats.visits ? ` (${Math.round((100 * stats.stepIns) / stats.visits)}% of visits)` : ''}
    </p>
  );
}

// StepInSummary ranks the steps where the person steps in most: answers and
// stops, against the step they happened in.
function StepInSummary({ recipes, stats }: { recipes: RecipeInfo[]; stats: (r: string) => Map<string, StepStats> }) {
  const rows = recipes
    .flatMap((r) => [...stats(r.name)].map(([state, s]) => ({ recipe: r.name, state, ...s })))
    .filter((x) => x.stepIns > 0)
    .sort((a, b) => b.stepIns - a.stepIns);
  return (
    <>
      <h2 className="text-headline-sm">Where you step in</h2>
      {rows.length ? (
        <ul className="divide-y">
          {rows.map((x) => (
            <li key={`${x.recipe}/${x.state}`}>
              <Link
                href={`/workflows?${new URLSearchParams({ recipe: x.recipe, state: x.state })}`}
                scroll={false}
                className="flex items-baseline justify-between gap-2 py-2 hover:text-primary"
              >
                <span className="text-paragraph">
                  {x.recipe} <span className="text-muted-foreground">· {x.state}</span>
                </span>
                <span className="text-paragraph-sm text-muted-foreground">
                  {x.stepIns} of {x.visits} visits
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-paragraph-sm text-muted-foreground">You haven&apos;t answered or stopped a task yet.</p>
      )}
    </>
  );
}

// Outcomes is a strip of how recent tasks ended, newest first.
function Outcomes({ runs, total }: { runs: Run[]; total: number }) {
  if (!runs.length) return <span>no finished tasks</span>;
  const ok = runs.filter((r) => r.status === 'succeeded').length;
  return (
    <span className="flex items-center gap-2" title={`${ok} of the last ${runs.length} done`}>
      <span className="flex gap-0.5">
        {runs.map((r) => (
          <span
            key={r.run_id}
            title={`${r.task}: ${r.status}`}
            className={cn(
              'size-2 rounded-full',
              r.status === 'succeeded' ? 'bg-success' : r.status === 'cancelled' ? 'bg-gray-300' : 'bg-destructive',
            )}
          />
        ))}
      </span>
      <span>{total} finished</span>
    </span>
  );
}
