import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';

import { RunStatus } from '@/components/run-status';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { WorkflowCard, workflowHref } from '@/components/workflow-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { deriveRuns } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';
import { span } from '@/lib/time';
import { DEFAULT_WINDOW, runHref, WINDOWS, type Window, windowSince, workflowStats, type WorkflowStats } from '@/lib/workflows';

// One workflow: its card in full, then how its runs went in a window (the
// last 30 days unless ?window= says 7d or all), the same numbers as GET
// /api/workflows/stats. Workshopping the recipe, its variants and its
// history go below the stats when they come.
export const dynamic = 'force-dynamic';

const LABELS: Record<Window, string> = { '7d': '7 days', '30d': '30 days', all: 'All time' };

export default async function Workflow({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  const owner = session.user;
  const name = decoded((await params).name);
  const picked = (await searchParams).window;
  const window: Window = (WINDOWS as readonly string[]).includes(picked ?? '') ? (picked as Window) : DEFAULT_WINDOW;
  const now = new Date();
  let data;
  try {
    const [recipes, events] = await Promise.all([dbRepo.recipes(owner), dbRepo.events(owner)]);
    data = { recipes, events };
  } catch (err) {
    logger.warn({ err }, 'failed to load a workflow');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  const { recipes, events } = data;
  const recipe = recipes.find((r) => r.name === name);
  if (!recipe && !deriveRuns(events).some((r) => r.recipe === name)) notFound();
  const stats = workflowStats(name, events, windowSince(window, now), now);

  return (
    <Padded>
      <Link href="/workflows" className="mb-3 inline-flex items-center gap-1 text-paragraph-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="size-4" />
        Workflows
      </Link>
      <div className="space-y-4">
        {recipe ? (
          <WorkflowCard recipe={recipe} />
        ) : (
          <h1 className="text-headline">
            {name} <span className="text-paragraph-sm text-muted-foreground">no longer in your repo</span>
          </h1>
        )}
        <Stats stats={stats} window={window} href={workflowHref(name)} now={now} />
      </div>
    </Padded>
  );
}

function Stats({ stats: s, window, href, now }: { stats: WorkflowStats; window: Window; href: string; now: Date }) {
  const time = (ms: number | null) => (ms === null ? '—' : span(ms));
  const ip = s.interventions;
  return (
    <Card size="sm">
      <CardHeader className="flex items-center justify-between gap-3">
        <CardTitle className="text-headline-sm">How it runs</CardTitle>
        <nav aria-label="Window" className="flex gap-1">
          {WINDOWS.map((w) => (
            <Button key={w} asChild size="xs" variant={w === window ? 'secondary' : 'muted'}>
              <Link href={w === DEFAULT_WINDOW ? href : `${href}?window=${w}`} aria-current={w === window ? 'page' : undefined} scroll={false}>
                {LABELS[w]}
              </Link>
            </Button>
          ))}
        </nav>
      </CardHeader>
      <CardContent className="space-y-6">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Figure label="Runs" value={String(s.runs)} hint={s.running ? `${s.running} still going` : undefined} />
          <Figure
            label="Succeeded"
            value={s.success_rate === null ? '—' : `${Math.round(s.success_rate * 100)}%`}
            hint={s.succeeded + s.failed ? `${s.succeeded} of ${s.succeeded + s.failed} finished` : undefined}
          />
          <Figure label="Median wall time" value={time(s.wall_ms.median)} />
          <Figure label="p90 wall time" value={time(s.wall_ms.p90)} />
          <Figure
            label="Interventions per merged PR"
            value={ip?.per_pr == null ? '—' : ip.per_pr.toFixed(1)}
            hint={ip ? `${ip.count} in ${ip.merged_prs} merged ${ip.merged_prs === 1 ? 'PR' : 'PRs'}` : 'not counted yet'}
          />
        </dl>

        <section className="space-y-2">
          <h2 className="text-paragraph font-medium">Median time per step</h2>
          {s.steps.length ? (
            <Table variant="contained">
              <TableHeader>
                <TableRow>
                  <TableHead>Step</TableHead>
                  <TableHead className="text-right">Runs</TableHead>
                  <TableHead className="text-right">Median</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.steps.map((st) => (
                  <TableRow key={st.state}>
                    <TableCell>{st.state}</TableCell>
                    <TableCell className="text-right tabular-nums">{st.runs}</TableCell>
                    <TableCell className="text-right tabular-nums">{time(st.median_ms)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-paragraph-sm text-muted-foreground">No finished steps in this window.</p>
          )}
        </section>

        <section className="space-y-2">
          <h2 className="text-paragraph font-medium">Latest runs</h2>
          {s.latest.length ? (
            <Table variant="contained">
              <TableHeader>
                <TableRow>
                  <TableHead>Task</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Started</TableHead>
                  <TableHead className="text-right">Wall time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.latest.map((r) => (
                  <TableRow key={r.run_id}>
                    <TableCell className="max-w-[480px]">
                      <Link href={runHref(r)} className="block truncate hover:underline" title={r.task}>
                        {r.name ?? (r.task.split('\n')[0] || r.run_id)}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <RunStatus status={r.status} />
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground tabular-nums">
                      {r.started_at ? `${span(now.getTime() - Date.parse(r.started_at))} ago` : '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{time(r.wall_ms)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-paragraph-sm text-muted-foreground">No runs in this window.</p>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-paragraph-sm text-muted-foreground">{label}</dt>
      <dd className="text-headline tabular-nums">{value}</dd>
      {hint ? <dd className="text-paragraph-sm text-muted-foreground">{hint}</dd> : null}
    </div>
  );
}

// decoded is a route param without its escapes, once, whether or not Next
// left them in.
function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-[1180px] px-6 py-8">{children}</div>;
}
