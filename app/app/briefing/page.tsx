import { Briefing } from '@/components/briefing';
import { HealthDot } from '@/components/health-dot';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { briefing } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';
import { health } from '@/lib/view';

// The briefing, full width: what the chief of staff says needs the person,
// is in flight and is done, with the leads' open decisions to decide.
export const dynamic = 'force-dynamic';

export default async function BriefingPage() {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  const owner = session.user;
  const now = new Date();
  let data;
  try {
    const [brief, beats] = await Promise.all([briefing(dbRepo, owner), dbRepo.heartbeats(owner)]);
    data = { brief, beats };
  } catch (err) {
    logger.warn({ err }, 'failed to load the briefing');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  return (
    <Padded>
      <header className="mb-4 flex items-center gap-3">
        <h1 className="flex-1 text-headline-sm">Briefing</h1>
        <HealthDot health={health(data.beats, now)} now={now} />
      </header>
      <Briefing data={data.brief} now={now} />
    </Padded>
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="w-full px-6 py-6">{children}</div>;
}
