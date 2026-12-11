import { Badge } from '@/components/ui/badge';

// RunStatus shows a run's status, with color only where it needs the
// person: waiting on them, or failed.
export function RunStatus({ status }: { status: string }) {
  const variant =
    status === 'waiting'
      ? 'default'
      : status === 'failed'
        ? 'destructive'
        : status === 'running'
          ? 'secondary'
          : 'outline';
  return <Badge variant={variant}>{status}</Badge>;
}
