// The factory app's API as plain handlers over a Repo, so tests run them
// without a database. app/api/**/route.ts wraps each one. conductor/dev.go
// mirrors the routes the conductor calls for its dev mode: keep them in step.
//
// Imports stay relative and free of server-only so `npm test` can compile
// this file on its own.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

import { agentLink, nameFromTask, nameRuns, projectLink, takenNames, taskLink, taskNamePattern, uniqueName } from './names';
import { BRIEFING, choices, DECISIONS, markDecided, parseDecision, type Decision } from './briefing';
import { DESK, DESK_DONE, FACTORY_REPOS, deskCount, deskItems, donePrs, newDeskItems, parseDesk, removeDeskItem, type DeskItem } from './desk';
import { active, needsYou, tree } from './view';

export type Kind = 'start' | 'answer' | 'stop' | 'create_agent' | 'decide';

// EventRow is one runner event as the conductor posts it: data is the whole
// event, seq, type and time included.
export type EventRow = { run_id: string; seq: number; type: string; data: unknown };

export type RequestRow = {
  id: number;
  run_id: string | null;
  kind: Kind;
  data: unknown;
  created_at: Date;
  applied_at: Date | null;
  error: string | null;
};

export type StateKind = 'agent' | 'script' | 'human' | 'final';

// StateInfo is one state of a recipe's graph, as the conductor posts it.
// Every agent and script state may also escalate (stuck, error or a spent
// max) to the recipe's escalate state.
export type StateInfo = {
  name: string;
  kind: StateKind;
  max?: number;
  final?: string; // how a final state ends the run
  on?: Record<string, string>; // outcome to the next state
  actor?: string; // the role that takes an agent state's turns
};

// RoleInfo is one of a recipe's roles: who takes its agent turns, through
// which provider and with what access, and the agent, model and effort its
// sessions run when the recipe sets them. Every field but the name is
// optional, since conductors post what they know.
export type RoleInfo = {
  name: string;
  provider?: string; // the turn's provider, such as jpow or shell
  access?: string; // read or write
  agent?: string; // such as claude-code or codex
  model?: string;
  effort?: string;
  model_provider?: string; // where the model runs, when not its maker
  fast?: boolean;
};

// RecipeInfo is a recipe in the person's repo. start is empty for a recipe
// posted by a conductor older than graphs, which the app can offer and
// answer but not draw. roles is empty from a conductor older than roles.
export type RecipeInfo = {
  name: string;
  description?: string;
  start: string;
  escalate?: string;
  states: StateInfo[];
  roles?: RoleInfo[];
};

export type Source = 'tick' | 'watch';

// Heartbeat is the conductor's last report from a tick or from its watcher.
export type Heartbeat = {
  source: Source;
  at: Date; // when the app got it
  duration_ms: number;
  interval_s: number; // the next one is due within this
  error: string | null;
};

// Project is what a person's tasks belong to: a run's effort is its
// project's name, and its tasks work in its repo (owner/name) unless they
// name another. Its lead is its newest agent with the lead role. A retired
// one (retired_at set) is gone from the pages and lists, it and its agents,
// but its runs and notebooks stay readable.
export type Project = { id: number; name: string; brief: string; repo: string | null; created_at: Date; retired_at: Date | null };

// Agent is a long-lived JPow session the person started from the app, with
// a role from their repo's agents/ and maybe a project. session_id is null
// until the conductor has created the session. name is null until the agent
// or the person names it; agentName says what to call it meanwhile.
export type Agent = {
  id: number;
  role: string;
  name: string | null;
  project_id: number | null;
  session_id: string | null;
  created_at: Date;
};

// LEAD is the role that makes an agent its project's lead.
export const LEAD = 'lead';

// CHIEF is the chief of staff's role: one per person, over every project.
export const CHIEF = 'chief_of_staff';

// Ask is a question the conductor put to a project's lead: a run's wait.
// left_at and why are set when the lead left it for the person.
export type Ask = { run_id: string; wait_seq: number; agent_id: number; asked_at: Date; left_at: Date | null; why: string | null };

export type NoteFormat = 'markdown' | 'json';

// NoteInfo is a document in a notebook, without its body. scope is
// 'factory', 'project:<id>' or 'agent:<id>'; updated_by is 'person' or
// 'agent:<id>'.
export type NoteInfo = {
  id: number;
  scope: string;
  name: string;
  format: NoteFormat;
  version: number;
  updated_by: string;
  updated_at: Date;
  size: number; // the body's length
};

export type Note = NoteInfo & { body: string; created_at: Date };

// NoteWrite_ is one entry of a note's history, as an agent's activity
// lists it.
export type NoteWrite_ = NoteVersion & { note_id: number };

// BriefNote is a scope's brief: the note named "brief" in it.
export type BriefNote = { scope: string; body: string; updated_by: string; updated_at: Date };

// NoteVersion is one entry in a document's history: the document as it was
// after a write, a rename or its delete.
export type NoteVersion = {
  version: number;
  action: 'write' | 'rename' | 'delete';
  scope: string;
  name: string;
  format: NoteFormat;
  by: string;
  at: Date;
  size: number;
};

// NoteWrite is one write to a notebook: to the document with id, or to the
// one named name in scope, made if there is none. base is the version the
// writer last read, 0 for one that must not exist yet; a write on top of
// another one is refused.
export type NoteWrite = ({ id: number } | { scope: string; name: string }) & {
  format: NoteFormat;
  body: string;
  by: string;
  base?: number;
};

// Repo is the app's tables. Every method reads or writes only the given
// owner's rows.
export interface Repo {
  // migrated is the journal time of the newest migration the database has.
  migrated(): Promise<number | null>;
  // events returns the owner's events, or one run's, in the order written.
  events(owner: string, runId?: string): Promise<EventRow[]>;
  // addEvent returns false when the run already has an event with that seq.
  addEvent(owner: string, ev: EventRow): Promise<boolean>;
  // pendingRequests returns the requests not yet applied, oldest first.
  pendingRequests(owner: string): Promise<RequestRow[]>;
  // recentRequests returns the latest requests, newest first.
  recentRequests(owner: string, limit: number): Promise<RequestRow[]>;
  addRequest(owner: string, kind: Kind, runId: string | null, data: unknown): Promise<void>;
  // markApplied returns false when the owner has no such request.
  markApplied(owner: string, id: number, error: string | null): Promise<boolean>;
  // recipes returns the recipe list the conductor last posted.
  recipes(owner: string): Promise<RecipeInfo[]>;
  // roles returns the agent roles the conductor last posted with them.
  roles(owner: string): Promise<string[]>;
  putRecipes(owner: string, recipes: RecipeInfo[], roles: string[]): Promise<void>;
  // heartbeats returns the latest heartbeat from each source.
  heartbeats(owner: string): Promise<Heartbeat[]>;
  beat(owner: string, hb: Heartbeat): Promise<void>;
  // projects returns the owner's projects that are not archived, oldest
  // first: retired ones only when retired is set.
  projects(owner: string, retired?: boolean): Promise<Project[]>;
  // addProject returns the new project's id, or false when the owner
  // already has a project by that name. With a lead, it records the
  // project's lead agent and its create_agent request in the same
  // transaction.
  addProject(
    owner: string,
    name: string,
    brief: string,
    repo: string | null,
    lead?: { role: string; message: string },
  ): Promise<number | false>;
  // agents returns the owner's agents that are not archived, oldest first:
  // those of a retired project only when retired is set.
  agents(owner: string, retired?: boolean): Promise<Agent[]>;
  // retireProject sets a project's retired_at; false when the owner has no
  // such project or it is retired already.
  retireProject(owner: string, id: number, at: Date): Promise<boolean>;
  // addAgent records an agent and the create_agent request that starts its
  // session, together, and returns the agent's id.
  addAgent(owner: string, role: string, projectId: number | null, message: string): Promise<number>;
  // ensureAgent returns the id of the owner's newest agent with the role,
  // and records one with its create_agent request when they have none,
  // even when two callers ask at once.
  ensureAgent(owner: string, role: string, message: string): Promise<number>;
  // setAgentSession records an agent's session once: it returns false when
  // the owner has no such agent, or it already has another session.
  setAgentSession(owner: string, id: number, session: string): Promise<boolean>;
  // renameAgent sets an agent's name, or clears it with null; false when
  // the owner has no such agent.
  renameAgent(owner: string, id: number, name: string | null): Promise<boolean>;
  // eventsOf returns the given runs' events of the given types, in order.
  eventsOf(owner: string, runIds: string[], types: string[]): Promise<EventRow[]>;
  // leadStarts returns the start requests a lead made in a project (marked
  // by: lead, under the project's name), oldest first.
  leadStarts(owner: string, project: string): Promise<RequestRow[]>;
  // writesBy returns the latest writes, renames and deletes to notes by
  // one writer ('agent:<id>'), newest first.
  writesBy(owner: string, by: string, limit: number): Promise<NoteWrite_[]>;
  // briefs returns every scope's brief (its note named "brief"), with its
  // body.
  briefs(owner: string): Promise<BriefNote[]>;
  // notes lists the documents in one scope, or in every scope, by name.
  notes(owner: string, scope?: string): Promise<NoteInfo[]>;
  note(owner: string, id: number): Promise<Note | undefined>;
  // noteHistory lists a document's versions, newest first, even once it
  // was deleted.
  noteHistory(owner: string, id: number): Promise<NoteVersion[]>;
  noteVersion(owner: string, id: number, version: number): Promise<(NoteVersion & { body: string }) | undefined>;
  // writeNote returns the document's id and new version; 'missing' when
  // there is no document with that id, 'conflict' when base isn't its
  // version, and 'taken' when two writers made the same name at once.
  // With a request, it records that too, in the same transaction.
  writeNote(owner: string, w: NoteWrite, request?: { kind: Kind; data: unknown }): Promise<{ id: number; version: number } | 'missing' | 'conflict' | 'taken'>;
  // renameNote and deleteNote refuse with 'conflict' when base is given
  // and isn't the document's version.
  renameNote(owner: string, id: number, name: string, by: string, base?: number): Promise<{ version: number } | 'missing' | 'taken' | 'conflict'>;
  // deleteNote removes a document and keeps its history.
  deleteNote(owner: string, id: number, by: string, base?: number): Promise<'ok' | 'missing' | 'conflict'>;
  // asks returns the questions put to leads, oldest first.
  asks(owner: string): Promise<Ask[]>;
  // addAsk records a question put to a lead; asking again changes nothing.
  addAsk(owner: string, runId: string, waitSeq: number, agentId: number): Promise<void>;
  // leaveAsk marks a question left for the person; false when there is no
  // such question.
  leaveAsk(owner: string, runId: string, waitSeq: number, why: string): Promise<boolean>;
}

