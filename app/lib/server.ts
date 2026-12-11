import 'server-only';

import type { Result } from '@/lib/api';
import logger from '@/lib/logger';

// serve runs an API handler as the signed-in person: internalappsproxy sets
// X-Column-User on every request, and LOCAL_USER stands in for it in dev.
export async function serve(
  req: Request,
  handle: (owner: string) => Result | Promise<Result>,
): Promise<Response> {
  const owner = req.headers.get('x-column-user') ?? process.env.LOCAL_USER;
  if (!owner) return Response.json({ error: 'no signed-in user' }, { status: 401 });
  try {
    const r = await handle(owner);
    return Response.json(r.body, { status: r.status });
  } catch (err) {
    logger.error({ err, method: req.method, path: new URL(req.url).pathname }, 'api call failed');
    return Response.json({ error: 'internal error' }, { status: 500 });
  }
}

// jsonBody returns the request's JSON body, or undefined when it has none.
export async function jsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}
