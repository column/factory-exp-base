import Link from 'next/link';

import { DecisionForm } from '@/components/decision-form';
import { DeskDone } from '@/components/desk-done';
import { InlineMarkdown, Markdown } from '@/components/markdown';
import { Button } from '@/components/ui/button';
import type { Desk } from '@/lib/api';
import { choices, DECISIONS } from '@/lib/briefing';
import { deskLine, type DeskItem } from '@/lib/desk';

// Inbox is one list of what needs the person, each with its action: the
// desk doc's items as written (Done), then tasks waiting on them (Open), PRs
// to sign off (Done) and open decisions (a button per choice).
export function Inbox({ data }: { data: Desk }) {
  if (!data.items.length) return <p className="text-paragraph-sm text-muted-foreground">Nothing needs you.</p>;
  return (
    <ul className="divide-y text-paragraph">
      {data.items.map((x) => (
        <li key={key(x)} className="px-2 py-1.5">
          <Line item={x} version={data.doc?.version ?? 0} />
        </li>
      ))}
    </ul>
  );
}

function Line({ item: x, version }: { item: DeskItem; version: number }) {
  if (x.kind === 'decision') {
    return (
      <DecisionForm
        title={x.note.name.slice(DECISIONS.length)}
        project={x.project.name}
        noteId={x.note.id}
        version={x.note.version}
        choices={choices(x.decision)}
        recommend={x.decision.recommend}
      >
        {x.decision.body.trim() ? <Markdown text={x.decision.body} /> : null}
      </DecisionForm>
    );
  }
  if (x.kind === 'doc') {
    return (
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1">
          <InlineMarkdown text={x.text.replace(/\n/g, ' ')} />
        </p>
        <DeskDone target={{ item: x.index, base_version: version }} />
      </div>
    );
  }
  const l = deskLine(x);
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {l.href ? (
            <a href={l.href} target="_blank" rel="noreferrer" className="hover:underline">
              {l.ask}
            </a>
          ) : (
            l.ask
          )}
        </p>
        {l.context ? <p className="truncate text-paragraph-sm text-muted-foreground">{l.context}</p> : null}
      </div>
      {x.kind === 'task' ? (
        <Button asChild size="xs" variant="secondary">
          <Link href={x.href}>Open</Link>
        </Button>
      ) : (
        <DeskDone target={{ pr: x.url }} />
      )}
    </div>
  );
}

const key = (x: DeskItem) =>
  x.kind === 'doc' ? `doc:${x.index}` : x.kind === 'task' ? `task:${x.run_id}` : x.kind === 'pr' ? `pr:${x.url}` : `decision:${x.note.id}`;