// Turn is one turn of a run as its events tell it so far.
export type Turn = {
  turn: number;
  state: string;
  role?: string; // the agent's role; none for a script
  provider: string;
  command?: string; // a script's command
  session?: string;
  url?: string; // where a person opens the session
  started_at: string;
  finished_at?: string;
  status: string; // starting, running, or how it ended
  outcome?: string;
  note?: string;
  detail?: string;
  tail?: string; // a script's last lines of output
  interventions?: string[]; // what the person did in the agent's session besides the hand-off
};

// Run is one run, folded from its events. name is the task's short name,
// unique in its project, and description its whole text (task, as before
// names); link opens it in the app.
export type Run = {
  run_id: string;
  name: string;
  description: string;
  link: string;
  recipe: string;
  task: string;
  effort: string;
  status: string; // running, waiting, or how it ended
  state: string;
  reason?: string;
  pr?: string;
  pr_state?: 'merged' | 'closed'; // once the conductor saw its PR merge or close
  pr_check?: PrCheck; // its open PR's readiness, as the conductor last saw it change
  pr_title?: string; // its open PR's title, when a pr_state carries one
  repo?: string; // the repo and branch it works on
  branch?: string;
  compare?: string; // the branch compared with main on GitHub, or its merge commit once merged
  merge_sha?: string; // the merge commit, when the conductor merged the branch with no PR (vibe_merge: branch)
  wait_seq?: number; // the waiting event's seq, when waiting
  started_at: string;
  updated_at: string;
  turns: number;
  trail: string[]; // every state entered, in order
  turn?: Turn; // the turn running now
  point?: Turn; // the last agent turn: who is on the run
};

// PrCheck is a pr_state event: whether the PR merges (MERGEABLE,
// CONFLICTING or UNKNOWN), its checks (green, pending or failing), its
// unresolved review threads, and when the conductor read them.
export type PrCheck = { mergeable: string; checks: string; unresolved: number; at: string };

export type Result = { status: number; body: unknown };

export const runIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

const eventBody = z.object({
  run_id: z.string().regex(runIdPattern),
  seq: z.number().int().min(1),
  type: z.string().min(1).max(32),
  data: z.record(z.string(), z.unknown()),
});

const name = z.string().min(1).max(64);

const recipeBody = z.object({
  name,
  description: z.string().max(2000).optional(),
  start: z.string().max(64),
  escalate: z.string().max(64).optional(),
  states: z.array(
    z.object({
      name,
      kind: z.enum(['agent', 'script', 'human', 'final']),
      max: z.number().int().min(0).optional(),
      final: z.string().max(32).optional(),
      on: z.record(z.string().max(64), z.string().max(64)).optional(),
      actor: z.string().max(64).optional(),
    }),
  ),
  roles: z
    .array(
      z.object({
        name,
        provider: z.string().max(64).optional(),
        access: z.string().max(32).optional(),
        agent: z.string().max(64).optional(),
        model: z.string().max(128).optional(),
        effort: z.string().max(32).optional(),
        model_provider: z.string().max(64).optional(),
        fast: z.boolean().optional(),
      }),
    )
    .max(50)
    .optional(),
});

// legacyRecipe is what conductors posted before graphs: state names and
// each human state's outcomes.
//
// ponytail: drop once every conductor builds an engine that posts graphs.
const legacyRecipe = z.object({
  name,
  states: z.array(z.string()),
  outcomes: z.record(z.string(), z.array(z.string())),
});

export const rolePattern = /^[a-z][a-z0-9_-]{0,63}$/;

const recipesBody = z.object({
  recipes: z.array(z.union([recipeBody, legacyRecipe])),
  roles: z.array(z.string().regex(rolePattern)).optional(),
});

const heartbeatBody = z.object({
  source: z.enum(['tick', 'watch']),
  duration_ms: z.number().int().min(0),
  interval_s: z.number().int().min(0),
  error: z.string().optional(),
});

const appliedBody = z.object({ error: z.string().optional() });

const ok = (body: unknown): Result => ({ status: 200, body });

function bad(err: z.ZodError | string): Result {
  return { status: 400, body: { error: typeof err === 'string' ? err : z.prettifyError(err) } };
}

// GET /api/requests?pending=1: the requests the conductor has yet to apply.
// Without pending=1, the latest hundred.
export async function getRequests(repo: Repo, owner: string, url: URL): Promise<Result> {
  const rows =
    url.searchParams.get('pending') === '1'
      ? await repo.pendingRequests(owner)
      : await repo.recentRequests(owner, 100);
  return ok({ requests: rows });
}

// POST /api/requests/:id/applied, with {"error": "..."} when the request can
// never apply.
export async function postApplied(repo: Repo, owner: string, id: string, body: unknown): Promise<Result> {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) return bad('bad request id');
  const p = appliedBody.safeParse(body ?? {});
  if (!p.success) return bad(p.error);
  const found = await repo.markApplied(owner, n, p.data.error ? p.data.error.slice(0, 1024) : null);
  return found ? ok({ ok: true }) : { status: 404, body: { error: 'no such request' } };
}

// PUT /api/recipes: the conductor posts the person's recipes. The app keeps
// the last list; the recipes themselves live in the person's repo.
export async function putRecipes(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const p = recipesBody.safeParse(body);
  if (!p.success) return bad(p.error);
  await repo.putRecipes(
    owner,
    p.data.recipes.map((r): RecipeInfo => {
      if ('start' in r) return r;
      const states = r.states
        .filter((s) => r.outcomes[s])
        .map((s): StateInfo => ({ name: s, kind: 'human', on: Object.fromEntries(r.outcomes[s].map((o) => [o, ''])) }));
      return { name: r.name, start: '', states };
    }),
    p.data.roles ?? [],
  );
  return ok({ ok: true });
}

// GET /api/schema: the newest migration the database has, so the tick
// holds back an app that needs one the person hasn't run yet. Apps can't
// change their own schema.
export async function getSchema(repo: Repo): Promise<Result> {
  return ok({ latest: await repo.migrated() });
}

// GET /api/recipes
export async function getRecipes(repo: Repo, owner: string): Promise<Result> {
  return ok({ recipes: await repo.recipes(owner) });
}

// PUT /api/heartbeat: a tick, or the watcher, says the conductor is alive.
export async function putHeartbeat(repo: Repo, owner: string, body: unknown, now = new Date()): Promise<Result> {
  const p = heartbeatBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const { source, duration_ms, interval_s, error } = p.data;
  await repo.beat(owner, {
    source,
    at: now,
    duration_ms,
    interval_s,
    error: error ? error.slice(0, 1024) : null,
  });
  return ok({ ok: true });
}

const projectName = /^[\w][\w .&+-]{0,63}$/;

export const repoPattern = /^[\w.-]+\/[\w.-]+$/;

// branchPattern is a base branch a start may name: no leading '-', no '..'
// or '//', no part that starts with '.' or ends with '.lock', and no '/' or
// '.' at the end. conductor/tick.go checks the same.
export const branchPattern = /^(?!.*(\.\.|\/\/|\/\.|\.lock(\/|$)))\w[\w./-]{0,199}(?<![./])$/;

// A start may name its own repo, in the column org only.
export const repoOrg = 'column';

// projectInput checks a new project as the New project form sends it. The
// name becomes each task's effort label; the repo is optional.
export function projectInput(
  name: string,
  brief: string,
  repo = '',
): { name: string; brief: string; repo: string | null } | string {
  name = name.trim();
  brief = brief.trim();
  repo = repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');
  if (!projectName.test(name)) return 'a project name is 1 to 64 letters, digits, spaces or . & + - _';
  if (brief.length > 1000) return 'a brief is at most 1000 characters';
  if (repo && (!repoPattern.test(repo) || repo.length > 200)) return 'a repo is owner/name, such as column/factory-exp-cyu';
  return { name, brief, repo: repo || null };
}

