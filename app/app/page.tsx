import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NotebookPen } from 'lucide-react';

import { Asks } from '@/components/asks';
import { HealthDot } from '@/components/health-dot';
import { Keys } from '@/components/keys';
import { LeadSlot } from '@/components/lead-slot';
import { NewProject } from '@/components/new-project';
import { projectHref, ProjectRail } from '@/components/project-rail';
import { AgentName } from '@/components/agent-name';
import { AgentPanel } from '@/components/agent-panel';
import { ProjectPanel } from '@/components/project-panel';
import { RunPanel } from '@/components/run-panel';
import { SideSheet } from '@/components/side-sheet';
import { Tasks } from '@/components/tasks';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { Button } from '@/components/ui/button';
import { agentName, deriveRuns, history, LEAD, leadOf, runIdPattern, type RequestRow } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';
import { health, lanes, needsYou } from '@/lib/view';

// The command view: the person's projects down the left, and the selected
// one's lead to talk to, with what waits on them there above it and its
// tasks folded away below. ?project= picks the project; ?run= opens a task
// beside it, ?agent= an agent (&tab=notebook for its notebook), and ?proj=
// a project's details and notebook.
export const dynamic = 'force-dynamic';

const screen = 'h-[calc(100svh_-_var(--column-nav-height,0px))]';

export default async function Command({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  const owner = session.user;
  const { project: picked, run: open, agent: openAgent, proj: openProject, tab, all } = await searchParams;
  const now = new Date();
  let data;
  try {
    // The notebook of the agent or project open beside the page, if any.
    const scope = open ? undefined : openAgent ? `agent:${openAgent}` : openProject ? `project:${openProject}` : undefined;
    const [events, recipes, roles, agents, asks, pending, recent, beats, projects, openEvents, notes] = await Promise.all([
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
      scope ? dbRepo.notes(owner, scope) : Promise.resolve([]),
    ]);
    data = { runs: deriveRuns(events), recipes, roles, agents, asks, pending, recent, beats, projects, openEvents, notes };
  } catch (err) {
    logger.warn({ err }, 'failed to load the command view');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  const { runs, recipes, roles, agents, asks, pending, recent, beats, projects, openEvents, notes } = data;
  const rail = lanes(runs, projects, now, all === '1', agents);
  const canLead = roles.includes(LEAD);
  const pulse = health(beats, now);
  const dot = <HealthDot health={pulse} now={now} />;

  if (rail.length === 0) {
    return (
      <div className={`relative grid place-items-center ${screen}`}>
        <div className="absolute top-4 right-4">{dot}</div>
        <NewProject canLead={canLead} />
      </div>
    );
  }
  // A bare / goes to a project, so the page never swaps leads under the
  // person as projects come and go.
  const lane = rail.find((l) => l.effort === picked);
  if (!lane) redirect(projectHref(rail[0].effort));

  // A refused request belongs to its task's project, or its agent's.
  const effortOf = (q: RequestRow) => {
    const d = (q.data ?? {}) as { effort?: string; agent_id?: number };
    const agent = agents.find((a) => a.id === d.agent_id);
    return (
      runs.find((r) => r.run_id === q.run_id)?.effort ??
      d.effort ??
      projects.find((p) => agent && p.id === agent.project_id)?.name ??
      ''
    );
  };
  const needs = needsYou(runs, recipes, pending, recent, now, asks);
  // A question the lead has been asked and hasn't left for the person isn't
  // theirs yet: it shows above the lead, without a dot.
  const attention = new Set(
    [...needs.waiting.filter((r) => r.lead !== 'asked'), ...needs.ended].map((r) => r.effort).concat(needs.refused.map(effortOf)),
  );
  const refused = needs.refused
    .filter((q) => effortOf(q) === lane.effort)
    .map((q) => ({ ...q, task: runs.find((r) => r.run_id === q.run_id)?.task }));
  const opened = history(openEvents);
  const agent = agents.find((a) => String(a.id) === openAgent);
  const project = projects.find((p) => String(p.id) === openProject);
  const projectLead = project && leadOf(agents, project.id);
  const who: Record<string, string> = { person: 'you', ...Object.fromEntries(agents.map((a) => [`agent:${a.id}`, agentName(a, projects)])) };
  const leadName = lane.lead ? agentName(lane.lead, projects) : undefined;

  return (
    <div className={`flex ${screen}`}>
      <Keys />
      <ProjectRail
        lanes={rail}
        selected={lane.effort}
        attention={attention}
        roles={roles}
        projects={projects}
        agents={agents}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <header className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-headline-sm">{lane.effort || 'Unfiled'}</h1>
            {lane.project?.brief || !lane.project ? (
              <p className="truncate text-paragraph-sm text-muted-foreground" title={lane.project?.brief}>
                {lane.project ? lane.project.brief : 'Tasks filed under no project'}
              </p>
            ) : null}
          </div>
          {lane.project ? (
            <Button asChild size="xs" variant="muted">
              <Link href={`${projectHref(lane.effort)}&proj=${lane.project.id}`} scroll={false}>
                <NotebookPen />
                Notebook
              </Link>
            </Button>
          ) : null}
          {dot}
        </header>
        {pulse.failed ? (
          <p
            className="truncate rounded-md border border-destructive/30 px-3 py-1.5 text-paragraph-sm text-destructive"
            title={pulse.failed}
          >
            The factory needs a look: {pulse.failed.split('\n')[0]}
          </p>
        ) : null}
        <Asks waiting={needs.waiting.filter((r) => r.effort === lane.effort)} refused={refused} lead={leadName} names={Object.fromEntries(agents.map((a) => [a.id, agentName(a, projects)]))} />
        {lane.project ? <LeadSlot key={lane.project.id} project={lane.project} lead={lane.lead} canLead={canLead} /> : null}
        <Tasks
          key={lane.effort}
          runs={lane.runs}
          older={lane.older}
          more={all === '1' ? undefined : `${projectHref(lane.effort)}&all=1`}
          open={!lane.project}
          now={now}
        />
      </div>
      {opened ? (
        <SideSheet param="run">
          <RunPanel
            run={opened.run}
            steps={opened.steps}
            recipes={recipes}
            pending={pending.find((q) => q.run_id === opened.run.run_id && q.kind !== 'start')?.kind}
            now={now}
          />
        </SideSheet>
      ) : agent ? (
        <SideSheet param="agent" wide>
          <AgentPanel agent={agent} projects={projects} notes={notes} who={who} tab={tab} />
        </SideSheet>
      ) : project ? (
        <SideSheet param="proj" wide>
          <ProjectPanel
            project={project}
            lead={projectLead ? <AgentName id={projectLead.id} name={agentName(projectLead, projects)} /> : undefined}
            notes={notes}
            who={who}
          />
        </SideSheet>
      ) : null}
    </div>
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-[1180px] px-6 py-10">{children}</div>;
}
