'use client';

import { useOptimistic, useState, useTransition } from 'react';
import { toast } from 'sonner';

import { renameAgent } from '@/app/actions';
import { cn } from '@/lib/utils';

// AgentName is an agent's name, renamed in place: click it (or focus it and
// press Enter), type, and Enter or leaving the field saves; Escape keeps the
// old one. Where a click on it already opens the agent, as in the rail,
// onDouble makes it a double-click. An empty name goes back to the one from
// its role and project. Agents rename themselves too, so the name can change
// under the person.
export function AgentName({
  id,
  name,
  onDouble,
  className,
}: {
  id: number;
  name: string;
  onDouble?: boolean;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [shown, setShown] = useOptimistic(name);
  const [, start] = useTransition();

  const save = (value: string) => {
    setEditing(false);
    value = value.trim();
    if (value === name) return;
    start(async () => {
      setShown(value || name);
      try {
        await renameAgent(id, value);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Couldn’t rename the agent');
      }
    });
  };

  if (editing) {
    return (
      <input
        autoFocus
        defaultValue={shown}
        maxLength={64}
        aria-label="Agent name"
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => save(e.currentTarget.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            e.preventDefault();
            e.currentTarget.value = name;
            e.currentTarget.blur();
          }
        }}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'field-sizing-content min-w-16 max-w-full rounded-sm bg-background px-1 -mx-1 outline-none ring-1 ring-primary',
          className,
        )}
      />
    );
  }
  if (onDouble) {
    return (
      <span title="Double-click to rename" onDoubleClick={() => setEditing(true)} className={cn('min-w-0 truncate', className)}>
        {shown}
      </span>
    );
  }
  return (
    <button
      type="button"
      title="Rename"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setEditing(true);
      }}
      className={cn(
        'min-w-0 truncate rounded-sm px-1 -mx-1 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-primary',
        className,
      )}
    >
      {shown}
    </button>
  );
}