// agentInput checks a new agent as the New agent form sends it: a role the
// conductor posted, an optional project, and a first message.
export function agentInput(
  role: string,
  roles: string[],
  project: string,
  projects: Project[],
  message: string,
): { role: string; projectId: number | null; message: string } | string {
  role = role.trim();
  message = message.trim();
  if (!roles.includes(role)) return `no role ${role} in your repo's agents/`;
  const p = project ? projects.find((p) => String(p.id) === project) : undefined;
  if (project && !p) return 'no such project';
  if (role === LEAD && !p) return 'a lead leads a project: pick one';
  if (message.length > 4000) return 'a first message is at most 4000 characters';
  return { role, projectId: p?.id ?? null, message };
}

// agentName is what to call an agent: the name it was given, or else one
// from its role and project, such as "Payments lead" or "Builder".
export function agentName(a: Pick<Agent, 'name' | 'role' | 'project_id'>, projects: Pick<Project, 'id' | 'name'>[]): string {
  if (a.name) return a.name;
  const role = a.role.replace(/[_-]+/g, ' ');
  const project = projects.find((p) => p.id === a.project_id)?.name;
  return project ? `${project} ${role}` : role.charAt(0).toUpperCase() + role.slice(1);
}

// nameInput checks an agent's new name: one line of at most 64 characters.
// An empty name goes back to the one from its role and project.
export function nameInput(name: string): string | null | { error: string } {
  name = name.trim().replace(/\s+/g, ' ');
  if (name.length > 64) return { error: 'a name is at most 64 characters' };
  if (/\p{Cc}/u.test(name)) return { error: 'a name is plain text' };
  return name || null;
}

// AgentInfo is an agent as the conductor and other agents read it, named,
// with its link and its project.
export type AgentInfo = Omit<Agent, 'name'> & { name: string; link: string; project?: { name: string; brief: string; repo: string | null } };

// GET /api/agents: the person's agents, each named and with its project.
export async function getAgents(repo: Repo, owner: string): Promise<Result> {
  const [agents, projects] = await Promise.all([repo.agents(owner), repo.projects(owner)]);
  const out: AgentInfo[] = agents.map((a) => {
    const named = { ...a, name: agentName(a, projects), link: agentLink(a.id) };
    const p = projects.find((p) => p.id === a.project_id);
    return p ? { ...named, project: { name: p.name, brief: p.brief, repo: p.repo } } : named;
  });
  return ok({ agents: out });
}

const renameBody = z.object({ name: z.string().max(200).nullable() });

// PATCH /api/agents/:id: an agent names itself, or the person renames it.
// {"name": null} or an empty name goes back to the one from its role and
// project. The reply has the name it goes by now.
export async function patchAgent(repo: Repo, owner: string, id: string, body: unknown): Promise<Result> {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) return bad('bad agent id');
  const p = renameBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const name = nameInput(p.data.name ?? '');
  if (name && typeof name === 'object') return bad(name.error);
  if (!(await repo.renameAgent(owner, n, name))) return { status: 404, body: { error: 'no such agent' } };
  const [agents, projects] = await Promise.all([repo.agents(owner), repo.projects(owner)]);
  const a = agents.find((a) => a.id === n);
  return ok({ ok: true, name: a ? agentName(a, projects) : name });
}

const agentSessionBody = z.object({ session_id: z.string().refine((s) => sessionIdPattern.test(s), 'not a session id') });

// POST /api/agents/:id/session: the conductor records the session it
// created for an agent. Recording the same one again is fine; another is a
// 409, so an agent never changes sessions under the person. So is one for
// an agent of a retired project, which gets none.
export async function postAgentSession(repo: Repo, owner: string, id: string, body: unknown): Promise<Result> {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) return bad('bad agent id');
  const p = agentSessionBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const live = (await repo.agents(owner)).some((a) => a.id === n);
  if (!live && (await repo.agents(owner, true)).some((a) => a.id === n)) {
    return { status: 409, body: { error: "the agent's project is retired" } };
  }
  if (await repo.setAgentSession(owner, n, p.data.session_id)) return ok({ ok: true });
  const exists = (await repo.agents(owner, true)).some((a) => a.id === n);
  return exists ? { status: 409, body: { error: 'the agent has another session' } } : { status: 404, body: { error: 'no such agent' } };
}

// leadOf is a project's lead: its newest agent with the lead role that has
// a session, or else the newest one still starting.
export function leadOf(agents: Agent[], project: number): Agent | undefined {
  const leads = agents.filter((a) => a.role === LEAD && a.project_id === project);
  return leads.filter((a) => a.session_id).at(-1) ?? leads.at(-1);
}

// GET /api/events?run=: one run's events, in seq order.
export async function getEvents(repo: Repo, owner: string, url: URL): Promise<Result> {
  const run = url.searchParams.get('run') ?? '';
  if (!runIdPattern.test(run)) return bad('run must be a run id');
  return ok({ events: await repo.events(owner, run) });
}

// POST /api/events: the conductor appends one event. A taken (run, seq) is a
// 409, which is how a second writer finds out it lost the run.
export async function postEvent(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const p = eventBody.safeParse(body);
  if (!p.success) return bad(p.error);
  if (!(await repo.addEvent(owner, p.data))) {
    return { status: 409, body: { error: 'seq_taken' } };
  }
  return ok({ ok: true });
}

// GET /api/runs
//
// ponytail: folds every event the person has on each call, and the watcher
// calls it every few seconds. Keep a runs table up to date on each append
// when this gets slow.
export async function getRuns(repo: Repo, owner: string): Promise<Result> {
  return ok({ runs: deriveRuns(await repo.events(owner)) });
}

// EventData is the part of a runner event the app reads.
type EventData = {
  time?: string;
  recipe?: string;
  task?: string;
  name?: string;
  effort?: string;
  state?: string;
  reason?: string;
  end?: string;
  turn?: number;
  role?: string;
  provider?: string;
  command?: string;
  session?: string;
  outcome?: string;
  note?: string;
  by?: string;
  kind?: string; // an intervention's
  mergeable?: string; // a pr_state's
  pr_title?: string;
  checks?: string;
  unresolved?: number;
  at?: string;
  sha?: string;
  pr?: string;
  branch?: string; // a branch_merged's
  workspace?: { repo?: string; branch?: string };
  detail?: string;
  handle?: { session?: string; url?: string };
  result?: {
    status?: string;
    outcome?: string;
    note?: string;
    detail?: string;
    tail?: string;
    session?: string;
    fields?: Record<string, string>;
    interventions?: string[];
  };
};

// Step is one line of a run's history.
export type Step =
  | { kind: 'start'; at: string; task: string; effort: string }
  | { kind: 'enter'; at: string; state: string; reason?: string }
  | { kind: 'turn'; at: string; turn: Turn }
  | { kind: 'limit'; at: string; state: string; reason: string }
  | { kind: 'wait'; at: string; state: string; reason?: string }
  | { kind: 'answer'; at: string; state: string; outcome: string; note?: string; by?: string }
  | { kind: 'end'; at: string; end: string; reason?: string };

type Folded = { run: Run; steps: Step[]; open: Map<number, Turn> };

// INTERVENTION and PR_MERGED are the events the conductor's PR check adds
// to a run, even after it ended: a hand fix or a closed PR, and a merge.
// They don't move the run.
export const INTERVENTION = 'intervention';
export const PR_MERGED = 'pr_merged';
// PR_STATE is its record of an open PR's readiness, when it changes.
export const PR_STATE = 'pr_state';
// BRANCH_MERGED is its merge of a task's branch into main, with no PR.
export const BRANCH_MERGED = 'branch_merged';
// MERGE_HANDOFF is its note that it couldn't push that merge and handed it
// to the project's lead. It doesn't move the run.
export const MERGE_HANDOFF = 'merge_handoff';

// LEAD_STALLED is the conductor's note that it told the project's lead a
// turn of the run is stalled: not a step of the run, and it must not move
// it. LEAD_STOP starts the reason of a stop the lead asked for, which isn't
// the person stepping in.
export const LEAD_STALLED = 'lead_stalled';
export const LEAD_STOP = "stopped by the project's lead";

