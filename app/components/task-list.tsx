import { TaskRow } from '@/components/tasks';
import type { Run } from '@/lib/api';

// TaskList is a project's tasks in its side panel: the active ones first,
// then the recent, each opening its details. Older ones are only counted:
// Command, which listed them, is gone.
export function TaskList({ runs, older, now }: { runs: Run[]; older: number; now: Date }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {runs.map((r) => (
        <TaskRow key={r.run_id} run={r} now={now} />
      ))}
      {older ? (
        <p className="px-2 py-1.5 text-paragraph-sm text-muted-foreground">
          {older} older {older === 1 ? 'task' : 'tasks'}
        </p>
      ) : null}
      {!runs.length && !older ? <p className="p-2 text-paragraph-sm text-muted-foreground">No tasks yet.</p> : null}
    </div>
  );
}
