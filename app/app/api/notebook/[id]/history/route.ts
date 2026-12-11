import { getNoteHistory } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { serve } from '@/lib/server';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serve(req, (owner) => getNoteHistory(dbRepo, owner, id));
}