// fold applies one event to a run and its history.
function fold(f: Folded, row: EventRow) {
  // The conductor's note that it told the run's end to the project's lead:
  // not a step of the run, and it must not reopen it.
  if (row.type === 'lead_told') return;
  const ev = (row.data ?? {}) as EventData;
  const at = ev.time ?? '';
  const r = f.run;
  if (row.type === PR_MERGED || row.type === INTERVENTION) {
    // A PR that merged or closed ends the check only while it is the run's.
    const mine = !ev.pr || ev.pr === r.pr;
    if (mine && row.type === PR_MERGED) r.pr_state = 'merged';
    if (mine && ev.kind === 'closed_pr') r.pr_state = 'closed';
    return;
  }
  if (row.type === BRANCH_MERGED) {
    r.pr_state = 'merged';
    r.merge_sha = ev.sha;
    if (r.repo && ev.sha) r.compare = `https://github.com/${r.repo}/commit/${ev.sha}`;
    return;
  }
  if (row.type === PR_STATE) {
    if (ev.pr === r.pr) r.pr_check = { mergeable: ev.mergeable ?? '', checks: ev.checks ?? '', unresolved: ev.unresolved ?? 0, at: ev.at ?? at };
    if (ev.pr === r.pr && ev.pr_title) r.pr_title = ev.pr_title;
    return;
  }
  if (row.type === LEAD_STALLED || row.type === MERGE_HANDOFF) return;
  if (at) r.updated_at = at;
  r.status = 'running';
  delete r.wait_seq;
  switch (row.type) {
    case 'run_started':
      r.recipe = ev.recipe ?? '';
      r.task = r.description = ev.task ?? '';
      r.name = ev.name && taskNamePattern.test(ev.name) ? ev.name : '';
      r.effort = ev.effort ?? '';
      r.started_at = at;
      if (ev.workspace?.repo && ev.workspace.branch) {
        r.repo = ev.workspace.repo;
        r.branch = ev.workspace.branch;
        r.compare = `https://github.com/${r.repo}/compare/main...${r.branch}`;
      }
      f.steps.push({ kind: 'start', at, task: r.task, effort: r.effort });
      break;
    case 'state_entered':
      r.state = ev.state ?? '';
      r.reason = ev.reason || undefined;
      r.trail.push(r.state);
      f.steps.push({ kind: 'enter', at, state: r.state, reason: r.reason });
      break;
    case 'turn_started': {
      const t: Turn = {
        turn: ev.turn ?? 0,
        state: ev.state ?? '',
        role: ev.role || undefined,
        provider: ev.provider ?? '',
        command: ev.command || undefined,
        started_at: at,
        status: 'starting',
      };
      f.open.set(t.turn, t);
      r.turns++;
      r.turn = t;
      if (t.role) r.point = t;
      f.steps.push({ kind: 'turn', at, turn: t });
      break;
    }
    case 'turn_handle': {
      const t = f.open.get(ev.turn ?? 0);
      if (t) {
        t.status = 'running';
        t.session = ev.session || ev.handle?.session || undefined;
        t.url = ev.handle?.url || undefined;
      }
      break;
    }
    case 'turn_finished': {
      const t = f.open.get(ev.turn ?? 0);
      const res = ev.result ?? {};
      if (t) {
        f.open.delete(t.turn);
        Object.assign(t, {
          finished_at: at,
          status: res.status ?? 'finished',
          outcome: res.outcome || undefined,
          note: res.note || undefined,
          detail: res.detail || undefined,
          tail: res.tail || undefined,
        });
        if (res.interventions?.length) t.interventions = res.interventions;
        t.session ??= res.session || undefined;
      }
      if (r.turn === t) delete r.turn;
      if (res.fields?.pr && res.fields.pr !== r.pr) {
        r.pr = res.fields.pr;
        delete r.pr_state; // a new PR, checked afresh
        delete r.pr_check;
        delete r.pr_title;
      }
      break;
    }
    case 'limit_spent':
      f.steps.push({ kind: 'limit', at, state: ev.state ?? '', reason: ev.reason ?? '' });
      break;
    case 'waiting':
      r.status = 'waiting';
      r.wait_seq = row.seq;
      r.reason = ev.reason || undefined;
      f.steps.push({ kind: 'wait', at, state: ev.state ?? r.state, reason: r.reason });
      break;
    case 'answer':
      f.steps.push({
        kind: 'answer',
        at,
        state: ev.state ?? r.state,
        outcome: ev.outcome ?? '',
        note: ev.note || undefined,
        ...(ev.by ? { by: ev.by } : {}),
      });
      break;
    case 'run_ended':
      r.status = ev.end ?? 'ended';
      r.reason = ev.reason || undefined;
      delete r.turn;
      f.steps.push({ kind: 'end', at, end: r.status, reason: r.reason });
      break;
  }
}

function newRun(id: string): Folded {
  const run: Run = {
    run_id: id,
    name: '',
    description: '',
    link: '',
    recipe: '',
    task: '',
    effort: '',
    status: '',
    state: '',
    started_at: '',
    updated_at: '',
    turns: 0,
    trail: [],
  };
  return { run, steps: [], open: new Map() };
}

// deriveRuns folds events, in the order they were written, into one line per
// run, each named (see nameRuns).
export function deriveRuns(events: EventRow[]): Run[] {
  const runs = new Map<string, Folded>();
  for (const row of events) {
    let f = runs.get(row.run_id);
    if (!f) runs.set(row.run_id, (f = newRun(row.run_id)));
    fold(f, row);
  }
  return nameRuns([...runs.values()].map((f) => f.run));
}

// history folds one run's events into the run and its steps. A run from
// before names gets one from its task alone: deriveRuns' is the one that
// counts the project's other tasks.
export function history(events: EventRow[]): { run: Run; steps: Step[] } | undefined {
  if (events.length === 0) return undefined;
  const f = newRun(events[0].run_id);
  for (const row of events) fold(f, row);
  f.run.name ||= nameFromTask(f.run.task);
  f.run.link = taskLink(f.run.name, f.run.effort);
  return { run: f.run, steps: f.steps };
}

// StepIn is a time the person stepped into a run: an answer, a stop, or
// something they did in an agent's session during its turn, such as
// sending it a message. It counts against the state the run was in.
export type StepIn = { run_id: string; recipe: string; state: string; kind: 'answer' | 'stop' | 'session' };

// stepIns finds every answer, stop and session intervention in the events.
// An answer a lead gave isn't the person's. A stop ends a run cancelled with
// a reason; a recipe's own final cancelled state ends it with none.
export function stepIns(events: EventRow[]): StepIn[] {
  const at = new Map<string, { recipe: string; state: string }>();
  const out: StepIn[] = [];
  for (const row of events) {
    const ev = (row.data ?? {}) as EventData;
    const r = at.get(row.run_id) ?? { recipe: '', state: '' };
    at.set(row.run_id, r);
    if (row.type === 'run_started') r.recipe = ev.recipe ?? '';
    if (row.type === 'state_entered') r.state = ev.state ?? '';
    if (row.type === 'answer' && !ev.by) out.push({ run_id: row.run_id, recipe: r.recipe, state: ev.state ?? r.state, kind: 'answer' });
    for (const _ of row.type === 'turn_finished' ? (ev.result?.interventions ?? []) : []) {
      out.push({ run_id: row.run_id, recipe: r.recipe, state: ev.state ?? r.state, kind: 'session' });
    }
    if (row.type === 'run_ended' && ev.end === 'cancelled' && ev.reason && !ev.reason.startsWith(LEAD_STOP)) {
      out.push({ run_id: row.run_id, recipe: r.recipe, state: r.state, kind: 'stop' });
    }
  }
  return out;
}

export type InterventionKind = 'answer' | 'interrupt' | 'hand_fix' | 'closed_pr' | 'failed' | 'stalled';

// Intervention is a time the person had to step in, or work that failed or
// stalled without them, as the mandate reads it.
export type Intervention = {
  kind: InterventionKind;
  run_id: string;
  project: string | null;
  at: string;
  pr: string | null;
  detail: string;
};

// STALLED_RUN is how long an open run goes without an event before it is
// stalled; STALLED_PR is how long a succeeded run's PR stays open after.
export const STALLED_RUN = 24 * 3600_000;
export const STALLED_PR = 3 * 24 * 3600_000;

const oneLine = (s: string, max = 200) => {
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
};

