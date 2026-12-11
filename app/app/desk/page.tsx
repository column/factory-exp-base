import { Desk } from '@/components/desk';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { desk } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

// The desk, full width: what explicitly needs the person, each with its
// action. The briefing is status; the desk is actions.
export const dynamic = 'force-dynamic';

export default async function DeskPage() {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  const now = new Date();
  let data;
  try {
    data = await desk(dbRepo, session.user, now);
  } catch (err) {
    logger.warn({ err }, 'failed to load the desk');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  return (
    <Padded>
      <h1 className="mb-4 text-headline-sm">Desk</h1>
      <Desk data={data} now={now} />
    </Padded>
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="w-full px-6 py-6">{children}</div>;
}
