import { getInbox } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { recipes, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getInbox(dbRepo, recipes, owner));
}