// interventions lists what the events say the person had to do since
// `since`: answers they gave (not a lead's), stops and what they did in an
// agent's session (interrupts), and the hand fixes and closed PRs the
// conductor recorded. It adds the runs that ended failed or out of turns
// since then, and every run stalled now: open with no event for
// STALLED_RUN, or succeeded with its PR unmerged STALLED_PR after. A stall
// is at the time it began, which may be before since. merged_prs counts the
// run PRs that merged since. A hand fix counts once per sha, however many
// tasks' branches carry it. merge_lag is how long a task's merge waited
// after it ended.
export function interventions(
  events: EventRow[],
  since: Date,
  now = new Date(),
): { interventions: Intervention[]; merged_prs: number; merge_lag: MergeLag } {
  const byRun = new Map<string, EventRow[]>();
  for (const row of events) {
    const list = byRun.get(row.run_id) ?? [];
    list.push(row);
    byRun.set(row.run_id, list);
  }
  const out: Intervention[] = [];
  let merged = 0;
  const branchShas = new Set<string>();
  const fixShas = new Set<string>();
  const lags: number[] = [];
  let unmerged = 0;
  const inWindow = (at: string) => {
    const t = Date.parse(at);
    return t >= since.getTime() && t <= now.getTime();
  };
  for (const rows of byRun.values()) {
    const { run } = history(rows)!;
    const base = { run_id: run.run_id, project: run.effort || null };
    const add = (kind: InterventionKind, at: string, detail: string, pr = run.pr) => {
      if (inWindow(at)) out.push({ kind, ...base, at, pr: pr || null, detail: oneLine(detail) });
    };
    let state = '';
    let ended: string | undefined;
    let mergedAt: string | undefined;
    for (const row of rows) {
      const ev = (row.data ?? {}) as EventData;
      const at = ev.time ?? '';
      if (row.type === 'state_entered') state = ev.state ?? '';
      if (row.type === 'run_ended') ended = ev.end === 'succeeded' ? at : undefined;
      if (row.type === 'answer' && ev.by !== LEAD) {
        add('answer', at, `answered ${ev.state ?? state} with ${ev.outcome ?? ''}${ev.note ? `: ${ev.note}` : ''}`);
      }
      const people = row.type === 'turn_finished' ? (ev.result?.interventions ?? []) : [];
      if (people.length) {
        const more = people.length > 1 ? ` (+${people.length - 1} more)` : '';
        add('interrupt', at, `in turn ${ev.turn ?? ''} (${ev.state ?? state}): ${people[0]}${more}`);
      }
      if (row.type === 'run_ended' && ev.end === 'cancelled' && ev.reason && !ev.reason.startsWith(LEAD_STOP)) add('interrupt', at, ev.reason);
      if (row.type === 'run_ended' && (ev.end === 'failed' || ev.end === 'exhausted')) {
        add('failed', at, `${ev.end}${ev.reason ? `: ${ev.reason}` : ''}`);
      }
      if (row.type === INTERVENTION && (ev.kind === 'closed_pr' || (ev.kind === 'hand_fix' && !(ev.sha && fixShas.has(ev.sha))))) {
        if (ev.sha && inWindow(at)) fixShas.add(ev.sha);
        add(ev.kind, at, ev.detail ?? ev.kind, ev.pr || run.pr);
      }
      if (row.type !== PR_MERGED && row.type !== BRANCH_MERGED) continue;
      mergedAt ??= at;
      // An integrate task's merge is on its task too: one merge.
      if (!inWindow(at) || (row.type === BRANCH_MERGED && branchShas.has(ev.sha ?? ''))) continue;
      if (row.type === BRANCH_MERGED) branchShas.add(ev.sha ?? '');
      merged++;
      if (ended) lags.push(Math.max(0, Date.parse(at) - Date.parse(ended)) / 1000);
    }
    // Ended in the window with a PR, or a branch in a factory repo, and not
    // merged by its end.
    const work = run.pr || (run.branch && FACTORY_REPOS.includes(`github.com/${run.repo}`));
    const open = !mergedAt || Date.parse(mergedAt) > now.getTime();
    if (ended && inWindow(ended) && work && run.pr_state !== 'closed' && open) unmerged++;
    const last = Date.parse(run.updated_at);
    if (Number.isNaN(last)) continue;
    let stalled: { at: number; detail: string } | undefined;
    if ((run.status === 'running' || run.status === 'waiting') && now.getTime() - last >= STALLED_RUN) {
      stalled = { at: last + STALLED_RUN, detail: `${run.status} in ${run.state} with no event since ${run.updated_at}` };
    } else if (run.status === 'succeeded' && run.pr && !run.pr_state && now.getTime() - last >= STALLED_PR) {
      stalled = { at: last + STALLED_PR, detail: `succeeded ${run.updated_at}; its PR is still open` };
    }
    if (stalled) {
      out.push({ kind: 'stalled', ...base, at: new Date(stalled.at).toISOString(), pr: run.pr || null, detail: oneLine(stalled.detail) });
    }
  }
  out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { interventions: out, merged_prs: merged, merge_lag: { ...percentiles(lags), merged: lags.length, unmerged } };
}

// MergeLag is how long merges in a window waited after their task ended,
// in seconds, and how many tasks that ended in it weren't merged by its end.
export type MergeLag = { p50_s: number | null; p90_s: number | null; merged: number; unmerged: number };

// percentiles is the nearest-rank p50 and p90 of some numbers.
export function percentiles(xs: number[]): { p50_s: number | null; p90_s: number | null } {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => (s.length ? s[Math.ceil(p * s.length) - 1] : null);
  return { p50_s: at(0.5), p90_s: at(0.9) };
}

const rfc3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

// GET /api/interventions?since=<RFC3339>&until=<RFC3339>: interventions
// from since, by default 24 hours before until, to until, by default now;
// how many run PRs merged; merge lag; and the attention the app can see:
// answers the person gave (not a lead's) and new items on the desk. The
// person's messages to agents are in sessions the app can't read: the
// mandate's brief counts those. The mandate weighs these; this doesn't.
export async function getInterventions(repo: Repo, owner: string, url: URL, now = new Date()): Promise<Result> {
  const time = (k: string) => {
    const raw = url.searchParams.get(k);
    if (!raw) return undefined;
    return rfc3339.test(raw) && !Number.isNaN(Date.parse(raw)) ? new Date(raw) : null;
  };
  const until = time('until');
  if (until === null) return bad('until must be an RFC3339 time');
  const end = until ?? now;
  const since = time('since');
  if (since === null) return bad('since must be an RFC3339 time');
  const start = since ?? new Date(end.getTime() - 24 * 3600_000);
  const got = interventions(await repo.events(owner), start, end);
  const desk = (await repo.notes(owner, DESK.scope)).find((n) => n.name === DESK.name);
  const versions = desk ? (await repo.noteHistory(owner, desk.id)).filter((v) => v.action !== 'delete' && v.at <= end).reverse() : [];
  const from = Math.max(0, versions.filter((v) => v.at < start).length - 1);
  const bodies = await Promise.all(versions.slice(from).map((v) => repo.noteVersion(owner, desk!.id, v.version)));
  return ok({
    since: start.toISOString(),
    until: end.toISOString(),
    ...got,
    person_answers: got.interventions.filter((i) => i.kind === 'answer').length,
    desk_items: newDeskItems(bodies.filter((b) => b !== undefined), start, end),
  });
}

// outcomes lists the outcomes a person can answer a state with.
export function outcomes(recipes: RecipeInfo[], recipe: string, state: string): string[] {
  const on = recipes.find((r) => r.name === recipe)?.states.find((s) => s.name === state)?.on;
  return on ? Object.keys(on).sort() : [];
}

const answerBody = z.object({
  kind: z.literal('answer'),
  run_id: z.string().regex(runIdPattern),
  wait_seq: z.number().int().min(1),
  outcome: z.string().min(1).max(64),
  note: z.string().max(4000).optional(),
  by: z.literal(LEAD).optional(),
});

const startBody = z.object({
  kind: z.literal('start'),
  recipe: z.string().min(1).max(64),
  task: z.string().trim().min(1).max(4000),
  name: z.string().trim().max(64).optional(),
  project: z.string().max(64).optional(),
  repo: z.string().trim().max(200).optional(),
  base: z.string().trim().max(200).optional(),
  by: z.literal(LEAD).optional(),
});

const decideBody = z.object({
  kind: z.literal('decide'),
  project: z.string().min(1).max(64),
  note_id: z.number().int().min(1),
  note_version: z.number().int().min(1),
  choice: z.string().trim().min(1).max(64),
  note: z.string().max(4000).optional(),
});

const stopBody = z.object({
  kind: z.literal('stop'),
  run_id: z.string().regex(runIdPattern),
  note: z.string().max(4000).optional(),
  by: z.literal(LEAD).optional(),
});

// startRepo checks a start's repo, its own or else its project's, and its
// base branch. An empty base means the repo's default branch.
export function startRepo(repo = '', base = ''): { repo: string; base: string } | string {
  const named = repo;
  repo = repo.replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');
  if ((named && !repo) || (repo && !repoPattern.test(repo))) return 'a repo is owner/name, such as column/column';
  if (repo && repo.split('/')[0].toLowerCase() !== repoOrg) return `a task can only work in a repo in the ${repoOrg} org, not ${repo}`;
  if (base && !branchPattern.test(base)) return 'a base is a branch name, without .. or a leading -';
  if (base && !repo) return 'a base needs a repo: name one, or start in a project with one';
  return { repo, base };
}

