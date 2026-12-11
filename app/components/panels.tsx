import { AgentName } from '@/components/agent-name';
import { AgentPanel } from '@/components/agent-panel';
import { FactoryPanel } from '@/components/factory-panel';
import { ProjectPanel } from '@/components/project-panel';
import { RunPanel } from '@/components/run-panel';
import { SideSheet } from '@/components/side-sheet';
import { TurnPanel } from '@/components/turn-panel';
import { agentName, history, LEAD, leadOf, runIdPattern, type Agent, type Project, type RecipeInfo, type RequestRow, type Run } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { activity, lanes } from '@/lib/view';

// Open is what a page has open beside it, from its search params: a task
// (?run=), a task's agent (?turn=<task>), an agent (?agent=, &tab= a mode
// such as notebook), a project (?proj=) or the whole factory's notebook
// (?notebook=factory). The first one set wins.
export type Open = { run?: string; turn?: string; agent?: string; proj?: string; notebook?: string; tab?: string };

// Panels draws the side panel a page has open, loading what only it needs:
// a task's history, an agent's activity, or a notebook. Both pages share it, so a node clicked
// anywhere opens the same panel.
export async function Panels({
  owner,
  open,
  runs,
  agents,
  projects,
  recipes,
  pending,
  now,
  overChat,
}: {
  owner: string;
  open: Open;
  runs: Run[];
  agents: Agent[];
  projects: Project[];
  recipes: RecipeInfo[];
  pending: RequestRow[];
  now: Date;
  overChat?: boolean; // see SideSheet
}) {
  const briefOf = async (scope: string) => (await dbRepo.briefs(owner)).find((b) => b.scope === scope);
  const who: Record<string, string> = { person: 'you', ...Object.fromEntries(agents.map((a) => [`agent:${a.id}`, agentName(a, projects)])) };

  if (open.run && runIdPattern.test(open.run)) {
    const opened = history(await dbRepo.events(owner, open.run));
    if (!opened) return null;
    // The name it goes by among its project's tasks.
    const named = runs.find((r) => r.run_id === opened.run.run_id);
    if (named) Object.assign(opened.run, { name: named.name, link: named.link });
    return (
      <SideSheet param="run" overChat={overChat}>
        <RunPanel
          run={opened.run}
          steps={opened.steps}
          recipes={recipes}
          pending={pending.find((q) => q.run_id === opened.run.run_id && q.kind !== 'start')?.kind}
          now={now}
        />
      </SideSheet>
    );
  }
  if (open.turn) {
    const run = runs.find((r) => r.run_id === open.turn);
    if (!run) return null;
    return (
      <SideSheet param="turn" wide overChat={overChat}>
        <TurnPanel key={run.run_id} run={run} now={now} />
      </SideSheet>
    );
  }
  const agent = agents.find((a) => String(a.id) === open.agent);
  if (agent) {
    const project = projects.find((p) => p.id === agent.project_id);
    const [starts, asks, writes] = await Promise.all([
      project && agent.role === LEAD ? dbRepo.leadStarts(owner, project.name) : Promise.resolve([]),
      dbRepo.asks(owner),
      dbRepo.writesBy(owner, `agent:${agent.id}`, 100),
    ]);
    // The waits and answers of the tasks it was asked about, for its answers.
    const asked = [...new Set(asks.filter((a) => a.agent_id === agent.id).map((a) => a.run_id))];
    const events = await dbRepo.eventsOf(owner, asked, ['waiting', 'answer']);
    return (
      <SideSheet param="agent" wide overChat={overChat}>
        <AgentPanel
          key={`${agent.id}:${open.tab ?? ''}`}
          agent={agent}
          projects={projects}
          notes={await dbRepo.notes(owner, `agent:${agent.id}`)}
          who={who}
          tab={open.tab}
          brief={await briefOf(`agent:${agent.id}`)}
          activity={activity(agent, agents, projects, runs, starts, asks, events, writes)}
          now={now}
        />
      </SideSheet>
    );
  }
  const project = projects.find((p) => String(p.id) === open.proj);
  if (project) {
    const lead = leadOf(agents, project.id);
    const lane = lanes(runs, projects, now, false, agents).find((l) => l.project?.id === project.id);
    return (
      <SideSheet param="proj" wide overChat={overChat}>
        <ProjectPanel
          key={`${project.id}:${open.tab ?? ''}`}
          project={project}
          tab={open.tab}
          lead={lead}
          leadName={lead ? <AgentName id={lead.id} name={agentName(lead, projects)} /> : undefined}
          notes={await dbRepo.notes(owner, `project:${project.id}`)}
          who={who}
          brief={await briefOf(`project:${project.id}`)}
          runs={lane?.runs ?? []}
          older={lane?.older ?? 0}
          now={now}
        />
      </SideSheet>
    );
  }
  if (open.notebook === 'factory') {
    return (
      <SideSheet param="notebook" wide overChat={overChat}>
        <FactoryPanel notes={await dbRepo.notes(owner, 'factory')} who={who} />
      </SideSheet>
    );
  }
  return null;
}
