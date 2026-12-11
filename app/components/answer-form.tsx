import { Square } from 'lucide-react';

import { answerRun, stopRun } from '@/app/actions';
import { Textarea } from '@/components/textarea';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

// AnswerForm answers a task that waits on the person, with one button per
// outcome its step takes and a note for the next turn, or stops it. Without
// a wait it only stops. The conductor applies either within seconds when its
// watcher runs, or at its next tick.
export function AnswerForm({
  run,
  waitSeq,
  outcomes,
  pending,
  roomy,
}: {
  run: string;
  waitSeq?: number;
  outcomes: string[];
  pending?: string;
  roomy?: boolean;
}) {
  if (pending) return <Badge variant="secondary">{pending === 'stop' ? 'Stop' : 'Answer'} sent, not applied yet</Badge>;
  return (
    <form action={answerRun} className="flex flex-col gap-2">
      {/* Enter in the note would click the first button and send its outcome
          (or Stop). A disabled first submit button makes Enter do nothing. */}
      <button type="submit" disabled hidden aria-hidden />
      <input type="hidden" name="run_id" value={run} />
      {waitSeq ? <input type="hidden" name="wait_seq" value={waitSeq} /> : null}
      {roomy ? (
        <Textarea name="note" placeholder="Note for the next turn (optional)" maxLength={4000} rows={2} />
      ) : waitSeq ? (
        <Input name="note" inputSize="sm" placeholder="Note for the next turn (optional)" maxLength={4000} autoComplete="off" />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {waitSeq
          ? outcomes.map((o) => (
              <Button key={o} type="submit" name="outcome" value={o} size="sm">
                {o}
              </Button>
            ))
          : null}
        {waitSeq && outcomes.length === 0 ? (
          <span className="text-paragraph-sm text-muted-foreground">The answers show once this workflow is posted, at the next tick.</span>
        ) : null}
        <Button type="submit" variant="secondary" size="sm" formAction={stopRun} className="ml-auto">
          <Square />
          Stop task
        </Button>
      </div>
    </form>
  );
}
