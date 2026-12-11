import Link from 'next/link';

import { TaskRow } from '@/components/tasks';
import type { Run } from '@/lib/api';

// TaskList is a project's tasks in its side panel: the active ones first,
// then the recent, each opening its details. Older ones are on Command.
export function TaskList({ runs, older, more, now }: { runs: Run[]; older: number; more: string; now: Date }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {runs.map((r) => (
        <TaskRow key={r.run_id} run={r} now={now} />
      ))}
      {older ? (
        <Link href={more} className="block px-2 py-1.5 text-paragraph-sm text-primary hover:underline">
          {older} older {older === 1 ? 'task' : 'tasks'}
        </Link>
      ) : null}
      {!runs.length && !older ? <p className="p-2 text-paragraph-sm text-muted-foreground">No tasks yet.</p> : null}
    </div>
  );
}