// POST /api/requests: a request from outside the pages, such as a project's
// lead's. A decide settles a decision doc (see postDecide). A stop ends a
// task that hasn't ended. A start runs a recipe on a task, filed under a
// project and in its repo, or in the repo and base it names, and returns the
// new task's id, name and link. Its name is the one given, which must be free
// in the project (409), or else one made from the task, with -2, -3 on until
// it is. An answer must answer the wait the run is in now, with an outcome
// the step takes; the first answer wins, so one is refused while another is
// pending or once the run moved on.
export async function postRequest(repo: Repo, owner: string, body: unknown, now = new Date()): Promise<Result> {
  if ((body as { kind?: unknown } | null)?.kind === 'decide') return postDecide(repo, owner, body);
  const stop = stopBody.safeParse(body);
  if (stop.success) {
    const { run_id, note, by } = stop.data;
    const [events, pending] = await Promise.all([repo.events(owner, run_id), repo.pendingRequests(owner)]);
    const run = history(events)?.run;
    if (!run) return { status: 404, body: { error: 'no such task' } };
    if (run.status !== 'running' && run.status !== 'waiting') return { status: 409, body: { error: `the task already ended: ${run.status}` } };
    if (pending.some((q) => q.run_id === run_id && q.kind === 'stop')) return { status: 409, body: { error: 'the task already has a stop on its way' } };
    await repo.addRequest(owner, 'stop', run_id, { note: note ?? '', ...(by ? { by } : {}) });
    return { status: 202, body: { ok: true } };
  }
  const s = startBody.safeParse(body);
  if (s.success) {
    const { recipe, task, name: given, project, by } = s.data;
    if (given && !taskNamePattern.test(given)) {
      return bad('a name is 2 to 40 lowercase letters, digits and dashes, such as screenshot-paste');
    }
    const [recipes, projects, events, pending] = await Promise.all([
      repo.recipes(owner),
      repo.projects(owner, true),
      repo.events(owner),
      repo.pendingRequests(owner),
    ]);
    if (!recipes.some((r) => r.name === recipe)) return bad(`no recipe ${recipe}: one of ${recipes.map((r) => r.name).join(', ')}`);
    const p = project ? projects.find((x) => x.name === project) : undefined;
    if (project && !p) return bad(`no project ${project}`);
    if (p?.retired_at) return { status: 409, body: { error: `project ${p.name} is retired: it takes no new tasks` } };
    const where = startRepo(s.data.repo || (p?.repo ?? ''), s.data.base);
    if (typeof where === 'string') return bad(where);
    const effort = p?.name ?? '';
    // ponytail: two starts at once can both take a free name. Add a unique
    // key if that happens.
    const taken = takenNames(deriveRuns(events), pending, effort);
    if (given && taken.has(given)) {
      return { status: 409, body: { error: `${effort || 'Unfiled'} already has a task named ${given}: pick another name` } };
    }
    const name = given || uniqueName(nameFromTask(task), taken);
    const run_id = newRunId(now);
    await repo.addRequest(owner, 'start', run_id, {
      recipe,
      task,
      name,
      effort,
      repo: where.repo,
      ...(where.base ? { base: where.base } : {}),
      ...(by ? { by } : {}),
    });
    return { status: 202, body: { ok: true, run_id, name, link: taskLink(name, effort) } };
  }
  const p = answerBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const { run_id, wait_seq, outcome, note, by } = p.data;
  const [events, recipes, pending] = await Promise.all([repo.events(owner, run_id), repo.recipes(owner), repo.pendingRequests(owner)]);
  const run = history(events)?.run;
  if (!run) return { status: 404, body: { error: 'no such task' } };
  if (run.status !== 'waiting' || run.wait_seq !== wait_seq) {
    return { status: 409, body: { error: 'the task is no longer waiting there: it was answered or moved on' } };
  }
  if (pending.some((q) => q.run_id === run_id && q.kind !== 'start')) {
    return { status: 409, body: { error: 'the task already has an answer or a stop on its way' } };
  }
  const allowed = outcomes(recipes, run.recipe, run.state);
  if (!allowed.includes(outcome)) return bad(`outcome must be one of: ${allowed.join(', ')}`);
  await repo.addRequest(owner, 'answer', run_id, { outcome, note: note ?? '', wait_seq, ...(by ? { by } : {}) });
  return { status: 202, body: { ok: true } };
}

// postDecide is the person's choice on a decision doc: {project, note_id,
// note_version, choice, note?}. It marks the doc decided with the choice,
// through the notebook so its history keeps it, and records a decide
// request, together, which the conductor applies by telling the project's
// lead. 409 when the
// doc is decided already or has moved past note_version.
async function postDecide(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const p = decideBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const { project, note_id, note_version, choice, note } = p.data;
  const proj = (await repo.projects(owner)).find((x) => x.name === project || String(x.id) === project);
  if (!proj) return bad(`no project ${project}`);
  const doc = await repo.note(owner, note_id);
  const d = doc && doc.scope === `project:${proj.id}` && doc.name.startsWith(DECISIONS) ? parseDecision(doc.body) : undefined;
  if (!doc || !d) return { status: 404, body: { error: `no decision ${note_id} in ${proj.name}` } };
  if (d.status !== 'open') return { status: 409, body: { error: `already ${d.status}${d.choice ? `: ${d.choice}` : ''}` } };
  if (doc.version !== note_version) return changed;
  const allowed = choices(d);
  if (!allowed.includes(choice)) return bad(`choice must be one of: ${allowed.join(', ')}`);
  const w = await repo.writeNote(
    owner,
    { id: doc.id, format: doc.format, body: markDecided(doc.body, choice), by: 'person', base: note_version },
    { kind: 'decide', data: { project: proj.name, note_id, note_version, choice, note: note?.trim() ?? '' } },
  );
  if (w === 'conflict' || w === 'taken') return changed;
  if (w === 'missing') return { status: 404, body: { error: `no decision ${note_id} in ${proj.name}` } };
  return { status: 202, body: { ok: true, version: w.version } };
}

// OpenDecision is a decision doc still waiting on the person.
export type OpenDecision = { project: Pick<Project, 'id' | 'name'>; note: Pick<Note, 'id' | 'name' | 'version' | 'updated_at'>; decision: Decision };

// Briefing is what the briefing draws: the chief of staff's doc, if they
// wrote one yet, and every open decision across projects.
export type Briefing = { doc?: Pick<Note, 'id' | 'body' | 'version' | 'updated_at' | 'updated_by'>; decisions: OpenDecision[] };

// briefing reads the briefing doc and the open decisions, oldest first.
//
// ponytail: reads every decision doc's body on each load. Keep the status
// in a column when projects pile up decided ones.
export async function briefing(repo: Repo, owner: string): Promise<Briefing> {
  const [notes, projects] = await Promise.all([repo.notes(owner), repo.projects(owner)]);
  const info = notes.find((n) => n.scope === BRIEFING.scope && n.name === BRIEFING.name);
  const [doc, decisions] = await Promise.all([info ? repo.note(owner, info.id) : undefined, openDecisions(repo, owner, notes, projects)]);
  return { doc: doc ? { id: doc.id, body: doc.body, version: doc.version, updated_at: doc.updated_at, updated_by: doc.updated_by } : undefined, decisions };
}

// openDecisions reads every project's decision docs and keeps the open
// ones, oldest first.
async function openDecisions(repo: Repo, owner: string, notes: NoteInfo[], projects: Project[]): Promise<OpenDecision[]> {
  const byScope = new Map(projects.map((p) => [`project:${p.id}`, p]));
  const docs = notes.filter((n) => byScope.has(n.scope) && n.name.startsWith(DECISIONS) && n.format === 'markdown');
  const bodies = await Promise.all(docs.map((n) => repo.note(owner, n.id)));
  const decisions: OpenDecision[] = [];
  for (const n of bodies) {
    const d = n && parseDecision(n.body);
    if (!n || !d || d.status !== 'open') continue;
    const p = byScope.get(n.scope)!;
    decisions.push({ project: { id: p.id, name: p.name }, note: { id: n.id, name: n.name, version: n.version, updated_at: n.updated_at }, decision: d });
  }
  return decisions.sort((a, b) => +new Date(a.note.updated_at) - +new Date(b.note.updated_at));
}

// Desk is what explicitly needs the person: the chief of staff's desk doc,
// if there is one, and every item on the desk, the doc's and live ones.
export type Desk = { doc?: Pick<Note, 'id' | 'body' | 'version' | 'updated_at'>; items: DeskItem[]; count: number };

// desk reads the desk doc, the PRs marked done, and what waits on the
// person: tasks, PRs ready to merge and open decisions.
//
// ponytail: folds every event and reads every decision doc on each page,
// for the nav's badge. Keep a count when that gets slow.
export async function desk(repo: Repo, owner: string, now = new Date()): Promise<Desk> {
  const [notes, projects, events, recipes, asks, pending] = await Promise.all([
    repo.notes(owner),
    repo.projects(owner),
    repo.events(owner),
    repo.recipes(owner),
    repo.asks(owner),
    repo.pendingRequests(owner),
  ]);
  const find = (d: { scope: string; name: string }) => notes.find((n) => n.scope === d.scope && n.name === d.name);
  const [deskInfo, doneInfo] = [find(DESK), find(DESK_DONE)];
  const [doc, done, decisions] = await Promise.all([
    deskInfo ? repo.note(owner, deskInfo.id) : undefined,
    doneInfo ? repo.note(owner, doneInfo.id) : undefined,
    openDecisions(repo, owner, notes, projects),
  ]);
  const runs = deriveRuns(events);
  const items = deskItems({
    doc: doc?.format === 'markdown' ? doc.body : undefined,
    done: donePrs(done?.body),
    waiting: needsYou(runs, recipes, pending, [], now, asks).waiting,
    runs,
    decisions,
  });
  return {
    doc: doc ? { id: doc.id, body: doc.body, version: doc.version, updated_at: doc.updated_at } : undefined,
    items,
    count: deskCount(items),
  };
}

// GET /api/desk: the desk as the page shows it, for agents to read.
export async function getDesk(repo: Repo, owner: string): Promise<Result> {
  return ok(await desk(repo, owner));
}

const deskDoneBody = z.union([
  z.object({ item: z.number().int().min(0), base_version: z.number().int().min(1) }),
  z.object({ pr: z.string().max(400) }),
]);

const deskChanged = { status: 409, body: { error: 'the desk changed: reload' } };

