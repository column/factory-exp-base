import { Badge } from '@/components/ui/badge';

// The words a person reads for a run's status.
const words: Record<string, string> = {
  running: 'working',
  waiting: 'needs you',
  succeeded: 'done',
  failed: 'failed',
  exhausted: 'out of turns',
  cancelled: 'cancelled',
};

export const statusWord = (status: string) => words[status] ?? status;

// RunStatus shows a task's status, with color only where it needs the
// person: waiting on them, or failed.
export function RunStatus({ status }: { status: string }) {
  const variant =
    status === 'waiting'
      ? 'default'
      : status === 'failed' || status === 'exhausted'
        ? 'destructive'
        : status === 'running'
          ? 'secondary'
          : 'outline';
  return <Badge variant={variant}>{statusWord(status)}</Badge>;
}
