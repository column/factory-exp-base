import { getRecipes, putRecipes } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getRecipes(dbRepo, owner));
}

export function PUT(req: Request) {
  return serve(req, async (owner) => putRecipes(dbRepo, owner, await jsonBody(req)));
}
