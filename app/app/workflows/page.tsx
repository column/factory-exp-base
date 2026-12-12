import { NoDatabase, NoUser } from '@/components/unavailable';
import { WorkflowCard } from '@/components/workflow-card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';
import { DEFAULT_WINDOW, windowSince, workflowStats } from '@/lib/workflows';

// Workflows: the recipes in the person's repo, as their conductor last
// posted them, one card each with what it's for, its roles and its flow.
// A card opens the workflow with how its runs went.
export const dynamic = 'force-dynamic';

export default async function Workflows() {
  const session = await getCurrentSession();
  if (!session) return <Padded><NoUser /></Padded>;
  const owner = session.user;
  const now = new Date();
  let data;
  try {
    const [recipes, events] = await Promise.all([dbRepo.recipes(owner), dbRepo.events(owner)]);
    data = { recipes, events };
  } catch (err) {
    logger.warn({ err }, 'failed to load workflows');
    return <Padded><NoDatabase error={err instanceof Error ? err.message : String(err)} /></Padded>;
  }
  const { recipes, events } = data;
  const since = windowSince(DEFAULT_WINDOW, now);

  return (
    <Padded>
      <header className="mb-6 space-y-1">
        <h1 className="text-headline">Workflows</h1>
        <p className="text-paragraph-sm text-muted-foreground">
          The recipes in your repo&apos;s <code>recipes/</code>, as your conductor last posted them.
        </p>
      </header>
      {recipes.length ? (
        <div className="space-y-4">
          {[...recipes]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((r) => {
              const s = workflowStats(r.name, events, since, now);
              const aside =
                s.runs === 0
                  ? 'no runs in 30 days'
                  : `${s.runs} ${s.runs === 1 ? 'run' : 'runs'} in 30 days${s.success_rate === null ? '' : `, ${Math.round(s.success_rate * 100)}% succeeded`}`;
              return <WorkflowCard key={r.name} recipe={r} link aside={aside} />;
            })}
        </div>
      ) : (
        <Empty className="rounded-lg border py-16">
          <EmptyHeader>
            <EmptyTitle>No workflows yet</EmptyTitle>
            <EmptyDescription>They show here once your conductor posts the recipes in your repo, on its next tick.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Padded>
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-[1180px] px-6 py-8">{children}</div>;
}
