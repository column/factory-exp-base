'use client';

import { useOptimistic, useState, useTransition } from 'react';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';

// InlineEdit is a short text renamed in place: click it (or focus it and
// press Enter), type, and Enter or leaving the field saves; Escape keeps the
// old one. Where a click on it already opens something, as in the rail,
// onDouble makes it a double-click. save throws, or returns an error, to
// refuse; the text then goes back.
export function InlineEdit({
  value,
  save,
  label,
  maxLength,
  onDouble,
  className,
}: {
  value: string;
  save: (value: string) => Promise<void | { error: string }>;
  label: string;
  maxLength: number;
  onDouble?: boolean;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [shown, setShown] = useOptimistic(value);
  const [, start] = useTransition();

  const done = (next: string) => {
    setEditing(false);
    next = next.trim();
    if (next === value) return;
    start(async () => {
      if (next) setShown(next);
      try {
        const r = await save(next);
        if (r?.error) toast.error(r.error);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `Couldn’t change the ${label.toLowerCase()}`);
      }
    });
  };

  if (editing) {
    return (
      <input
        autoFocus
        defaultValue={shown}
        maxLength={maxLength}
        aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => done(e.currentTarget.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            e.preventDefault();
            e.currentTarget.value = value;
            e.currentTarget.blur();
          }
        }}
        onClick={(e) => e.stopPropagation()}
        className={cn('field-sizing-content -mx-1 max-w-full min-w-16 rounded-sm bg-background px-1 ring-1 ring-primary outline-none', className)}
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
      className={cn('-mx-1 min-w-0 truncate rounded-sm px-1 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-primary', className)}
    >
      {shown}
    </button>
  );
}
