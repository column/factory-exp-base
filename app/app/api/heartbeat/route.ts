import { putHeartbeat } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export function PUT(req: Request) {
  return serve(req, async (owner) => putHeartbeat(dbRepo, owner, await jsonBody(req)));
}
