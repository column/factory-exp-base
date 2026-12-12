'use client';

import { useState, useTransition } from 'react';
import { ChevronRight } from 'lucide-react';

import { decide } from '@/app/actions';
import { Textarea } from '@/components/textarea';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

// DecisionForm is a lead's decision doc in a line: its name and project,
// and a button per choice, the recommended one primary. Its body (children)
// and a note the lead gets with the choice fold under the name.
export function DecisionForm({
  title,
  project,
  noteId,
  version,
  choices,
  recommend,
  children,
}: {
  title: string;
  project: string;
  noteId: number;
  version: number;
  choices: string[];
  recommend?: string;
  children?: React.ReactNode;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  const choose = (choice: string) =>
    start(async () => {
      setError('');
      const r = await decide({
        project,
        note_id: noteId,
        note_version: version,
        choice,
        note,
      });
      if ('error' in r) setError(r.error);
    });
  return (
    <Collapsible>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 basis-48 items-center gap-1.5 text-left">
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          <span className="truncate">{title}</span>
          <span className="shrink-0 text-muted-foreground">{project}</span>
        </CollapsibleTrigger>
        {error ? <span className="text-paragraph-sm text-destructive">{error}</span> : null}
        {choices.map((c) => (
          <Button key={c} size="xs" variant={c === recommend ? 'primary' : 'secondary'} disabled={pending} onClick={() => choose(c)}>
            {c}
          </Button>
        ))}
      </div>
      <CollapsibleContent className="space-y-2 py-2 pl-5">
        {children}
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note for the lead"
          maxLength={4000}
          rows={2}
          disabled={pending}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}
