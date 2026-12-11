import { getAgents } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getAgents(dbRepo, owner));
}