// postDeskDone takes something off the desk as the person. {item,
// base_version} removes the doc's nth numbered item, through the notebook
// on top of that version, so history keeps it; 409 when the doc moved on.
// When the item names a PR, or for {pr}, the PR is marked done first, so
// it doesn't come back as a live item.
export async function postDeskDone(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const p = deskDoneBody.safeParse(body);
  if (!p.success) return bad(p.error);
  if (!('item' in p.data)) {
    const pr = prUrl(p.data.pr);
    if (!pr) return bad('pr is a GitHub pull request link');
    return (await markPrDone(repo, owner, pr)) ? ok({ ok: true }) : deskChanged;
  }
  const info = (await repo.notes(owner, DESK.scope)).find((n) => n.name === DESK.name);
  const doc = info && (await repo.note(owner, info.id));
  if (!doc) return { status: 404, body: { error: 'no desk doc' } };
  if (doc.version !== p.data.base_version) return deskChanged;
  const entry = parseDesk(doc.body).items[p.data.item];
  const next = removeDeskItem(doc.body, p.data.item);
  if (!entry || next === undefined) return { status: 404, body: { error: 'no such item on the desk' } };
  if (entry.pr && !(await markPrDone(repo, owner, entry.pr))) return deskChanged;
  const w = await repo.writeNote(owner, { id: doc.id, format: doc.format, body: next, by: 'person', base: doc.version });
  if (typeof w !== 'object') return deskChanged;
  return ok({ ok: true, version: w.version });
}

// markPrDone adds a PR to DESK_DONE. The list is the app's, so a write
// that loses a race tries again; false when it keeps losing.
async function markPrDone(repo: Repo, owner: string, pr: string): Promise<boolean> {
  for (let tries = 0; tries < 3; tries++) {
    const info = (await repo.notes(owner, DESK_DONE.scope)).find((n) => n.name === DESK_DONE.name);
    const cur = info && (await repo.note(owner, info.id));
    const prs = donePrs(cur?.body);
    if (prs.includes(pr)) return true;
    const next = JSON.stringify({ prs: [...prs, pr] }, null, 2);
    const w = await repo.writeNote(
      owner,
      cur ? { id: cur.id, format: 'json', body: next, by: 'person', base: cur.version } : { ...DESK_DONE, format: 'json', body: next, by: 'person', base: 0 },
    );
    if (typeof w === 'object') return true;
  }
  return false;
}

const askBody = z.object({ run_id: z.string().regex(runIdPattern), wait_seq: z.number().int().min(1), agent_id: z.number().int().min(1) });

// GET /api/asks: the questions the conductor put to leads.
export async function getAsks(repo: Repo, owner: string): Promise<Result> {
  return ok({ asks: await repo.asks(owner) });
}

// PUT /api/asks: the conductor records that it asked a lead about a wait.
export async function putAsk(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const p = askBody.safeParse(body);
  if (!p.success) return bad(p.error);
  await repo.addAsk(owner, p.data.run_id, p.data.wait_seq, p.data.agent_id);
  return ok({ ok: true });
}

const leaveBody = z.object({ run_id: z.string().regex(runIdPattern), wait_seq: z.number().int().min(1), why: z.string().trim().min(1).max(500) });

// POST /api/asks/leave: a lead leaves a question for the person, with a
// one-line why that Needs you shows.
export async function postLeave(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const p = leaveBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const found = await repo.leaveAsk(owner, p.data.run_id, p.data.wait_seq, p.data.why);
  return found ? ok({ ok: true }) : { status: 404, body: { error: 'no such question' } };
}

// GET /api/tree: the person's factory as the Chief of staff page draws it:
// their chief of staff, each project with its lead, its tasks, and each
// task's agent and step, with a dot where something needs them and each
// brief's one-line status.
export async function getTree(repo: Repo, owner: string, now = new Date()): Promise<Result> {
  const [events, all, agents, recipes, pending, recent, asks, briefs] = await Promise.all([
    repo.events(owner),
    repo.projects(owner, true),
    repo.agents(owner),
    repo.recipes(owner),
    repo.pendingRequests(owner),
    repo.recentRequests(owner, 100),
    repo.asks(owner),
    repo.briefs(owner),
  ]);
  const { projects, runs } = unretired(all, deriveRuns(events));
  return ok(tree(runs, projects, agents, recipes, pending, recent, asks, now, briefs));
}

// unretired is what the pages and the tree show: the projects that aren't
// retired, and the runs not filed under one that is, so a retired project's
// runs don't come back as an effort of their own. GET /api/runs and
// /api/events still have them.
export function unretired(all: Project[], runs: Run[]): { projects: Project[]; runs: Run[] } {
  // By name, or by id unless a live project goes by it, so no retired
  // project's run lands in another lane.
  const live = new Set(all.filter((p) => !p.retired_at).map((p) => p.name));
  const retired = new Set(all.filter((p) => p.retired_at).flatMap((p) => [p.name, String(p.id)]).filter((e) => !live.has(e)));
  return { projects: all.filter((p) => !p.retired_at), runs: runs.filter((r) => !retired.has(r.effort)) };
}

// ProjectInfo is a project with its link and its lead, as agents read it.
export type ProjectInfo = Project & { link: string; lead?: { id: number; name: string; session_id: string | null; link: string } };

// GET /api/projects: the person's projects, each with its lead.
export async function getProjects(repo: Repo, owner: string): Promise<Result> {
  const [projects, agents] = await Promise.all([repo.projects(owner), repo.agents(owner)]);
  const out: ProjectInfo[] = projects.map((p) => {
    const lead = leadOf(agents, p.id);
    const linked = { ...p, link: projectLink(p.name) };
    return lead
      ? { ...linked, lead: { id: lead.id, name: agentName(lead, projects), session_id: lead.session_id, link: agentLink(lead.id) } }
      : linked;
  });
  return ok({ projects: out });
}

const projectBody = z.object({
  name: z.string().max(200),
  brief: z.string().max(4000),
  repo: z.string().max(400).optional(),
  message: z.string().max(4000).optional(),
});

// LEAD_HELLO is a new lead's first message when nobody gives one.
export const LEAD_HELLO = 'Read your brief, then say in two lines what you will decide on your own and what you will leave for me.';

// POST /api/projects: a project and its lead, made together, as the chief
// of staff makes them: {name, brief, repo?, message?}. message is the
// lead's first message, after its role and brief. The reply names the
// lead's agent id; its session_id shows in GET /api/agents once the
// factory has started it.
export async function postProject(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const b = projectBody.safeParse(body);
  if (!b.success) return bad(b.error);
  const p = projectInput(b.data.name, b.data.brief, b.data.repo);
  if (typeof p === 'string') return bad(p);
  if (!(await repo.roles(owner)).includes(LEAD)) return bad(`add a ${LEAD} role (agents/${LEAD}.md) to your repo first`);
  const id = await repo.addProject(owner, p.name, p.brief, p.repo, { role: LEAD, message: b.data.message?.trim() || LEAD_HELLO });
  if (id === false) return { status: 409, body: { error: await takenName(repo, owner, p.name) } };
  const lead = leadOf(await repo.agents(owner), id);
  return { status: 201, body: { ok: true, id, lead_agent_id: lead?.id } };
}

// takenName says why a new project can't have a name: another project has
// it, or a retired one, which keeps its name so its runs stay filed under
// it.
export async function takenName(repo: Repo, owner: string, name: string): Promise<string> {
  // The unique key compares names without case, as MySQL does.
  const p = (await repo.projects(owner, true)).find((p) => p.name.toLowerCase() === name.toLowerCase());
  return p?.retired_at
    ? `${name} belongs to a retired project: pick another name`
    : `you already have a project named ${name}`;
}

// DELETE /api/projects/:id: retires a project. It and its agents, lead
// included, leave the lists and pages; its runs, events and notebooks stay,
// so nothing that names it by name or id is orphaned. Refused while any of
// its tasks isn't finished, waiting on a person included, or is about to
// start. Retiring a retired project again changes nothing. The project's
// agents that have no session yet never get one: their create_agent requests
// are dropped, again on a retry.
//
// ponytail: a start that checks the project just before it is retired can
// still land just after. Lock the project row in both if that ever happens.
export async function deleteProject(repo: Repo, owner: string, id: string, now = new Date()): Promise<Result> {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) return bad('bad project id');
  const p = (await repo.projects(owner, true)).find((p) => p.id === n);
  if (!p) return { status: 404, body: { error: 'no such project' } };
  // Pending requests first: the conductor posts a run's first event before
  // it marks the start applied, so a start is in one or the other.
  const pending = await repo.pendingRequests(owner);
  if (!p.retired_at) {
    const open = deriveRuns(await repo.events(owner))
      .filter((r) => r.effort === p.name && active(r))
      .map((r) => r.run_id);
    for (const q of pending) {
      const effort = (q.data as { effort?: string } | null)?.effort;
      if (q.kind === 'start' && effort === p.name && q.run_id && !open.includes(q.run_id)) open.push(q.run_id);
    }
    if (open.length) {
      return { status: 409, body: { error: `${p.name} has tasks that aren't finished: ${open.join(', ')}. Stop them or let them end first`, runs: open } };
    }
    await repo.retireProject(owner, p.id, now);
  }
  const mine = new Set((await repo.agents(owner, true)).filter((a) => a.project_id === p.id).map((a) => a.id));
  for (const q of pending) {
    if (q.kind === 'create_agent' && mine.has((q.data as { agent_id?: number } | null)?.agent_id ?? 0)) await repo.markApplied(owner, q.id, null);
  }
  return ok({ ok: true, retired_at: p.retired_at ?? now });
}

// MAX_NOTE is the most a document's body holds, in bytes.
export const MAX_NOTE = 512 * 1024;

