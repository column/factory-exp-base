import { deleteNote, getNote, patchNote } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { jsonBody, serve } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  return serve(req, (owner) => getNote(dbRepo, owner, id, new URL(req.url)));
}

export async function PATCH(req: Request, { params }: Params) {
  const { id } = await params;
  return serve(req, async (owner) => patchNote(dbRepo, owner, id, await jsonBody(req)));
}

export async function DELETE(req: Request, { params }: Params) {
  const { id } = await params;
  return serve(req, (owner) => deleteNote(dbRepo, owner, id, new URL(req.url)));
}
