import Link from 'next/link';

import { DecisionForm } from '@/components/decision-form';
import { DeskDone } from '@/components/desk-done';
import { Markdown } from '@/components/markdown';
import { Button } from '@/components/ui/button';
import type { Desk } from '@/lib/api';
import { choices, DECISIONS } from '@/lib/briefing';
import type { DeskItem } from '@/lib/desk';

// Inbox is what needs the person, a line each with its action: the desk
// doc's items (Done), tasks waiting on them (Open), PRs (Done), ready or
// needing work and why, and open decisions (a button per choice).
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
      <Row name={plain(x.text.split('\n')[0])} title={x.text} href={x.pr}>
        <DeskDone target={{ item: x.index, base_version: version }} />
      </Row>
    );
  }
  if (x.kind === 'task') {
    return (
      <Row name={x.name || x.run_id} title={x.task} detail={[x.effort, x.why ?? x.reason ?? x.state].filter(Boolean).join(' · ')}>
        <Button asChild size="xs" variant="secondary">
          <Link href={x.href}>Open</Link>
        </Button>
      </Row>
    );
  }
  return (
    <Row
      name={x.name || x.run_id}
      detail={[x.url.replace('https://github.com/', ''), x.needs ? `PR needs work: ${x.needs}` : x.approved ? 'reviewbot-approved, ready to merge' : 'PR ready'].join(' · ')}
      href={x.url}
    >
      <DeskDone target={{ pr: x.url }} />
    </Row>
  );
}

type RowProps = { name: string; detail?: string; title?: string; href?: string; children: React.ReactNode };

function Row({ name, detail, title, href, children }: RowProps) {
  return (
    <div className="flex items-center gap-3">
      <p className="min-w-0 flex-1 truncate" title={title ?? name}>
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className="hover:underline">
            {name}
          </a>
        ) : (
          name
        )}
        {detail ? <span className="text-muted-foreground"> {detail}</span> : null}
      </p>
      {children}
    </div>
  );
}

const key = (x: DeskItem) =>
  x.kind === 'doc' ? `doc:${x.index}` : x.kind === 'task' ? `task:${x.run_id}` : x.kind === 'pr' ? `pr:${x.url}` : `decision:${x.note.id}`;

// plain is a markdown line as text: links by their words, without bold or code marks.
const plain = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '');
