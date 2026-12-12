import { Inbox } from '@/components/inbox';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { desk } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

// The inbox: what needs the person, a line each with its action.
export const dynamic = 'force-dynamic';

export default async function InboxPage() {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  let data;
  try {
    data = await desk(dbRepo, session.user);
  } catch (err) {
    logger.warn({ err }, 'failed to load the inbox');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  return (
    <Padded>
      <h1 className="mb-4 text-headline-sm">Inbox</h1>
      <Inbox data={data} />
    </Padded>
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="w-full px-6 py-6">{children}</div>;
}
