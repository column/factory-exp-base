import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NotebookPen } from 'lucide-react';

import { AgentFrame } from '@/components/agent-frame';
import { AgentName } from '@/components/agent-name';
import { BriefCard } from '@/components/brief-card';
import { Briefing } from '@/components/briefing';
import { FactoryTree } from '@/components/factory-tree';
import { HealthDot } from '@/components/health-dot';
import { HomeTabs } from '@/components/home-tabs';
import { Keys } from '@/components/keys';
import { NewAgent } from '@/components/new-agent';
import { NewProject } from '@/components/new-project';
import { Panels } from '@/components/panels';
import { ParamLink } from '@/components/param-link';
import { PaneCollapse, TreePane } from '@/components/tree-pane';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { agentName, briefing, CHIEF, deriveRuns, homeSession, LEAD, unretired } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { resolveLink, type Found } from '@/lib/names';
import { getCurrentSession } from '@/lib/session';
import { paneScript } from '@/lib/tree-pane';
import { health, tree } from '@/lib/view';

// The Chief of staff page, the app's top: on the left, the factory's brief,
// which the chief keeps, over the briefing, where the person lands and
// decides, and a tab with the chat they delegate through; their whole
// factory on the right as a tree to explore. The chief is created on the
// first visit. Panels says what opens beside it. Links into the tree,
// ?task=<name> (&project=<name>), ?project=<name> and ?agent=<name or id>,
// go to the node's panel, which the tree unfolds to and selects.
export const dynamic = 'force-dynamic';

const screen = 'h-[calc(100svh_-_var(--column-nav-height,0px))]';

// CHIEF_HELLO is the chief of staff's first message.
const CHIEF_HELLO =
  "Look over my factory: the projects, their leads and tasks, and the notebooks. Then tell me in a few lines what's in flight and what needs me, if anything.";

