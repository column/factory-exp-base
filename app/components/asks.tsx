import { answerRun } from '@/app/actions';
import { Button } from '@/components/ui/button';
import type { RequestRow } from '@/lib/api';
import type { Waiting } from '@/lib/view';

// Asks are thin lines above a project's lead, only while something there
// waits on the person: each question with its answers, to give or leave to
// the lead, by name (which is asked first when there is one), and any request of
// theirs that couldn't be applied.
export function Asks({
  waiting,
  refused,
  lead = 'the lead',
  names = {},
}: {
  waiting: Waiting[];
  refused: (RequestRow & { task?: string })[];
  lead?: string; // the project's lead's name
  names?: Record<number, string>; // agents' names by id, for the lead that was asked
}) {
  return (
    <>
      {waiting.map((r) => (
        <form
          key={r.run_id}
          action={answerRun}
          className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-paragraph-sm"
        >
          <input type="hidden" name="run_id" value={r.run_id} />
          <input type="hidden" name="wait_seq" value={r.wait_seq} />
          <p className="min-w-0 flex-1 truncate" title={r.reason || undefined}>
            <span className="font-medium" title={r.description}>{r.name}</span>
            <span className="text-muted-foreground"> · {r.reason || `waiting at ${r.state}`}</span>
            {r.lead === 'left' ? <span> · {(r.asked && names[r.asked]) || 'the lead'} left it for you{r.why ? `: ${r.why}` : ''}</span> : null}
          </p>
          {r.pending ? (
            <span className="shrink-0 text-muted-foreground">Answer sent</span>
          ) : (
            <>
              {r.outcomes.map((o) => (
                <Button key={o} type="submit" name="outcome" value={o} size="xs">
                  {o}
                </Button>
              ))}
              {r.lead === 'left' ? null : (
                <span className="shrink-0 text-muted-foreground">
                  {r.lead === 'asked' ? `or leave it with ${(r.asked && names[r.asked]) || 'the lead'}` : `or leave it to ${lead}`}
                </span>
              )}
            </>
          )}
        </form>
      ))}
      {refused.map((q) => (
        <p
          key={q.id}
          className="truncate rounded-md border border-destructive/30 px-3 py-1.5 text-paragraph-sm text-destructive"
          title={q.error ?? undefined}
        >
          {q.kind === 'create_agent'
            ? 'A new agent couldn’t start'
            : `Your ${q.kind === 'stop' ? 'stop' : q.kind === 'answer' ? 'answer' : 'request'}${q.task ? ` on ${q.task}` : ''} couldn’t be applied`}
          : {q.error}
        </p>
      ))}
    </>
  );
}
