import 'server-only';

import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';

import type { Agent, Ask, EventRow, Heartbeat, Project, RecipeInfo, Repo, RequestRow } from '@/lib/api';
import { agents, asks, events, heartbeats, projects, recipes, requests } from '@/lib/app-schema';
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

  async roles(owner) {
    const [row] = await getAppDb().select({ roles: recipes.roles }).from(recipes).where(eq(recipes.owner, owner));
    return (row?.roles as string[] | null | undefined) ?? [];
  },

  async putRecipes(owner, list, roles) {
    await getAppDb()
      .insert(recipes)
      .values({ owner, data: list, roles })
      .onDuplicateKeyUpdate({ set: { data: list, roles } });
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
        repo: projects.repo,
        created_at: projects.createdAt,
      })
      .from(projects)
      .where(and(eq(projects.owner, owner), isNull(projects.archivedAt)))
      .orderBy(asc(projects.id));
  },

  async addProject(owner, name, brief, repo, lead) {
    try {
      return await getAppDb().transaction(async (tx) => {
        const [res] = await tx.insert(projects).values({ owner, name, brief, repo });
        if (lead) {
          const [a] = await tx.insert(agents).values({ owner, role: lead.role, projectId: res.insertId });
          await tx
            .insert(requests)
            .values({ owner, runId: null, kind: 'create_agent', data: { agent_id: a.insertId, message: lead.message } });
        }
        return res.insertId;
      });
    } catch (err) {
      if (duplicateKey(err)) return false;
      throw err;
    }
  },

  agents(owner): Promise<Agent[]> {
    return getAppDb()
      .select({
        id: agents.id,
        role: agents.role,
        name: agents.name,
        project_id: agents.projectId,
        session_id: agents.sessionId,
        created_at: agents.createdAt,
      })
      .from(agents)
      .where(and(eq(agents.owner, owner), isNull(agents.archivedAt)))
      .orderBy(asc(agents.id));
  },

  addAgent(owner, role, projectId, message) {
    return getAppDb().transaction(async (tx) => {
      const [res] = await tx.insert(agents).values({ owner, role, projectId });
      await tx.insert(requests).values({ owner, runId: null, kind: 'create_agent', data: { agent_id: res.insertId, message } });
      return res.insertId;
    });
  },

  async setAgentSession(owner, id, session) {
    const [res] = await getAppDb()
      .update(agents)
      .set({ sessionId: session })
      .where(
        and(eq(agents.id, id), eq(agents.owner, owner), or(isNull(agents.sessionId), eq(agents.sessionId, session))),
      );
    return res.affectedRows > 0;
  },

  async renameAgent(owner, id, name) {
    // mysql2 connects with FOUND_ROWS, so an unchanged name still counts.
    const [res] = await getAppDb().update(agents).set({ name }).where(and(eq(agents.id, id), eq(agents.owner, owner)));
    return res.affectedRows > 0;
  },

  asks(owner): Promise<Ask[]> {
    return getAppDb()
      .select({
        run_id: asks.runId,
        wait_seq: asks.waitSeq,
        agent_id: asks.agentId,
        asked_at: asks.askedAt,
        left_at: asks.leftAt,
        why: asks.why,
      })
      .from(asks)
      .where(eq(asks.owner, owner))
      .orderBy(asc(asks.askedAt));
  },

  async addAsk(owner, runId, waitSeq, agentId) {
    await getAppDb().insert(asks).values({ owner, runId, waitSeq, agentId }).onDuplicateKeyUpdate({ set: { owner } });
  },

  async leaveAsk(owner, runId, waitSeq, why) {
    const [res] = await getAppDb()
      .update(asks)
      .set({ leftAt: new Date(), why })
      .where(and(eq(asks.owner, owner), eq(asks.runId, runId), eq(asks.waitSeq, waitSeq)));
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
