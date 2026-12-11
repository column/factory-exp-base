import { patchAgent } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serve(req, async (owner) => patchAgent(dbRepo, owner, id, await jsonBody(req)));
}