// noteScope makes a notebook scope canonical: 'factory', 'project:<id>'
// (or the project's name) or 'agent:<id>', for a project or agent the owner
// has. Callers pass retired projects and their agents too: their notebooks
// stay readable.
export function noteScope(raw: string, projects: Pick<Project, 'id' | 'name'>[], agents: Pick<Agent, 'id'>[]): string | { error: string } {
  raw = raw.trim();
  if (raw === 'factory') return raw;
  const m = /^(project|agent):(.+)$/.exec(raw);
  if (m?.[1] === 'project') {
    const p = projects.find((p) => String(p.id) === m[2]) ?? projects.find((p) => p.name === m[2]);
    return p ? `project:${p.id}` : { error: `no project ${m[2]}` };
  }
  if (m?.[1] === 'agent') {
    const a = agents.find((a) => String(a.id) === m[2]);
    return a ? `agent:${a.id}` : { error: `no agent ${m[2]}` };
  }
  return { error: "a scope is 'factory', 'project:<id or name>' or 'agent:<id>'" };
}

// noteName checks a document's name: one line, at most 200 characters.
// Slashes are fine; agents may use them as folders.
export function noteName(name: string): string | { error: string } {
  name = name.trim();
  if (!name || name.length > 200) return { error: 'a document name is 1 to 200 characters' };
  if (/\p{Cc}/u.test(name)) return { error: 'a document name is one line of plain text' };
  return name;
}

// noteBody checks a document's body against its format. A JSON document
// may come as JSON itself, which is kept pretty-printed.
export function noteBody(format: NoteFormat | undefined, body: unknown): { format: NoteFormat; body: string } | { error: string } {
  if (typeof body !== 'string') {
    if (format === 'markdown' || body === undefined) return { error: 'a markdown body is a string' };
    body = JSON.stringify(body, null, 2);
    format = 'json';
  }
  const text = body as string;
  if (Buffer.byteLength(text) > MAX_NOTE) return { error: `a document is at most ${MAX_NOTE / 1024} KB` };
  if (format === 'json') {
    try {
      JSON.parse(text);
    } catch {
      return { error: 'the body is not valid JSON' };
    }
  }
  return { format: format ?? 'markdown', body: text };
}

const by = z.union([z.number().int().min(1), z.literal('person')]).optional();

// writer labels who wrote to a notebook: one of the owner's agents, by id,
// or else the person.
async function writer(repo: Repo, owner: string, b: number | 'person' | undefined): Promise<string | Result> {
  if (typeof b !== 'number') return 'person';
  return (await repo.agents(owner, true)).some((a) => a.id === b) ? `agent:${b}` : bad(`by: you have no agent ${b}`);
}

const changed = { status: 409, body: { error: 'the document changed since that version: read it again' } };

const noteWriteBody = z.object({
  id: z.number().int().min(1).optional(),
  scope: z.string().max(100).optional(),
  name: z.string().max(400).optional(),
  format: z.enum(['markdown', 'json']).optional(),
  body: z.unknown(),
  base_version: z.number().int().min(0).optional(),
  by,
});

const noteId = (id: string) => {
  const n = Number(id);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

// GET /api/notebook?scope=: the documents in a scope, or in every scope,
// without their bodies.
export async function getNotes(repo: Repo, owner: string, url: URL): Promise<Result> {
  const raw = url.searchParams.get('scope');
  if (!raw) return ok({ notes: await repo.notes(owner) });
  const [projects, agents] = await Promise.all([repo.projects(owner, true), repo.agents(owner, true)]);
  const scope = noteScope(raw, projects, agents);
  if (typeof scope !== 'string') return bad(scope.error);
  return ok({ scope, notes: await repo.notes(owner, scope) });
}

// GET /api/notebook/:id, or ?version=n for an earlier version.
export async function getNote(repo: Repo, owner: string, id: string, url: URL): Promise<Result> {
  const n = noteId(id);
  if (!n) return bad('bad document id');
  const v = url.searchParams.get('version');
  if (v) {
    const version = noteId(v);
    const row = version && (await repo.noteVersion(owner, n, version));
    return row ? ok({ id: n, ...row }) : { status: 404, body: { error: 'no such version' } };
  }
  const note = await repo.note(owner, n);
  return note ? ok(note) : { status: 404, body: { error: 'no such document' } };
}

// GET /api/notebook/:id/history: every version of a document, newest
// first.
export async function getNoteHistory(repo: Repo, owner: string, id: string): Promise<Result> {
  const n = noteId(id);
  if (!n) return bad('bad document id');
  const versions = await repo.noteHistory(owner, n);
  return versions.length ? ok({ versions }) : { status: 404, body: { error: 'no such document' } };
}

// PUT /api/notebook: writes a document, by id or by scope and name (made
// when there is none). With base_version, the write is refused with a 409
// when the document has changed since; base_version 0 only makes one.
export async function putNote(repo: Repo, owner: string, body: unknown): Promise<Result> {
  const p = noteWriteBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const d = p.data;
  const b = noteBody(d.format, d.body);
  if ('error' in b) return bad(b.error);
  let target: { id: number } | { scope: string; name: string };
  if (d.id) target = { id: d.id };
  else {
    if (!d.scope || d.name === undefined) return bad('a write names a document: its id, or its scope and name');
    const [projects, agents] = await Promise.all([repo.projects(owner, true), repo.agents(owner, true)]);
    const scope = noteScope(d.scope, projects, agents);
    if (typeof scope !== 'string') return bad(scope.error);
    const name = noteName(d.name);
    if (typeof name !== 'string') return bad(name.error);
    target = { scope, name };
  }
  const who = await writer(repo, owner, d.by);
  if (typeof who !== 'string') return who;
  const r = await repo.writeNote(owner, { ...target, ...b, by: who, base: d.base_version });
  if (r === 'missing') return { status: 404, body: { error: 'no such document' } };
  if (r === 'conflict' && d.base_version === 0) return { status: 409, body: { error: 'there is already a document by that name' } };
  if (r === 'conflict') return changed;
  if (r === 'taken') return { status: 409, body: { error: 'another write made that document just now: try again' } };
  return ok({ ok: true, ...r });
}

const renameNoteBody = z.object({ name: z.string().max(400), base_version: z.number().int().min(1).optional(), by });

// PATCH /api/notebook/:id: renames a document; 409 when its scope has one
// by that name, or with base_version when it changed since.
export async function patchNote(repo: Repo, owner: string, id: string, body: unknown): Promise<Result> {
  const n = noteId(id);
  if (!n) return bad('bad document id');
  const p = renameNoteBody.safeParse(body);
  if (!p.success) return bad(p.error);
  const name = noteName(p.data.name);
  if (typeof name !== 'string') return bad(name.error);
  const who = await writer(repo, owner, p.data.by);
  if (typeof who !== 'string') return who;
  const r = await repo.renameNote(owner, n, name, who, p.data.base_version);
  if (r === 'missing') return { status: 404, body: { error: 'no such document' } };
  if (r === 'conflict') return changed;
  if (r === 'taken') return { status: 409, body: { error: `there is already a document named ${name} there` } };
  return ok({ ok: true, ...r });
}

// DELETE /api/notebook/:id, with ?by=<agent id> from an agent, and
// &base_version= to delete only the version read. The document's history
// stays.
export async function deleteNote(repo: Repo, owner: string, id: string, url: URL): Promise<Result> {
  const n = noteId(id);
  if (!n) return bad('bad document id');
  const q = (k: string) => {
    const raw = url.searchParams.get(k);
    return raw === null ? undefined : (noteId(raw) ?? null);
  };
  const [agent, base] = [q('by'), q('base_version')];
  if (agent === null) return bad('by is your agent id');
  if (base === null) return bad('base_version is a version number');
  const who = await writer(repo, owner, agent);
  if (typeof who !== 'string') return who;
  const r = await repo.deleteNote(owner, n, who, base);
  if (r === 'missing') return { status: 404, body: { error: 'no such document' } };
  return r === 'conflict' ? changed : ok({ ok: true });
}

// newRunId makes a run id: the time in UTC, then random hex. conductor/dev.go
// makes them the same way.
export function newRunId(now = new Date()): string {
  const t = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `${t}-${randomBytes(3).toString('hex')}`;
}

// prUrl returns a run's PR when it is a GitHub link the page can follow.
// The field comes from an agent's output, so anything else is shown as text.
export function prUrl(pr: string | undefined): string | undefined {
  return pr && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pr) ? pr : undefined;
}

export const sessionIdPattern = /^\w[\w.:-]{0,254}$/; // no leading dot, so never . or ..

// homeSession links to a JPow session in Home, the only app that can act as
// the person on JPow, so it is where they talk to a session.
export function homeSession(id: string | null | undefined): string | undefined {
  return id && sessionIdPattern.test(id)
    ? `https://internalapps.column.com/home/jpow/sessions/${encodeURIComponent(id)}`
    : undefined;
}

// homeUrl returns a turn's session link when it goes to Home, so a link a
// provider recorded can't point the page anywhere else.
export function homeUrl(url: string | null | undefined): string | undefined {
  const m = url && /^https:\/\/internalapps\.column\.com\/home\/jpow\/sessions\/([^/?#\s]+)$/.exec(url);
  if (!m) return undefined;
  try {
    return homeSession(decodeURIComponent(m[1]));
  } catch {
    return undefined; // a bad escape
  }
}
