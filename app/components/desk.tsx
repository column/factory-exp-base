import Link from 'next/link';
import { ExternalLink, MessageSquareReply } from 'lucide-react';

import { Decisions } from '@/components/briefing';
import { DeskDone } from '@/components/desk-done';
import { DeskRule } from '@/components/desk-rule';
import { Markdown } from '@/components/markdown';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Desk as Data } from '@/lib/api';
import { parseDesk, type DeskItem } from '@/lib/desk';
import { ago } from '@/lib/time';

// Desk is what explicitly needs the person, each with its action: the desk
// doc the chief of staff keeps at factory/desk, its numbered items with a
// Done each and its rule folded, then tasks to answer, PRs to merge and
// decisions to make. With nothing on it, one quiet line.
export function Desk({ data, now }: { data: Data; now: Date }) {
  const { doc, items } = data;
  if (!items.length) return <p className="text-paragraph text-muted-foreground">Nothing needs you.</p>;
  const of = <K extends DeskItem['kind']>(k: K) => items.filter((x): x is Extract<DeskItem, { kind: K }> => x.kind === k);
  const [entries, tasks, prs, decisions] = [of('doc'), of('task'), of('pr'), of('decision')];
  return (
    <div className="space-y-6">
      {doc ? (
        <div className="space-y-3">
          <p className="text-paragraph-sm text-muted-foreground">Updated {ago(doc.updated_at, now)} ago</p>
          {parseDesk(doc.body).blocks.map((b, n) =>
            b.kind === 'markdown' ? (
              <Markdown key={n} text={b.text} />
            ) : b.kind === 'rule' ? (
              <DeskRule key={n}>
                <Markdown text={b.text} />
              </DeskRule>
            ) : entries.length ? (
              <ol key={n} className="space-y-2">
                {entries.map((e, i) => (
                  <li key={e.index} className="flex items-start gap-3 rounded-lg border px-4 py-3">
                    <span className="w-4 shrink-0 pt-0.5 text-right text-muted-foreground tabular-nums">{i + 1}.</span>
                    <div className="min-w-0 flex-1">
                      <Markdown text={e.text} />
                    </div>
                    <DeskDone target={{ item: e.index, base_version: doc.version }} />
                  </li>
                ))}
              </ol>
            ) : null,
          )}
        </div>
      ) : null}
      {tasks.length ? (
        <Section title="Tasks to answer">
          {tasks.map((t) => (
            <Row key={t.run_id} title={t.task || t.run_id} project={t.effort} detail={t.why ?? t.reason ?? `Waiting at ${t.state}`}>
              <Button asChild size="xs">
                <Link href={t.href}>
                  <MessageSquareReply />
                  Answer
                </Link>
              </Button>
            </Row>
          ))}
        </Section>
      ) : null}
      {prs.length ? (
        <Section title="Ready to merge">
          {prs.map((p) => (
            <Row key={p.url} title={p.task || p.run_id} project={p.effort} detail={p.url.replace('https://github.com/', '')}>
              <Button asChild size="xs" variant="secondary">
                <a href={p.url} target="_blank" rel="noreferrer">
                  <ExternalLink />
                  Open PR
                </a>
              </Button>
              <DeskDone target={{ pr: p.url }} />
            </Row>
          ))}
        </Section>
      ) : null}
      {decisions.length ? (
        <Section title="Decisions">
          <Decisions decisions={decisions} now={now} />
        </Section>
      ) : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-small-headline">{title}</h2>
      {children}
    </section>
  );
}

function Row({ title, project, detail, children }: { title: string; project: string; detail: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate text-paragraph font-medium">{title}</span>
          {project ? <Badge variant="outline">{project}</Badge> : null}
        </div>
        <p className="truncate text-paragraph-sm text-muted-foreground">{detail}</p>
      </div>
      {children}
    </div>
  );
}
