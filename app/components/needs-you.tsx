import { AnswerForm } from '@/components/answer-form';
import { RunRow } from '@/components/run-row';
import { statusWord } from '@/components/run-status';
import { homeUrl, type RequestRow } from '@/lib/api';
import { ago, type NeedsYou as Needs } from '@/lib/view';

// NeedsYou lists what waits on the person, at the top of the command view
// and only when there is something: what holds the factory back (a failed
// tick, an engine commit that failed its checks, an app version that didn't
// build or waits on a migration), tasks to answer, tasks that failed or ran
// out of turns, and requests the conductor could not apply.
export function NeedsYou({ needs, now, failed, since }: { needs: Needs; now: Date; failed?: string; since?: Date }) {
  const { waiting, ended, refused } = needs;
  if (!failed && waiting.length + ended.length + refused.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-headline-sm">Needs you</h2>
      <div className="divide-y rounded-lg border">
        {failed ? (
          <div className="space-y-1 p-3">
            <Title task="The factory needs a look" detail="its last tick reported this" when={since ? ago(since, now) : '–'} bad />
            <pre className="max-h-48 overflow-auto rounded bg-muted p-2 font-mono text-[12px] whitespace-pre-wrap text-destructive">{failed}</pre>
          </div>
        ) : null}
        {waiting.map((r) => (
          <RunRow key={r.run_id} run={r.run_id} point={homeUrl(r.point?.url)} className="space-y-2 rounded-none p-3">
            <Title
              task={r.task}
              detail={`${r.recipe} · ${r.lead === 'asked' && !r.pending ? 'with lead' : 'waiting'} at ${r.state}${r.effort ? ` · ${r.effort}` : ''}`}
              when={ago(r.updated_at, now)}
            />
            {r.reason ? <p className="text-paragraph-sm text-muted-foreground">Why: {r.reason}</p> : null}
            {r.lead === 'left' && r.why ? <p className="text-paragraph-sm">Lead left it for you: {r.why}</p> : null}
            <AnswerForm run={r.run_id} waitSeq={r.wait_seq} outcomes={r.outcomes} pending={r.pending} />
          </RunRow>
        ))}
        {ended.map((r) => (
          <RunRow key={r.run_id} run={r.run_id} point={homeUrl(r.point?.url)} className="space-y-1 rounded-none p-3">
            <Title task={r.task} detail={`${r.recipe} · ${statusWord(r.status)} at ${r.state}${r.effort ? ` · ${r.effort}` : ''}`} when={ago(r.updated_at, now)} bad />
            {r.reason ? <p className="text-paragraph-sm text-muted-foreground">{r.reason}</p> : null}
          </RunRow>
        ))}
        {refused.map((q) => (
          <div key={q.id} className="space-y-1 p-3">
            <Title task={what(q)} detail="could not be applied" when={ago(q.applied_at!, now)} bad />
            <p className="text-paragraph-sm text-destructive">{q.error}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Title({ task, detail, when, bad }: { task: string; detail: string; when: string; bad?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate text-paragraph font-medium">{task}</p>
        <p className={bad ? 'text-paragraph-sm text-destructive' : 'text-paragraph-sm text-muted-foreground'}>{detail}</p>
      </div>
      <span className="shrink-0 text-paragraph-sm text-muted-foreground">{when} ago</span>
    </div>
  );
}

// what says what a request asked for, in the person's words.
function what(q: RequestRow): string {
  const d = (q.data ?? {}) as { recipe?: string; task?: string; outcome?: string };
  if (q.kind === 'start') return `Start ${d.recipe ?? 'a task'}: ${d.task ?? ''}`;
  if (q.kind === 'answer') return `Answer ${d.outcome ?? ''} on task ${q.run_id}`;
  if (q.kind === 'create_agent') return 'Start a new agent';
  return `Stop task ${q.run_id}`;
}
