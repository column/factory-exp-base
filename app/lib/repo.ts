import 'server-only';

import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { Agent, Ask, BriefNote, EventRow, NoteWrite_, Heartbeat, Note, NoteInfo, NoteVersion, Project, RecipeInfo, Repo, RequestRow } from '@/lib/api';
import { agents, asks, events, heartbeats, notes, noteVersions, projects, recipes, requests } from '@/lib/app-schema';
import { BRIEF } from '@/lib/brief';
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

const noteInfoColumns = {
  id: notes.id,
  scope: notes.scope,
  name: notes.name,
  format: notes.format,
  version: notes.version,
  updated_by: notes.updatedBy,
  updated_at: notes.updatedAt,
  size: sql<number>`char_length(${notes.body})`.mapWith(Number),
};

const versionColumns = {
  version: noteVersions.version,
  action: noteVersions.action,
  scope: noteVersions.scope,
  name: noteVersions.name,
  format: noteVersions.format,
  by: noteVersions.by,
  at: noteVersions.at,
  size: sql<number>`char_length(${noteVersions.body})`.mapWith(Number),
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

  projects(owner, retired): Promise<Project[]> {
    return getAppDb()
      .select({
        id: projects.id,
        name: projects.name,
        brief: projects.brief,
        repo: projects.repo,
        created_at: projects.createdAt,
        retired_at: projects.retiredAt,
      })
      .from(projects)
      .where(and(eq(projects.owner, owner), isNull(projects.archivedAt), retired ? undefined : isNull(projects.retiredAt)))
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

  agents(owner, retired): Promise<Agent[]> {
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
      .leftJoin(projects, eq(projects.id, agents.projectId))
      .where(and(eq(agents.owner, owner), isNull(agents.archivedAt), retired ? undefined : isNull(projects.retiredAt)))
      .orderBy(asc(agents.id));
  },

  async retireProject(owner, id, at) {
    const [res] = await getAppDb()
      .update(projects)
      .set({ retiredAt: at })
      .where(and(eq(projects.id, id), eq(projects.owner, owner), isNull(projects.retiredAt)));
    return res.affectedRows > 0;
  },

  addAgent(owner, role, projectId, message) {
    return getAppDb().transaction(async (tx) => {
      const [res] = await tx.insert(agents).values({ owner, role, projectId });
      await tx.insert(requests).values({ owner, runId: null, kind: 'create_agent', data: { agent_id: res.insertId, message } });
      return res.insertId;
    });
  },

  async ensureAgent(owner, role, message) {
    // Two first visits at once can deadlock on the lock below; the one
    // InnoDB rolls back finds the other's agent when it tries again.
    for (let attempt = 0; ; attempt++) {
      try {
        return await ensureAgentOnce(owner, role, message);
      } catch (err) {
        if (attempt > 2 || !hasCode(err, 'ER_LOCK_DEADLOCK')) throw err;
      }
    }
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

  async eventsOf(owner, runIds, types): Promise<EventRow[]> {
    if (!runIds.length || !types.length) return [];
    return getAppDb()
      .select(eventColumns)
      .from(events)
      .where(and(eq(events.owner, owner), inArray(events.runId, runIds), inArray(events.type, types)))
      .orderBy(asc(events.id));
  },

  leadStarts(owner, project): Promise<RequestRow[]> {
    return getAppDb()
      .select(requestColumns)
      .from(requests)
      .where(
        and(
          eq(requests.owner, owner),
          eq(requests.kind, 'start'),
          sql`json_unquote(json_extract(${requests.data}, '$.by')) = 'lead'`,
          sql`json_unquote(json_extract(${requests.data}, '$.effort')) = ${project}`,
        ),
      )
      .orderBy(asc(requests.id));
  },

  writesBy(owner, by, limit): Promise<NoteWrite_[]> {
    return getAppDb()
      .select({ ...versionColumns, note_id: noteVersions.noteId })
      .from(noteVersions)
      .where(and(eq(noteVersions.owner, owner), eq(noteVersions.by, by)))
      .orderBy(desc(noteVersions.id))
      .limit(limit);
  },

  briefs(owner): Promise<BriefNote[]> {
    return getAppDb()
      .select({ scope: notes.scope, body: notes.body, updated_by: notes.updatedBy, updated_at: notes.updatedAt })
      .from(notes)
      .where(and(eq(notes.owner, owner), eq(notes.name, BRIEF)));
  },

  notes(owner, scope): Promise<NoteInfo[]> {
    return getAppDb()
      .select(noteInfoColumns)
      .from(notes)
      .where(scope ? and(eq(notes.owner, owner), eq(notes.scope, scope)) : eq(notes.owner, owner))
      .orderBy(asc(notes.scope), asc(notes.name));
  },

  async note(owner, id): Promise<Note | undefined> {
    const [row] = await getAppDb()
      .select({ ...noteInfoColumns, body: notes.body, created_at: notes.createdAt })
      .from(notes)
      .where(and(eq(notes.owner, owner), eq(notes.id, id)));
    return row;
  },

  noteHistory(owner, id): Promise<NoteVersion[]> {
    return getAppDb()
      .select(versionColumns)
      .from(noteVersions)
      .where(and(eq(noteVersions.owner, owner), eq(noteVersions.noteId, id)))
      .orderBy(desc(noteVersions.version));
  },

  async noteVersion(owner, id, version) {
    const [row] = await getAppDb()
      .select({ ...versionColumns, body: noteVersions.body })
      .from(noteVersions)
      .where(and(eq(noteVersions.owner, owner), eq(noteVersions.noteId, id), eq(noteVersions.version, version)));
    return row;
  },

  async writeNote(owner, w, request) {
    try {
      return await getAppDb().transaction(async (tx) => {
        const where =
          'id' in w
            ? and(eq(notes.owner, owner), eq(notes.id, w.id))
            : and(eq(notes.owner, owner), eq(notes.scope, w.scope), eq(notes.name, w.name));
        const [cur] = await tx
          .select({ id: notes.id, scope: notes.scope, name: notes.name, version: notes.version })
          .from(notes)
          .where(where)
          .for('update');
        if (!cur && 'id' in w) return 'missing' as const;
        if (w.base !== undefined && w.base !== (cur?.version ?? 0)) return 'conflict' as const;
        const row = { format: w.format, body: w.body, updatedBy: w.by };
        let id: number, version: number, scope: string, name: string;
        if (cur) {
          ({ id, scope, name } = cur);
          version = cur.version + 1;
          await tx.update(notes).set({ ...row, version, updatedAt: new Date() }).where(eq(notes.id, id));
        } else {
          ({ scope, name } = w as { scope: string; name: string });
          version = 1;
          const [res] = await tx.insert(notes).values({ owner, scope, name, version, ...row });
          id = res.insertId;
        }
        await tx.insert(noteVersions).values({ owner, noteId: id, version, action: 'write', scope, name, format: w.format, body: w.body, by: w.by });
        if (request) await tx.insert(requests).values({ owner, runId: null, kind: request.kind, data: request.data });
        return { id, version };
      });
    } catch (err) {
      if (duplicateKey(err)) return 'taken';
      throw err;
    }
  },

  async renameNote(owner, id, name, by, base) {
    try {
      return await getAppDb().transaction(async (tx) => {
        const [cur] = await tx
          .select({ scope: notes.scope, format: notes.format, body: notes.body, version: notes.version })
          .from(notes)
          .where(and(eq(notes.owner, owner), eq(notes.id, id)))
          .for('update');
        if (!cur) return 'missing' as const;
        if (base !== undefined && base !== cur.version) return 'conflict' as const;
        const version = cur.version + 1;
        await tx.update(notes).set({ name, version, updatedBy: by, updatedAt: new Date() }).where(eq(notes.id, id));
        await tx.insert(noteVersions).values({ owner, noteId: id, version, action: 'rename', scope: cur.scope, name, format: cur.format, body: cur.body, by });
        return { version };
      });
    } catch (err) {
      if (duplicateKey(err)) return 'taken';
      throw err;
    }
  },

  deleteNote(owner, id, by, base) {
    return getAppDb().transaction(async (tx) => {
      const [cur] = await tx
        .select({ scope: notes.scope, name: notes.name, format: notes.format, body: notes.body, version: notes.version })
        .from(notes)
        .where(and(eq(notes.owner, owner), eq(notes.id, id)))
        .for('update');
      if (!cur) return 'missing' as const;
      if (base !== undefined && base !== cur.version) return 'conflict' as const;
      await tx.delete(notes).where(eq(notes.id, id));
      await tx.insert(noteVersions).values({ owner, noteId: id, version: cur.version + 1, action: 'delete', scope: cur.scope, name: cur.name, format: cur.format, body: cur.body, by });
      return 'ok' as const;
    });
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

// ensureAgentOnce is one try of dbRepo.ensureAgent. Locking the owner's
// agents (and the gap after them) makes a second caller wait, then find the
// first one's agent; under READ COMMITTED, with no gap locks, two first
// visits at the same instant could each make one, and the pages use the
// newest.
function ensureAgentOnce(owner: string, role: string, message: string): Promise<number> {
  return getAppDb().transaction(async (tx) => {
    const mine = await tx
      .select({ id: agents.id, role: agents.role, archivedAt: agents.archivedAt })
      .from(agents)
      .where(eq(agents.owner, owner))
      .orderBy(asc(agents.id))
      .for('update');
    const found = mine.filter((a) => a.role === role && !a.archivedAt).at(-1);
    if (found) return found.id;
    const [res] = await tx.insert(agents).values({ owner, role });
    await tx.insert(requests).values({ owner, runId: null, kind: 'create_agent', data: { agent_id: res.insertId, message } });
    return res.insertId;
  });
}

// duplicateKey reports a MySQL unique-key violation, which drizzle may wrap.
function duplicateKey(err: unknown): boolean {
  return hasCode(err, 'ER_DUP_ENTRY');
}

// hasCode reports a MySQL error with that code, which drizzle may wrap.
function hasCode(err: unknown, code: string): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e.code === code) return true;
  }
  return false;
}
