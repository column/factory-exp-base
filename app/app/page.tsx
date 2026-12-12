import Link from 'next/link';
import { redirect } from 'next/navigation';

import { AgentFrame } from '@/components/agent-frame';
import { AgentName } from '@/components/agent-name';
import { FactoryTree } from '@/components/factory-tree';
import { HealthDot } from '@/components/health-dot';
import { ParamLink } from '@/components/param-link';
import { Keys } from '@/components/keys';
import { Panels } from '@/components/panels';
import { Shortcuts } from '@/components/shortcuts';
import { PaneCollapse, TreePane } from '@/components/tree-pane';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { agentName, CHIEF, deriveRuns, homeSession, unretired } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { resolveLink, type Found } from '@/lib/names';
import { getCurrentSession } from '@/lib/session';
import { paletteItems } from '@/lib/shortcuts';
import { paneScript } from '@/lib/tree-pane';
import { health, tree } from '@/lib/view';

// The Chief of staff page, the app's top: a chat with the chief, which the
// person delegates to, on the left; their whole factory on the right as a
// tree to explore. The chief is created on the first visit. Panels says what opens beside it. Links into the tree,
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
    const [events, recipes, agents, asks, pending, recent, beats, every, briefs] = await Promise.all([
      dbRepo.events(owner),
      dbRepo.recipes(owner),
      dbRepo.agents(owner),
      dbRepo.asks(owner),
      dbRepo.pendingRequests(owner),
      dbRepo.recentRequests(owner, 100),
      dbRepo.heartbeats(owner),
      dbRepo.projects(owner, true),
      dbRepo.briefs(owner),
    ]);
    data = { ...unretired(every, deriveRuns(events)), recipes, agents, asks, pending, recent, beats, briefs };
  } catch (err) {
    logger.warn({ err }, 'failed to load the chief of staff page');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  const { runs, recipes, agents, asks, pending, recent, beats, projects, briefs } = data;
  const named = agents.map((a) => ({ id: a.id, name: agentName(a, projects) }));
  const link = resolveLink({ task: open.task, project: open.project, agent: open.agent }, runs, projects, named);
  if (link && 'open' in link && (open.task || open.project || link.open.agent !== open.agent)) {
    redirect(`/?${new URLSearchParams(link.open)}`);
  }
  const factory = tree(runs, projects, agents, recipes, pending, recent, asks, now, briefs);
  const chief = agents.filter((a) => a.role === CHIEF).at(-1);
  const url = homeSession(chief?.session_id);
  const name = chief ? agentName(chief, projects) : 'Chief of staff';
  const pulse = health(beats, now);

  return (
    <div className={`flex ${screen}`}>
      <Keys />
      <Shortcuts items={paletteItems(runs, projects, named)} />
      <section className="flex min-w-0 flex-1 flex-col border-r">
        <header className="flex items-center gap-3 border-b px-4 py-2.5">
          <h1 className="flex min-w-0 flex-1 text-headline-sm">
            {chief ? <AgentName key={name} id={chief.id} name={name} /> : name}
          </h1>
          <ParamLink set={{ notebook: 'factory' }} className="text-paragraph-sm text-muted-foreground hover:text-foreground">
            Docs
          </ParamLink>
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
        <div className="flex min-h-0 flex-1 flex-col">
          {url ? (
            <AgentFrame key={url} href={url} title={name} fill className="min-h-0 flex-1" />
          ) : (
            <p className="m-auto text-paragraph-sm text-muted-foreground">
              {chief ? 'Starting' : `No ${CHIEF} role`}
            </p>
          )}
        </div>
      </section>
      <script dangerouslySetInnerHTML={{ __html: paneScript() }} />
      <TreePane dot={factory.dot}>
        <FactoryTree
          tree={factory}
          at={now.toISOString()}
          actions={<PaneCollapse />}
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
