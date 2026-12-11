// How each workflow (recipe) performs, from the runs the app records: the
// Workflows page and GET /api/workflows/stats. Pure functions over the event
// log, so tests run them on hand-built logs.
//
// Imports stay relative so `npm test` can compile this file on its own.
import * as api from './api';
import { type EventRow, type RecipeInfo, type Repo, type Result, type Run, deriveRuns, history } from './api';

// WINDOWS are the spans the page offers; stats default to the last 30 days.
export const WINDOWS = ['7d', '30d', 'all'] as const;
export type Window = (typeof WINDOWS)[number];
export const DEFAULT_WINDOW: Window = '30d';

const DAY = 24 * 60 * 60 * 1000;

// windowSince is when a window starts, or null for all time.
export function windowSince(w: Window, now: Date): Date | null {
  return w === 'all' ? null : new Date(now.getTime() - (w === '7d' ? 7 : 30) * DAY);
}

// quantile is the nearest-rank q-quantile of xs, or null when there are none.
export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

// median is the middle of xs, the mean of the two middle ones for an even
// count, or null when there are none.
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const p90 = (xs: number[]) => quantile(xs, 0.9);

// SUCCEEDED and FAILED are how a finished run ended. A run still running
// or waiting is neither, and counts in no rate or time.
const SUCCEEDED = 'succeeded';
const FAILED = new Set(['failed', 'cancelled', 'exhausted']);

export const finished = (status: string) => status === SUCCEEDED || FAILED.has(status);

// successRate is succeeded / (succeeded + failed, cancelled or out of
// turns), or null with no finished run.
export function successRate(statuses: string[]): { succeeded: number; failed: number; rate: number | null } {
  const succeeded = statuses.filter((s) => s === SUCCEEDED).length;
  const failed = statuses.filter((s) => FAILED.has(s)).length;
  return { succeeded, failed, rate: succeeded + failed ? succeeded / (succeeded + failed) : null };
}

// StepTime is how long one step of a run took: an agent's or a script's
// turn, from its start to its finish, or a person's wait, from asking to
// the answer.
export type StepTime = { state: string; ms: number };

// stepTimes lists each finished turn and answered wait of one run's events.
export function stepTimes(events: EventRow[]): StepTime[] {
  const h = history(events);
  if (!h) return [];
  const out: StepTime[] = [];
  let wait: { state: string; at: string } | undefined;
  for (const s of h.steps) {
    if (s.kind === 'turn' && s.turn.finished_at) {
      const ms = Date.parse(s.turn.finished_at) - Date.parse(s.turn.started_at);
      if (ms >= 0) out.push({ state: s.turn.state, ms });
    } else if (s.kind === 'wait') wait = { state: s.state, at: s.at };
    else if (s.kind === 'answer' && wait) {
      const ms = Date.parse(s.at) - Date.parse(wait.at);
      if (ms >= 0) out.push({ state: wait.state, ms });
      wait = undefined;
    }
  }
  return out;
}

// endedAt is when a run's events say it ended, or undefined while it runs.
// The run's updated_at can be later: events that don't move a run, such as
// a PR merging, may follow its end.
function endedAt(events: EventRow[]): string | undefined {
  const steps = history(events)?.steps ?? [];
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i].kind === 'end') return steps[i].at || undefined;
  return undefined;
}

// InterventionsFeed counts the times the person stepped in on some runs and
// the PRs of theirs that merged since a time: interventions() in lib/api.ts
// once GET /api/interventions lands there.
export type InterventionsFeed = (events: EventRow[], since: Date, now: Date) => { interventions: unknown[]; merged_prs: number };

// interventionsFeed is lib/api.ts's interventions(), when this build has it.
// Looked up by name, so the page works with and without it.
export function interventionsFeed(): InterventionsFeed | undefined {
  const f: unknown = Reflect.get(api, 'interventions');
  return typeof f === 'function' ? (f as InterventionsFeed) : undefined;
}

// RunLine is one run in a workflow's latest list. name is the run's short
// name, when the app gives runs names.
export type RunLine = { run_id: string; name?: string; task: string; status: string; started_at: string; wall_ms: number | null };

export type WorkflowStats = {
  recipe: string;
  since: string | null; // null for all time
  runs: number; // started in the window, whatever their status
  running: number; // still running or waiting: in no rate or time
  succeeded: number;
  failed: number; // failed, cancelled or out of turns
  success_rate: number | null;
  wall_ms: { median: number | null; p90: number | null }; // finished runs, start to end
  steps: { state: string; runs: number; median_ms: number | null }[]; // in the order runs first reached them
  // null when this build can't count interventions; per_pr is null with
  // no merged PR to count them against.
  interventions: { count: number; merged_prs: number; per_pr: number | null } | null;
  latest: RunLine[]; // newest first
};

export const LATEST = 20;

