import { ArrowUpRight, Bot, ChevronRight, GitPullRequest, MessageSquare } from 'lucide-react';

import { AgentFrame } from '@/components/agent-frame';
import { AnswerForm } from '@/components/answer-form';
import { Markdown } from '@/components/markdown';
import { ParamLink } from '@/components/param-link';
import { RunStatus, statusWord } from '@/components/run-status';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { homeUrl, outcomes, prUrl, type RecipeInfo, type Run, type Step, type Turn } from '@/lib/api';
import { taskSummary } from '@/lib/summary';
import { active, ago, elapsed, span } from '@/lib/view';

const ms = (iso?: string) => (iso ? Date.parse(iso) : 0);

// RunPanel is one task drilled into: its name and a line on what it is, a
// strip with its status, PR, chat and stop, who is on it and where, the
// answer it can take, its history turn by turn, and its full instructions.
export function RunPanel({
  run,
  steps,
  recipes,
  pending,
  now,
}: {
  run: Run;
  steps: Step[];
  recipes: RecipeInfo[];
  pending?: string;
  now: Date;
}) {
  const pr = prUrl(run.pr);
  const summary = taskSummary(run.description);
  return (
    <>
      <SheetHeader className="gap-2 border-b pr-12">
        <SheetTitle className="text-headline-sm">{run.name}</SheetTitle>
        <SheetDescription className="truncate" title={summary}>
          {summary || <>{run.effort || 'Unfiled'} · <span className="font-mono">{run.run_id}</span></>}
        </SheetDescription>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-paragraph-sm text-muted-foreground">
          <RunStatus status={run.status} />
          <span>at {run.state}</span>
          <span>·</span>
          <span>
            {run.turns} {run.turns === 1 ? 'turn' : 'turns'}
          </span>
          <span>·</span>
          <span>{elapsed(run, now)}</span>
          {pr ? (
            <a href={pr} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
              <GitPullRequest className="size-3.5" />
              {pr.replace('https://github.com/', '')}
            </a>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            {run.point ? (
              <ParamLink set={{ turn: run.run_id }} className={buttonVariants({ size: 'sm', variant: 'secondary' })}>
                <MessageSquare />
                Open chat
              </ParamLink>
            ) : null}
            {run.status !== 'waiting' && active(run) ? <AnswerForm run={run.run_id} outcomes={[]} pending={pending} /> : null}
          </div>
        </div>
      </SheetHeader>

      <div className="space-y-6 p-4">
        <Agent run={run} now={now} />

        {run.status === 'waiting' ? (
          <section className="space-y-2">
            <h3 className="text-paragraph font-medium">Waiting on you at {run.state}</h3>
            {run.reason ? <p className="text-paragraph-sm text-muted-foreground">{run.reason}</p> : null}
            <AnswerForm run={run.run_id} waitSeq={run.wait_seq} outcomes={outcomes(recipes, run.recipe, run.state)} pending={pending} roomy />
          </section>
        ) : null}

        <section className="space-y-3">
          <h3 className="text-paragraph font-medium">History</h3>
          <ol className="space-y-3 border-l pl-4">
            {steps.map((s, i) => (
              <li key={i} className="relative">
                <span className="absolute top-2 -left-[19px] size-1.5 rounded-full bg-gray-400" aria-hidden />
                <StepLine step={s} now={now} />
              </li>
            ))}
          </ol>
        </section>

        {run.description ? (
          <Collapsible className="rounded-lg border">
            <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2.5 text-left text-paragraph font-medium">
              <ChevronRight className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
              Instructions
            </CollapsibleTrigger>
            <CollapsibleContent className="px-3 pb-3">
              <Markdown text={run.description} />
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    </>
  );
}

// Agent is who is on the task: the session of its current or last agent
// turn, and the way to talk to it. While the task is active its Home
// session sits here in a frame; after, a link. JPow takes a message only
// between turns.
function Agent({ run, now }: { run: Run; now: Date }) {
  const t = run.point;
  const url = homeUrl(t?.url);
  const live = run.turn;
  const chat = url && active(run);
  return (
    <section className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Bot className="size-4 shrink-0 text-muted-foreground" />
          {t ? (
            <div className="min-w-0">
              <p className="text-paragraph font-medium">
                {t.role} <span className="font-normal text-muted-foreground">· turn {t.turn} at {t.state}</span>
              </p>
              <p className="truncate font-mono text-paragraph-sm text-muted-foreground">{t.session ?? 'no session yet'}</p>
            </div>
          ) : (
            <p className="text-paragraph-sm text-muted-foreground">No agent has worked on this task yet.</p>
          )}
        </div>
        {url && !chat ? (
          <Button asChild size="sm" variant="secondary">
            <a href={url} target="_blank" rel="noreferrer">
              Open in Home
              <ArrowUpRight />
            </a>
          </Button>
        ) : null}
      </div>
      {live ? (
        <p className="text-paragraph-sm">
          <span className="text-muted-foreground">Now: </span>
          turn {live.turn} at {live.state}, {live.role ? `${live.role} is` : 'a script is'} {live.status} for {ago(live.started_at, now)}
          {url && live === t ? '. Messages reach it between turns.' : ''}
        </p>
      ) : null}
      {chat ? <AgentFrame href={url} title={`${t?.role ?? 'Agent'} session`} /> : null}
    </section>
  );
}

function StepLine({ step, now }: { step: Step; now: Date }) {
  const when = (
    <time className="shrink-0 text-paragraph-sm text-muted-foreground" title={step.at}>
      {ago(step.at, now)} ago
    </time>
  );
  const line = (text: React.ReactNode, extra?: React.ReactNode) => (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-paragraph-sm">{text}</p>
        {when}
      </div>
      {extra}
    </div>
  );
  switch (step.kind) {
    case 'start':
      return line(<>Started{step.effort ? ` in ${step.effort}` : ''}</>);
    case 'enter':
      return line(
        <>
          <span className="text-muted-foreground">To</span> {step.state}
        </>,
        step.reason ? <p className="text-paragraph-sm text-muted-foreground">{step.reason}</p> : null,
      );
    case 'turn':
      return <TurnLine turn={step.turn} now={now} when={when} />;
    case 'limit':
      return line(<span className="text-destructive">Limit spent at {step.state}: {step.reason}</span>);
    case 'wait':
      return line(<>Waited on you at {step.state}</>);
    case 'answer':
      return line(
        <>
          {step.by ? 'The lead answered' : 'You answered'} <Badge variant="outline">{step.outcome}</Badge>
        </>,
        step.note ? <p className="text-paragraph-sm whitespace-pre-wrap text-muted-foreground">{step.note}</p> : null,
      );
    case 'end':
      return line(<span className={step.end === 'succeeded' ? 'text-success' : step.end === 'cancelled' ? '' : 'text-destructive'}>Ended: {statusWord(step.end)}</span>,
        step.reason ? <p className="text-paragraph-sm text-muted-foreground">{step.reason}</p> : null);
  }
}

function TurnLine({ turn: t, now, when }: { turn: Turn; now: Date; when: React.ReactNode }) {
  const url = homeUrl(t.url);
  const took = t.finished_at ? span(ms(t.finished_at) - ms(t.started_at)) : `${t.status} for ${ago(t.started_at, now)}`;
  return (
    <div className="space-y-1.5 rounded-md border p-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-paragraph-sm">
          <span className="font-medium">Turn {t.turn}</span> at {t.state} · {t.role ?? 'script'}
          <span className="text-muted-foreground"> · {took}</span>
        </p>
        {when}
      </div>
      <p className="flex flex-wrap items-center gap-1.5 text-paragraph-sm text-muted-foreground">
        {t.role ? (
          url ? (
            <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
              session {t.session}
              <ArrowUpRight className="size-3" />
            </a>
          ) : (
            <span>{t.session ? `session ${t.session}` : `via ${t.provider}`}</span>
          )
        ) : t.command ? (
          <>
            ran <code className="rounded bg-muted px-1 py-0.5 font-mono text-[12px] break-all text-foreground">{t.command}</code>
          </>
        ) : null}
      </p>
      {t.outcome || (t.finished_at && t.status !== 'completed') ? (
        <div className="flex flex-wrap items-center gap-2">
          {t.outcome ? <Badge variant="outline">{t.outcome}</Badge> : null}
          {t.status !== 'completed' && t.finished_at ? <Badge variant="destructive">{t.status}</Badge> : null}
          {t.note ? <span className="text-paragraph-sm whitespace-pre-wrap">{t.note}</span> : null}
        </div>
      ) : null}
      {t.detail ? <p className="text-paragraph-sm text-destructive">{t.detail}</p> : null}
      {t.interventions?.map((i, n) => (
        <p key={n} className="text-paragraph-sm text-muted-foreground">
          You stepped in: {i}
        </p>
      ))}
      {t.tail ? (
        <details className="text-paragraph-sm">
          <summary className="cursor-pointer text-muted-foreground">Output</summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-[12px] whitespace-pre-wrap">{t.tail}</pre>
        </details>
      ) : null}
    </div>
  );
}
