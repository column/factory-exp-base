import { getAsks, putAsk } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getAsks(dbRepo, owner));
}

export async function PUT(req: Request) {
  return serve(req, async (owner) => putAsk(dbRepo, owner, await jsonBody(req)));
}
