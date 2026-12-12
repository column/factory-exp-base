import { Inbox } from '@/components/inbox';
import { Shortcuts } from '@/components/shortcuts';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { agentName, deriveRuns, desk, unretired } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';
import { paletteItems, type Item } from '@/lib/shortcuts';

// The inbox: what needs the person, a line each with its action.
export const dynamic = 'force-dynamic';

export default async function InboxPage() {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  let data, items: Item[];
  try {
    [data, items] = await Promise.all([desk(dbRepo, session.user), palette(session.user)]);
  } catch (err) {
    logger.warn({ err }, 'failed to load the inbox');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  return (
    <Padded>
      <Shortcuts items={items} />
      <h1 className="mb-4 text-headline-sm">Inbox</h1>
      <Inbox data={data} />
    </Padded>
  );
}

// palette is what the palette searches, as the Chief of staff page reads
// it; none when that fails, so the inbox still shows.
async function palette(owner: string): Promise<Item[]> {
  try {
    const [every, events, agents] = await Promise.all([dbRepo.projects(owner, true), dbRepo.events(owner), dbRepo.agents(owner)]);
    const { runs, projects } = unretired(every, deriveRuns(events));
    return paletteItems(runs, projects, agents.map((a) => ({ id: a.id, name: agentName(a, projects) })));
  } catch (err) {
    logger.warn({ err }, 'failed to load the palette');
    return [];
  }
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="w-full px-6 py-6">{children}</div>;
}
