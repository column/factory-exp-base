'use client';

import { renameAgent } from '@/app/actions';
import { InlineEdit } from '@/components/inline-edit';

// AgentName is an agent's name, renamed in place (see InlineEdit). An empty
// name goes back to the one from its role and project. Agents rename
// themselves too, so the name can change under the person.
export function AgentName({ id, name, onDouble, className }: { id: number; name: string; onDouble?: boolean; className?: string }) {
  return (
    <InlineEdit
      value={name}
      save={(v) => renameAgent(id, v)}
      label="Agent name"
      maxLength={64}
      onDouble={onDouble}
      className={className}
    />
  );
}
