import { Agents } from '@/components/agents';
import { CommandBar } from '@/components/command-bar';
import { HealthDot } from '@/components/health-dot';
import { Keys } from '@/components/keys';
import { NeedsYou } from '@/components/needs-you';
import { RunMap } from '@/components/run-map';
import { RunPanel } from '@/components/run-panel';
import { RunSheet } from '@/components/run-sheet';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Kbd } from '@/components/ui/kbd';
import { deriveRuns, history, LEAD, runIdPattern } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';
import { health, lanes, needsYou } from '@/lib/view';

// The command view: whether the factory is healthy, what needs the person,
// and every project with its tasks on the way through their workflows.
// ?run= opens one task's history beside it.
export const dynamic = 'force-dynamic';

export default async function Command({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await getCurrentSession();
  if (!session) return <NoUser />;
  const owner = session.user;
  const { run: open, all } = await searchParams;
  const now = new Date();
  let data;
  try {
    const [events, recipes, roles, agents, asks, pending, recent, beats, projects, openEvents] = await Promise.all([
      dbRepo.events(owner),
      dbRepo.recipes(owner),
      dbRepo.roles(owner),
      dbRepo.agents(owner),
      dbRepo.asks(owner),
      dbRepo.pendingRequests(owner),
      dbRepo.recentRequests(owner, 100),
      dbRepo.heartbeats(owner),
      dbRepo.projects(owner),
      open && runIdPattern.test(open) ? dbRepo.events(owner, open) : Promise.resolve([]),
    ]);
    data = { runs: deriveRuns(events), recipes, roles, agents, asks, pending, recent, beats, projects, openEvents };
  } catch (err) {
    logger.warn({ err }, 'failed to load the command view');
    return <NoDatabase error={err instanceof Error ? err.message : String(err)} />;
  }
  const { runs, recipes, roles, agents, asks, pending, recent, beats, projects, openEvents } = data;
  const map = lanes(runs, projects, now, all === '1', agents);
  const opened = history(openEvents);

  const pulse = health(beats, now);
  return (
    <div className="space-y-6">
      <Keys />
      <header className="flex items-center gap-2">
        <h1 className="text-headline">Command</h1>
        <HealthDot health={pulse} now={now} />
      </header>
      <div className="space-y-1.5">
        <CommandBar recipes={recipes} projects={projects} roles={roles} />
        <div className="flex flex-wrap gap-3 text-paragraph-sm text-muted-foreground">
          <span>
            <Kbd>j</Kbd> <Kbd>k</Kbd> move
          </span>
          <span>
            <Kbd>↵</Kbd> open
          </span>
          <span>
            <Kbd>o</Kbd> open its agent
          </span>
          <span>
            <Kbd>n</Kbd> new task
          </span>
        </div>
      </div>
      <NeedsYou needs={needsYou(runs, recipes, pending, recent, now, asks)} now={now} failed={pulse.failed} since={pulse.tick?.at} />
      {map.length ? (
        <RunMap lanes={map} recipes={recipes} now={now} all={all === '1'} canLead={roles.includes(LEAD)} />
      ) : (
        <Empty className="rounded-lg border py-16">
          <EmptyHeader>
            <EmptyTitle>Nothing yet</EmptyTitle>
            <EmptyDescription>Make a project, then start a task in it from the bar above.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <Agents agents={agents} projects={projects} now={now} />
      {opened ? (
        <RunSheet>
          <RunPanel
            run={opened.run}
            steps={opened.steps}
            recipes={recipes}
            pending={pending.find((q) => q.run_id === opened.run.run_id && q.kind !== 'start')?.kind}
            now={now}
          />
        </RunSheet>
      ) : null}
    </div>
  );
}
