// The factory app's API as plain handlers over a Repo, so tests run them
// without a database. app/api/**/route.ts wraps each one. conductor/dev.go
// mirrors this file for the conductor's dev mode: keep the two in step.
//
// Imports stay relative and free of server-only so `npm test` can compile
// this file on its own.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export type Kind = 'start' | 'answer' | 'stop';

// EventRow is one runner event as the conductor posts it: data is the whole
// event, seq and type included.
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

// Repo is the app's two tables. Every method reads or writes only the given
// owner's rows.
export interface Repo {
  // events returns the owner's events, or one run's, in the order written.
  events(owner: string, runId?: string): Promise<EventRow[]>;
  // addEvent returns false when the run already has an event with that seq.
  addEvent(owner: string, ev: EventRow): Promise<boolean>;
  // pendingRequests returns the requests not yet applied, oldest first.
  pendingRequests(owner: string): Promise<RequestRow[]>;
  // recentRequests returns the latest requests, newest first.
  recentRequests(owner: string, limit: number): Promise<RequestRow[]>;
  addRequest(owner: string, kind: Kind, runId: string, data: unknown): Promise<void>;
  // markApplied returns false when the owner has no such request.
  markApplied(owner: string, id: number, error: string | null): Promise<boolean>;
}

// RecipeInfo is what the conductor posts about each recipe in the person's
// repo: its states, and the outcomes each human state takes.
export type RecipeInfo = { name: string; states: string[]; outcomes: Record<string, string[]> };

// Recipes holds each owner's recipe list.
//
// ponytail: kept in memory, per process, as the last tick posted it. After a
// restart the board has no recipes until the next tick, and more than one pod
// would each hold a different copy. Keep them in a table when that matters.
export type Recipes = Map<string, RecipeInfo[]>;

// Run is one line on the board, folded from a run's events.
export type Run = {
  run_id: string;
  recipe: string;
  task: string;
  status: string; // running, waiting, or how it ended
  state: string;
  reason?: string;
  pr?: string;
  wait_seq?: number; // the waiting event's seq, when waiting
};

export type InboxRun = Run & { outcomes: string[]; pending?: Kind };

export type Result = { status: number; body: unknown };

export const runIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

const eventBody = z.object({
  run_id: z.string().regex(runIdPattern),
  seq: z.number().int().min(1),
  type: z.string().min(1).max(32),
  data: z.record(z.string(), z.unknown()),
});

const recipesBody = z.object({
  recipes: z.array(
    z.object({
      name: z.string().min(1),
      states: z.array(z.string()),
      outcomes: z.record(z.string(), z.array(z.string())),
    }),
  ),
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

// PUT /api/recipes: the conductor posts the person's recipes each tick.
export function putRecipes(recipes: Recipes, owner: string, body: unknown): Result {
  const p = recipesBody.safeParse(body);
  if (!p.success) return bad(p.error);
  recipes.set(owner, p.data.recipes);
  return ok({ ok: true });
}

// GET /api/recipes
export function getRecipes(recipes: Recipes, owner: string): Result {
  return ok({ recipes: recipes.get(owner) ?? [] });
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
// ponytail: folds every event the person has on each call. Keep a runs table
// up to date on each append when this gets slow.
export async function getRuns(repo: Repo, owner: string): Promise<Result> {
  return ok({ runs: deriveRuns(await repo.events(owner)) });
}

// GET /api/inbox: the runs waiting on the person, with the outcomes their
// state takes and any request already made for them.
export async function getInbox(repo: Repo, recipes: Recipes, owner: string): Promise<Result> {
  return ok({ runs: await inbox(repo, recipes, owner) });
}

export async function inbox(repo: Repo, recipes: Recipes, owner: string): Promise<InboxRun[]> {
  const [events, pending] = await Promise.all([repo.events(owner), repo.pendingRequests(owner)]);
  const list = recipes.get(owner) ?? [];
  return deriveRuns(events)
    .filter((r) => r.status === 'waiting')
    .map((r) => ({
      ...r,
      outcomes: list.find((x) => x.name === r.recipe)?.outcomes[r.state] ?? [],
      pending: pending.find((q) => q.run_id === r.run_id && q.kind !== 'start')?.kind,
    }));
}

type EventData = {
  recipe?: string;
  task?: string;
  state?: string;
  reason?: string;
  end?: string;
  result?: { fields?: Record<string, string> };
};

// deriveRuns folds events, in the order they were written, into one line per
// run.
export function deriveRuns(events: EventRow[]): Run[] {
  const runs = new Map<string, Run>();
  for (const row of events) {
    const ev = (row.data ?? {}) as EventData;
    let r = runs.get(row.run_id);
    if (!r) {
      r = { run_id: row.run_id, recipe: '', task: '', status: '', state: '' };
      runs.set(row.run_id, r);
    }
    r.status = 'running';
    delete r.wait_seq;
    switch (row.type) {
      case 'run_started':
        r.recipe = ev.recipe ?? '';
        r.task = ev.task ?? '';
        break;
      case 'state_entered':
        r.state = ev.state ?? '';
        r.reason = ev.reason || undefined;
        break;
      case 'waiting':
        r.status = 'waiting';
        r.wait_seq = row.seq;
        r.reason = ev.reason || undefined;
        break;
      case 'turn_finished':
        if (ev.result?.fields?.pr) r.pr = ev.result.fields.pr;
        break;
      case 'run_ended':
        r.status = ev.end ?? 'ended';
        r.reason = ev.reason || undefined;
        break;
    }
  }
  return [...runs.values()];
}

// newRunId makes a run id: the time in UTC, then random hex. conductor/dev.go
// makes them the same way.
export function newRunId(now = new Date()): string {
  const t = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `${t}-${randomBytes(3).toString('hex')}`;
}

// prUrl returns a run's PR when it is a GitHub link the board can follow.
// The field comes from an agent's output, so anything else is shown as text.
export function prUrl(pr: string | undefined): string | undefined {
  return pr && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pr) ? pr : undefined;
}
