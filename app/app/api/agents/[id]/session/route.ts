import { postAgentSession } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serve(req, async (owner) => postAgentSession(dbRepo, owner, id, await jsonBody(req)));
}
