'use client';

import { useState, useTransition } from 'react';

import { decide } from '@/app/actions';
import { Textarea } from '@/components/textarea';
import { Button } from '@/components/ui/button';

// DecisionForm decides a lead's decision doc: a button per choice, the
// recommended one primary, and a note the lead gets with the choice.
export function DecisionForm({
  project,
  noteId,
  version,
  choices,
  recommend,
}: {
  project: string;
  noteId: number;
  version: number;
  choices: string[];
  recommend?: string;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  const choose = (choice: string) =>
    start(async () => {
      setError('');
      const r = await decide({ project, note_id: noteId, note_version: version, choice, note });
      if ('error' in r) setError(r.error);
    });
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Note for the lead (optional)"
        maxLength={4000}
        rows={2}
        disabled={pending}
      />
      <div className="flex flex-wrap items-center gap-2">
        {choices.map((c) => (
          <Button key={c} size="sm" variant={c === recommend ? 'primary' : 'secondary'} disabled={pending} onClick={() => choose(c)}>
            {c}
          </Button>
        ))}
        {error ? <span className="text-paragraph-sm text-destructive">{error}</span> : null}
      </div>
    </div>
  );
}
