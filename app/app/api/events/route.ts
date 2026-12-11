import { getEvents, postEvent } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getEvents(dbRepo, owner, new URL(req.url)));
}

export function POST(req: Request) {
  return serve(req, async (owner) => postEvent(dbRepo, owner, await jsonBody(req)));
}
