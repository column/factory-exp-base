import 'server-only';

import { and, asc, desc, eq, isNull } from 'drizzle-orm';

import type { EventRow, Repo, RequestRow } from '@/lib/api';
import { events, requests } from '@/lib/app-schema';
import { getAppDb } from '@/lib/db';

const requestColumns = {
  id: requests.id,
  run_id: requests.runId,
  kind: requests.kind,
  data: requests.data,
  created_at: requests.createdAt,
  applied_at: requests.appliedAt,
  error: requests.error,
};

const eventColumns = { run_id: events.runId, seq: events.seq, type: events.type, data: events.data };

// dbRepo is the Repo over internal_apps_db.
export const dbRepo: Repo = {
  events(owner, runId): Promise<EventRow[]> {
    const q = getAppDb().select(eventColumns).from(events);
    return runId
      ? q.where(and(eq(events.owner, owner), eq(events.runId, runId))).orderBy(asc(events.seq))
      : q.where(eq(events.owner, owner)).orderBy(asc(events.id));
  },

  async addEvent(owner, ev) {
    try {
      await getAppDb()
        .insert(events)
        .values({ owner, runId: ev.run_id, seq: ev.seq, type: ev.type, data: ev.data });
      return true;
    } catch (err) {
      if (duplicateKey(err)) return false;
      throw err;
    }
  },

  pendingRequests(owner): Promise<RequestRow[]> {
    return getAppDb()
      .select(requestColumns)
      .from(requests)
      .where(and(eq(requests.owner, owner), isNull(requests.appliedAt)))
      .orderBy(asc(requests.id));
  },

  recentRequests(owner, limit): Promise<RequestRow[]> {
    return getAppDb()
      .select(requestColumns)
      .from(requests)
      .where(eq(requests.owner, owner))
      .orderBy(desc(requests.id))
      .limit(limit);
  },

  async addRequest(owner, kind, runId, data) {
    await getAppDb().insert(requests).values({ owner, runId, kind, data });
  },

  async markApplied(owner, id, error) {
    const [res] = await getAppDb()
      .update(requests)
      .set({ appliedAt: new Date(), error })
      .where(and(eq(requests.id, id), eq(requests.owner, owner)));
    return res.affectedRows > 0;
  },
};

// duplicateKey reports a MySQL unique-key violation, which drizzle may wrap.
function duplicateKey(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e.code === 'ER_DUP_ENTRY') return true;
  }
  return false;
}
