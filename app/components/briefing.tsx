import Link from 'next/link';
import { ArrowRight, NotebookPen } from 'lucide-react';

import { DecisionForm } from '@/components/decision-form';
import { Markdown } from '@/components/markdown';
import { Badge } from '@/components/ui/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import type { Briefing as Data, OpenDecision } from '@/lib/api';
import { choices, DECISIONS, splitNeedsYou } from '@/lib/briefing';
import { ago } from '@/lib/time';

// Briefing is where the person reviews the factory and decides: the doc
// the chief of staff keeps at factory/briefing (Needs you, In flight,
// Done), with every lead's open decision under Needs you, each with its
// buttons, and a link to the desk, where everything that needs them is.
export function Briefing({ data, now }: { data: Data; now: Date }) {
  const { doc, decisions } = data;
  const split = doc ? splitNeedsYou(doc.body) : undefined;
  const open = decisions.length ? <Decisions decisions={decisions} now={now} /> : null;
  const toDesk = (
    <Link href="/desk" className="inline-flex items-center gap-1 text-paragraph-sm text-primary hover:underline">
      Everything that needs you is on your desk
      <ArrowRight className="size-3.5" />
    </Link>
  );
  return (
    <div className="space-y-4">
      {doc ? (
        <p className="text-paragraph-sm text-muted-foreground">Updated {ago(doc.updated_at, now)} ago</p>
      ) : null}
      {split ? (
        <>
          <Markdown text={split.head} />
          {toDesk}
          {open}
          {split.rest ? <Markdown text={split.rest} /> : null}
        </>
      ) : (
        <>
          <div className="space-y-3">
            <h2 className="text-small-headline">Needs you</h2>
            {toDesk}
            {open}
          </div>
          {doc ? (
            <Markdown text={doc.body} />
          ) : (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <NotebookPen />
                </EmptyMedia>
                <EmptyTitle>No briefing yet</EmptyTitle>
                <EmptyDescription>
                  Your chief of staff writes it, in the factory notebook as <code>briefing</code>: what needs you, what’s in
                  flight and what’s done. Ask it for one in the chat.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </>
      )}
    </div>
  );
}

// Decisions are open decisions, each with its buttons and a note.
export function Decisions({ decisions, now }: { decisions: OpenDecision[]; now: Date }) {
  return (
    <div className="space-y-3">
      {decisions.map(({ project, note, decision }) => (
        <section key={note.id} className="space-y-3 rounded-lg border p-4">
          <header className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-tiny-headline">{note.name.slice(DECISIONS.length)}</h3>
            <Badge variant="outline">{project.name}</Badge>
            {decision.recommend ? (
              <span className="text-paragraph-sm text-muted-foreground">Recommends {decision.recommend}</span>
            ) : null}
            <span className="ml-auto text-paragraph-sm text-muted-foreground">{ago(note.updated_at, now)} ago</span>
          </header>
          {decision.body.trim() ? <Markdown text={decision.body} /> : null}
          <DecisionForm
            project={project.name}
            noteId={note.id}
            version={note.version}
            choices={choices(decision)}
            recommend={decision.recommend}
          />
        </section>
      ))}
    </div>
  );
}