export default async function ChiefOfStaff({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  const owner = session.user;
  const open = await searchParams;
  const now = new Date();
  let data;
  try {
    const roles = await dbRepo.roles(owner);
    // One chief per person, made the first time they come here.
    if (roles.includes(CHIEF)) await dbRepo.ensureAgent(owner, CHIEF, CHIEF_HELLO);
    const [events, recipes, agents, asks, pending, recent, beats, every, briefs, briefed] = await Promise.all([
      dbRepo.events(owner),
      dbRepo.recipes(owner),
      dbRepo.agents(owner),
      dbRepo.asks(owner),
      dbRepo.pendingRequests(owner),
      dbRepo.recentRequests(owner, 100),
      dbRepo.heartbeats(owner),
      dbRepo.projects(owner, true),
      dbRepo.briefs(owner),
      briefing(dbRepo, owner),
    ]);
    data = { ...unretired(every, deriveRuns(events)), recipes, roles, agents, asks, pending, recent, beats, briefs, briefed };
  } catch (err) {
    logger.warn({ err }, 'failed to load the chief of staff page');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  const { runs, recipes, roles, agents, asks, pending, recent, beats, projects, briefs, briefed } = data;
  const link = resolveLink(
    { task: open.task, project: open.project, agent: open.agent },
    runs,
    projects,
    agents.map((a) => ({ id: a.id, name: agentName(a, projects) })),
  );
  if (link && 'open' in link && (open.task || open.project || link.open.agent !== open.agent)) {
    redirect(`/?${new URLSearchParams(link.open)}`);
  }
  const factory = tree(runs, projects, agents, recipes, pending, recent, asks, now, briefs);
  const brief = briefs.find((b) => b.scope === 'factory');
  const writer = (by: string) => {
    const a = agents.find((a) => `agent:${a.id}` === by);
    return by === 'person' ? 'you' : a ? agentName(a, projects) : undefined;
  };
  const chief = agents.filter((a) => a.role === CHIEF).at(-1);
  const url = homeSession(chief?.session_id);
  const name = chief ? agentName(chief, projects) : 'Chief of staff';
  const pulse = health(beats, now);

  return (
    <div className={`flex ${screen}`}>
      <Keys />
      <section className="flex min-w-0 flex-1 flex-col border-r">
        <header className="flex items-center gap-3 border-b px-4 py-2.5">
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <h1 className="flex min-w-0 text-headline-sm">
              {chief ? <AgentName key={name} id={chief.id} name={name} /> : name}
            </h1>
            {chief && chief.name ? <span className="shrink-0 text-paragraph-sm text-muted-foreground">Chief of staff</span> : null}
          </div>
          {chief ? (
            <ParamLink
              set={{ agent: String(chief.id), tab: 'notebook' }}
              className="inline-flex items-center gap-1 text-paragraph-sm text-muted-foreground hover:text-foreground"
            >
              <NotebookPen className="size-3.5" />
              Notebook
            </ParamLink>
          ) : null}
          <HealthDot health={pulse} now={now} />
        </header>
        {pulse.failed ? (
          <p
            className="mx-4 mt-3 truncate rounded-md border border-destructive/30 px-3 py-1.5 text-paragraph-sm text-destructive"
            title={pulse.failed}
          >
            The factory needs a look: {pulse.failed.split('\n')[0]}
          </p>
        ) : null}
        {link && !('open' in link) ? <LinkNotice found={link} /> : null}
        <BriefCard
          body={brief?.body}
          at={brief?.updated_at}
          by={brief && writer(brief.updated_by)}
          now={now}
          empty="Your chief of staff keeps the factory's brief here: what's moving, what's stuck, and what needs you, most important first."
          className="border-b px-4 py-3"
        />
        <HomeTabs
          briefing={<Briefing data={briefed} now={now} />}
          chat={
            <>
              {url ? (
                <AgentFrame key={url} href={url} title={name} fill className="min-h-0 flex-1" />
              ) : (
                <div className="m-auto max-w-sm space-y-1 text-center text-paragraph-sm text-muted-foreground">
                  {chief ? (
                    <>
                      <p className="text-paragraph text-foreground">Your chief of staff is starting</p>
                      <p>Its chat shows here once the factory has started its session, within a few seconds of the next pass.</p>
                    </>
                  ) : (
                    <>
                      <p className="text-paragraph text-foreground">No chief of staff yet</p>
                      <p>
                        Add a {CHIEF} role (agents/{CHIEF}.md) to your repo. Once the next tick reads it, coming here starts your
                        chief of staff.
                      </p>
                    </>
                  )}
                </div>
              )}
            </>
          }
        />
      </section>
      <script dangerouslySetInnerHTML={{ __html: paneScript() }} />
      <TreePane dot={factory.dot}>
        <FactoryTree
          tree={factory}
          person={session.displayName ?? owner.split('@')[0]}
          at={now.toISOString()}
          actions={
            <>
              <NewProject canLead={roles.includes(LEAD)} />
              <NewAgent roles={roles} projects={projects} />
              <PaneCollapse />
            </>
          }
        />
      </TreePane>
      <Panels owner={owner} open={open} runs={runs} agents={agents} projects={projects} recipes={recipes} pending={pending} now={now} overChat />
    </div>
  );
}

// LinkNotice is a link into the tree that names no one node: the nodes it
// could mean, or why it names none.
function LinkNotice({ found }: { found: Exclude<Found, { open: unknown }> }) {
  return (
    <div className="mx-4 mt-3 space-y-1 rounded-md border px-3 py-2 text-paragraph-sm">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-medium">{'missing' in found ? found.missing : `${found.what}: pick one`}</p>
        <Link href="/" className="text-muted-foreground hover:text-foreground">
          Dismiss
        </Link>
      </div>
      {'matches' in found ? (
        <ul className="space-y-0.5">
          {found.matches.map((m) => (
            <li key={JSON.stringify(m.open)} className="truncate">
              <Link href={`/?${new URLSearchParams(m.open)}`} className="text-primary hover:underline">
                {m.label}
              </Link>{' '}
              <span className="text-muted-foreground">{m.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-[1180px] px-6 py-10">{children}</div>;
}
