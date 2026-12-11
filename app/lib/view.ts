// What the pages show, folded from runs, requests and heartbeats. Plain
// functions with relative imports, so `npm test` reaches them.
import { leadOf, outcomes, type Agent, type Ask, type Heartbeat, type Project, type RecipeInfo, type RequestRow, type Run } from './api';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

// RECENT is how long a run that ended stays in its project's tasks, and a
// failure or a request that could not apply counts as needing the person.
//
// ponytail: a time window, not a dismiss. Add one if failures linger after
// they've been read, or drop off before.
export const RECENT = 3 * DAY;

export const active = (r: Run) => r.status === 'running' || r.status === 'waiting';

const time = (iso: string) => (iso ? Date.parse(iso) : 0);

// Health is whether the conductor is alive, from its heartbeats.
export type Health = {
  tick?: Heartbeat;
  due?: Date; // when the next tick is due
  stale: boolean; // no tick for two intervals, or none yet
  failed?: string; // why the last tick or watcher pass failed
  watching: boolean; // a watcher has reported within two of its intervals
};

export function health(beats: Heartbeat[], now: Date): Health {
  const tick = beats.find((b) => b.source === 'tick');
  const watch = beats.find((b) => b.source === 'watch');
  const fresh = (b?: Heartbeat) => !!b && now.getTime() - b.at.getTime() <= 2 * (b.interval_s || 600) * 1000;
  const watching = fresh(watch);
  return {
    tick,
    due: tick ? new Date(tick.at.getTime() + (tick.interval_s || 600) * 1000) : undefined,
    stale: !fresh(tick),
    failed: tick?.error ?? (watching ? watch?.error : null) ?? undefined,
    watching,
  };
}

// Lane is one project in the rail: its runs, and the project and its lead
// when the effort names one. Runs started with an effort that names no
// project still get a lane, and runs with none share the last.
export type Lane = { effort: string; project?: Project; lead?: Agent; runs: Run[]; older: number };

// lanes groups runs by effort: every project, even one with no runs yet, by
// name so the rail holds still, then other efforts, then runs without one.
// A run that ended more than RECENT ago is counted in older and left off,
// unless all is set; an effort that isn't a project shows only while it has
// a run that isn't.
export function lanes(runs: Run[], projects: Project[], now: Date, all = false, agents: Agent[] = []): Lane[] {
  const by = new Map<string, Lane>(
    projects.map((p) => [p.name, { effort: p.name, project: p, lead: leadOf(agents, p.id), runs: [], older: 0 }]),
  );
  for (const r of runs) {
    const lane = by.get(r.effort) ?? { effort: r.effort, runs: [], older: 0 };
    by.set(r.effort, lane);
    if (all || active(r) || now.getTime() - time(r.updated_at) <= RECENT) lane.runs.push(r);
    else lane.older++;
  }
  for (const l of by.values()) {
    l.runs.sort((a, b) => Number(active(b)) - Number(active(a)) || time(b.updated_at) - time(a.updated_at));
  }
  const rank = (l: Lane) => (l.project ? 0 : l.effort ? 1 : 2);
  return [...by.values()]
    .filter((l) => l.project || l.runs.length)
    .sort((a, b) => rank(a) - rank(b) || a.effort.localeCompare(b.effort));
}

// Waiting is a task waiting on the person. lead is set when the conductor
// asked the project's lead: "asked" until the lead answers or leaves it for
// the person, with why; asked is the agent that was asked.
export type Waiting = Run & { outcomes: string[]; pending?: string; lead?: 'asked' | 'left'; why?: string; asked?: number };

// NeedsYou is what waits on the person: runs to answer, runs that failed or
// ran out of turns, and requests the conductor could not apply.
export type NeedsYou = { waiting: Waiting[]; ended: Run[]; refused: RequestRow[] };

export function needsYou(
  runs: Run[],
  recipes: RecipeInfo[],
  pending: RequestRow[],
  recent: RequestRow[],
  now: Date,
  asks: Ask[] = [],
): NeedsYou {
  const within = (t: number) => now.getTime() - t <= RECENT;
  return {
    waiting: runs
      .filter((r) => r.status === 'waiting')
      .map((r): Waiting => {
        const ask = asks.find((a) => a.run_id === r.run_id && a.wait_seq === r.wait_seq);
        return {
          ...r,
          outcomes: outcomes(recipes, r.recipe, r.state),
          pending: pending.find((q) => q.run_id === r.run_id && q.kind !== 'start')?.kind,
          ...(ask ? { lead: ask.left_at ? 'left' : 'asked', why: ask.why ?? undefined, asked: ask.agent_id } : {}),
        };
      }),
    ended: runs.filter((r) => (r.status === 'failed' || r.status === 'exhausted') && within(time(r.updated_at))),
    refused: recent.filter((q) => q.error && q.applied_at && within(q.applied_at.getTime())),
  };
}

// ago says how long ago t was, briefly: 40s, 3m, 2h, 5d.
export function ago(t: Date | string, now: Date): string {
  return span(now.getTime() - (typeof t === 'string' ? time(t) : t.getTime()));
}

// span says how long ms is, briefly.
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 && h < 10 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

// elapsed is how long a run has taken: so far, or until it ended.
export function elapsed(r: Run, now: Date): string {
  const end = active(r) ? now.getTime() : time(r.updated_at);
  return span(end - time(r.started_at));
}
