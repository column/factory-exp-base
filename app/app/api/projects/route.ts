import { getProjects, postProject } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export function GET(req: Request) {
  return serve(req, (owner) => getProjects(dbRepo, owner));
}

export function POST(req: Request) {
  return serve(req, async (owner) => postProject(dbRepo, owner, await jsonBody(req)));
}
