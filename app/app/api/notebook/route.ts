import { getNotes, putNote } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getNotes(dbRepo, owner, new URL(req.url)));
}

export function PUT(req: Request) {
  return serve(req, async (owner) => putNote(dbRepo, owner, await jsonBody(req)));
}
