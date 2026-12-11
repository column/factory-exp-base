import { getRequests, postRequest } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getRequests(dbRepo, owner, new URL(req.url)));
}

export async function POST(req: Request) {
  return serve(req, async (owner) => postRequest(dbRepo, owner, await jsonBody(req)));
}
