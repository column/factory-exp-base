'use client';

import { useState } from 'react';
import { ArrowUpRight, Pencil } from 'lucide-react';

import { setLead } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

// Lead shows a project's lead agent, a long-lived session in Home, and lets
// the person paste in a session id or its Home link.
export function Lead({ project, session, url }: { project: number; session: string | null; url?: string }) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <form
        className="flex items-center gap-1.5"
        action={async (form) => {
          await setLead(form);
          setEditing(false);
        }}
      >
        <input type="hidden" name="project" value={project} />
        <Input
          name="lead"
          inputSize="sm"
          defaultValue={session ?? ''}
          placeholder="Session id or Home link"
          aria-label="Lead session"
          autoFocus
          className="w-64"
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
        />
        <Button type="submit" size="sm">
          Save
        </Button>
      </form>
    );
  }
  return (
    <div className="flex items-center gap-1">
      {url ? (
        <Button asChild variant="secondary" size="xs">
          <a href={url} target="_blank" rel="noreferrer" title={session ?? undefined}>
            Open lead
            <ArrowUpRight />
          </a>
        </Button>
      ) : null}
      <Button variant="muted" size="xs" onClick={() => setEditing(true)} aria-label={url ? 'Change lead' : 'Set lead'}>
        {url ? <Pencil /> : 'Set lead'}
      </Button>
    </div>
  );
}
