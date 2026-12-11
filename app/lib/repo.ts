import 'server-only';

import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';

import type { EventRow, Heartbeat, Project, RecipeInfo, Repo, RequestRow } from '@/lib/api';
import { events, heartbeats, projects, recipes, requests } from '@/lib/app-schema';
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
  async migrated() {
    const [rows] = (await getAppDb().execute(sql`select max(created_at) as latest from __drizzle_migrations`)) as unknown as [
      { latest: string | number | null }[],
    ];
    const latest = rows[0]?.latest;
    return latest == null ? null : Number(latest);
  },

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

  async recipes(owner) {
    const [row] = await getAppDb().select({ data: recipes.data }).from(recipes).where(eq(recipes.owner, owner));
    return (row?.data as RecipeInfo[] | undefined) ?? [];
  },

  async putRecipes(owner, list) {
    await getAppDb().insert(recipes).values({ owner, data: list }).onDuplicateKeyUpdate({ set: { data: list } });
  },

  heartbeats(owner): Promise<Heartbeat[]> {
    return getAppDb()
      .select({
        source: heartbeats.source,
        at: heartbeats.at,
        duration_ms: heartbeats.durationMs,
        interval_s: heartbeats.intervalS,
        error: heartbeats.error,
      })
      .from(heartbeats)
      .where(eq(heartbeats.owner, owner));
  },

  async beat(owner, hb) {
    const row = {
      at: hb.at,
      durationMs: hb.duration_ms,
      intervalS: hb.interval_s,
      error: hb.error,
    };
    await getAppDb()
      .insert(heartbeats)
      .values({ owner, source: hb.source, ...row })
      .onDuplicateKeyUpdate({ set: row });
  },

  projects(owner): Promise<Project[]> {
    return getAppDb()
      .select({
        id: projects.id,
        name: projects.name,
        brief: projects.brief,
        lead_session_id: projects.leadSessionId,
        created_at: projects.createdAt,
      })
      .from(projects)
      .where(and(eq(projects.owner, owner), isNull(projects.archivedAt)))
      .orderBy(asc(projects.id));
  },

  async addProject(owner, name, brief) {
    try {
      await getAppDb().insert(projects).values({ owner, name, brief });
      return true;
    } catch (err) {
      if (duplicateKey(err)) return false;
      throw err;
    }
  },

  async setLead(owner, id, session) {
    const [res] = await getAppDb()
      .update(projects)
      .set({ leadSessionId: session })
      .where(and(eq(projects.id, id), eq(projects.owner, owner)));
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
