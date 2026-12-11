import { dbRepo } from '@/lib/repo';
import { serve } from '@/lib/server';
import { getWorkflowStats } from '@/lib/workflows';

export function GET(req: Request) {
  return serve(req, (owner) => getWorkflowStats(dbRepo, owner, new URL(req.url)));
}
