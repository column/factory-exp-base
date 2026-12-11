import { getRecipes, putRecipes } from '@/lib/api';
import { jsonBody, recipes, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getRecipes(recipes, owner));
}

export function PUT(req: Request) {
  return serve(req, async (owner) => putRecipes(recipes, owner, await jsonBody(req)));
}
