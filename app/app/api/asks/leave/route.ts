import { postLeave } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export async function POST(req: Request) {
  return serve(req, async (owner) => postLeave(dbRepo, owner, await jsonBody(req)));
}