// workflowStats folds one recipe's runs out of the owner's events: the runs
// started since `since` (all of them for null).
export function workflowStats(
  recipe: string,
  events: EventRow[],
  since: Date | null,
  now: Date,
  feed: InterventionsFeed | undefined = interventionsFeed(),
): WorkflowStats {
  const byRun = new Map<string, EventRow[]>();
  for (const e of events) {
    const list = byRun.get(e.run_id);
    if (list) list.push(e);
    else byRun.set(e.run_id, [e]);
  }
  const runs = deriveRuns(events).filter(
    (r) => r.recipe === recipe && (!since || (r.started_at && Date.parse(r.started_at) >= since.getTime())),
  );

  const lines: RunLine[] = runs.map((r) => {
    const end = finished(r.status) ? endedAt(byRun.get(r.run_id)!) : undefined;
    const wall = end && r.started_at ? Date.parse(end) - Date.parse(r.started_at) : NaN;
    const name = (r as Run & { name?: unknown }).name;
    return {
      run_id: r.run_id,
      ...(typeof name === 'string' && name ? { name } : {}),
      task: r.task,
      status: r.status,
      started_at: r.started_at,
      wall_ms: wall >= 0 ? wall : null,
    };
  });
  const walls = lines.flatMap((l) => (finished(l.status) && l.wall_ms !== null ? [l.wall_ms] : []));
  const rate = successRate(runs.map((r) => r.status));

  const per = new Map<string, { runs: Set<string>; ms: number[] }>();
  for (const r of runs) {
    for (const t of stepTimes(byRun.get(r.run_id)!)) {
      let p = per.get(t.state);
      if (!p) per.set(t.state, (p = { runs: new Set(), ms: [] }));
      p.runs.add(r.run_id);
      p.ms.push(t.ms);
    }
  }
  const first = (state: string) => Math.min(...runs.map((r) => r.trail.indexOf(state)).filter((i) => i >= 0), Infinity);
  const steps = [...per]
    .map(([state, p]) => ({ state, runs: p.runs.size, median_ms: median(p.ms) }))
    .sort((a, b) => first(a.state) - first(b.state) || a.state.localeCompare(b.state));

  let interventions: WorkflowStats['interventions'] = null;
  if (feed) {
    try {
      const ids = new Set(runs.map((r) => r.run_id));
      const got = feed(
        events.filter((e) => ids.has(e.run_id)),
        since ?? new Date(0),
        now,
      );
      const count = got.interventions.length;
      interventions = { count, merged_prs: got.merged_prs, per_pr: got.merged_prs ? count / got.merged_prs : null };
    } catch {
      interventions = null;
    }
  }

  return {
    recipe,
    since: since ? since.toISOString() : null,
    runs: runs.length,
    running: runs.length - rate.succeeded - rate.failed,
    succeeded: rate.succeeded,
    failed: rate.failed,
    success_rate: rate.rate,
    wall_ms: { median: median(walls), p90: p90(walls) },
    steps,
    interventions,
    latest: lines.sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, LATEST),
  };
}

// runHref links a run to its panel on the main page: by its name when it
// has one, else by its id.
export function runHref(r: Pick<RunLine, 'run_id' | 'name'>): string {
  return r.name ? `/?task=${encodeURIComponent(r.name)}` : `/?run=${encodeURIComponent(r.run_id)}`;
}

// parseSince reads ?since=: a window (7d, 30d, all) or an RFC 3339 time.
// Without one, the last 30 days.
export function parseSince(raw: string | null, now: Date): Date | null | { error: string } {
  if (!raw) return windowSince(DEFAULT_WINDOW, now);
  if ((WINDOWS as readonly string[]).includes(raw)) return windowSince(raw as Window, now);
  const t = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(raw) ? Date.parse(raw) : NaN;
  return Number.isNaN(t) ? { error: 'since is 7d, 30d, all or an RFC 3339 time' } : new Date(t);
}

// GET /api/workflows/stats?recipe=&since=: how one recipe's runs went since
// then, or, without a recipe, every recipe the conductor posted. Only the
// caller's runs count.
export async function getWorkflowStats(
  repo: Repo,
  owner: string,
  url: URL,
  now = new Date(),
  feed: InterventionsFeed | undefined = interventionsFeed(),
): Promise<Result> {
  const since = parseSince(url.searchParams.get('since'), now);
  if (since && !(since instanceof Date)) return { status: 400, body: { error: since.error } };
  const [events, recipes] = await Promise.all([repo.events(owner), repo.recipes(owner)]);
  const recipe = url.searchParams.get('recipe');
  if (recipe === null) {
    const names = [...new Set([...recipes.map((r: RecipeInfo) => r.name), ...deriveRuns(events).map((r) => r.recipe).filter(Boolean)])];
    return { status: 200, body: { since: since?.toISOString() ?? null, workflows: names.map((n) => workflowStats(n, events, since, now, feed)) } };
  }
  if (!recipes.some((r) => r.name === recipe) && !deriveRuns(events).some((r) => r.recipe === recipe)) {
    return { status: 404, body: { error: `no workflow ${recipe}: one of ${recipes.map((r) => r.name).join(', ')}` } };
  }
  return { status: 200, body: workflowStats(recipe, events, since, now, feed) };
}
