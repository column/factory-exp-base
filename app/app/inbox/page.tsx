import { Square } from 'lucide-react';

import { answerRun, stopRun } from '@/app/actions';
import { RefreshButton } from '@/components/refresh-button';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty';
import { Textarea } from '@/components/textarea';
import { inbox, type InboxRun } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { recipes } from '@/lib/server';
import { getCurrentSession } from '@/lib/session';

// The inbox: the runs waiting on you. Pick an outcome, with a note if the
// next turn needs one, or stop the run.
export const dynamic = 'force-dynamic';

export default async function Inbox() {
  const session = await getCurrentSession();
  if (!session) return <NoUser />;
  let runs: InboxRun[];
  try {
    runs = (await inbox(dbRepo, recipes, session.user)).reverse();
  } catch (err) {
    logger.warn({ err }, 'failed to load the inbox');
    return <NoDatabase error={err instanceof Error ? err.message : String(err)} />;
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-headline">Inbox</h1>
          <p className="text-paragraph-sm text-muted-foreground">
            Runs waiting on you. Your conductor applies an answer on its next tick.
          </p>
        </div>
        <RefreshButton />
      </div>

      {runs.length === 0 ? (
        <Empty className="rounded-lg border py-16">
          <EmptyHeader>
            <EmptyTitle>Nothing waiting on you</EmptyTitle>
            <EmptyDescription>Runs show up here when they reach a human state.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="space-y-4">
          {runs.map((r) => (
            <WaitingRun key={r.run_id} run={r} />
          ))}
        </div>
      )}
    </div>
  );
}

function WaitingRun({ run }: { run: InboxRun }) {
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-headline-sm">
          {run.recipe} <span className="text-muted-foreground">at</span> {run.state}
        </h2>
        <span className="font-mono text-paragraph-sm text-muted-foreground">{run.run_id}</span>
      </div>
      <p className="text-paragraph whitespace-pre-wrap">{run.task}</p>
      {run.reason ? (
        <p className="text-paragraph-sm text-muted-foreground">Why it's here: {run.reason}</p>
      ) : null}

      {run.pending ? (
        <Badge variant="secondary">{run.pending} sent, waiting for your conductor</Badge>
      ) : (
        <form action={answerRun} className="space-y-3">
          <input type="hidden" name="run_id" value={run.run_id} />
          <input type="hidden" name="wait_seq" value={run.wait_seq} />
          <Textarea name="note" placeholder="Note for the next turn (optional)" maxLength={4000} rows={2} />
          <div className="flex flex-wrap items-center gap-2">
            {run.outcomes.map((o) => (
              <Button key={o} type="submit" name="outcome" value={o}>
                {o}
              </Button>
            ))}
            {run.outcomes.length === 0 ? (
              <span className="text-paragraph-sm text-muted-foreground">
                The outcomes show once your conductor posts your recipes.
              </span>
            ) : null}
            <Button type="submit" variant="secondary" formAction={stopRun} className="ml-auto">
              <Square />
              Stop
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
