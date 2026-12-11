'use client';

import { useState, useTransition } from 'react';
import { Check } from 'lucide-react';

import { deskDone } from '@/app/actions';
import { Button } from '@/components/ui/button';

// DeskDone takes an item off the desk: a numbered item in the desk doc, on
// top of the version the page read, or a live PR. When the doc changed
// since, it says so and the person reloads.
export function DeskDone({ target }: { target: { item: number; base_version: number } | { pr: string } }) {
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  const done = () =>
    start(async () => {
      setError('');
      const r = await deskDone(target);
      if ('error' in r) setError(/changed/.test(r.error) ? 'Changed, reload' : r.error);
    });
  return (
    <span className="flex shrink-0 items-center gap-2">
      {error ? <span className="text-paragraph-sm text-destructive">{error}</span> : null}
      <Button size="xs" variant="secondary" disabled={pending} onClick={done}>
        <Check />
        Done
      </Button>
    </span>
  );
}
