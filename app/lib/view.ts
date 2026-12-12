// What the pages show, folded from runs, requests and heartbeats. Plain
// functions with relative imports, so `npm test` reaches them.
import { agentName, CHIEF, LEAD, leadOf, outcomes, type Agent, type Ask, type BriefNote, type EventRow, type Heartbeat, type NoteWrite_, type Project, type RecipeInfo, type RequestRow, type Run } from './api';
import { status, type Status } from './brief';
import { agentLink, projectLink } from './names';
import { ago, span, time } from './time';

export { ago, span } from './time';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

// RECENT is how long a run that ended stays in its project's tasks, and a
// failure or a request that could not apply counts as needing the person.
//
// ponytail: a time window, not a dismiss. Add one if failures linger after
// they've been read, or drop off before.
export const RECENT = 3 * DAY;

export const active = (r: Run) => r.status === 'running' || r.status === 'waiting';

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

// Lane is one project in the tree: its runs, and the project and its lead
// when the effort names one. Runs started with an effort that names no
// project still get a lane, and runs with none share the last.
export type Lane = { effort: string; project?: Project; lead?: Agent; runs: Run[]; older: number };

// lanes groups runs by effort: every project, even one with no runs yet, by
// name so the tree holds still, then other efforts, then runs without one.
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

// elapsed is how long a run has taken: so far, or until it ended.
export function elapsed(r: Run, now: Date): string {
  const end = active(r) ? now.getTime() : time(r.updated_at);
  return span(end - time(r.started_at));
}

// effortOf is the project a refused request belongs to: its task's, or its
// agent's.
export function effortOf(q: RequestRow, runs: Run[], projects: Project[], agents: Agent[]): string {
  const d = (q.data ?? {}) as { effort?: string; agent_id?: number };
  const agent = agents.find((a) => a.id === d.agent_id);
  return (
    runs.find((r) => r.run_id === q.run_id)?.effort ?? d.effort ?? projects.find((p) => agent && p.id === agent.project_id)?.name ?? ''
  );
}

// Dot is what a node in the factory's tree shows, most urgent first: you
// (it waits on the person), failed, lead (a question is with the lead) and
// working. A node shows the most urgent dot of anything under it.
export type Dot = 'you' | 'failed' | 'lead' | 'working';

const urgency: Dot[] = ['you', 'failed', 'lead', 'working'];

// first is the first status that needs the person, else the first there
// is, so a node's line says why it carries a needs-you dot.
const first = (...all: (Status | undefined)[]): Status | undefined => all.find((x) => x?.you) ?? all.find(Boolean);

const worst = (dots: (Dot | undefined)[]): Dot | undefined =>
  urgency.find((u) => dots.includes(u));

// A node's status is its brief in one line (see lib/brief.ts).
export type TreeAgent = { id: number; name: string; session_id: string | null; link: string; status?: Status };

// TreeTask is a task in the tree, with who is on it now and at which step.
// name is what it goes by; description (and task, as before names) its
// whole text.
export type TreeTask = {
  run_id: string;
  name: string;
  description: string;
  link: string;
  task: string;
  status: string;
  state: string;
  reason?: string;
  updated_at: string;
  dot?: Dot;
  agent?: { role?: string; state: string; status: string; turn: number; started_at: string; url?: string };
};

export type TreeProject = {
  effort: string; // the project's name; '' for tasks under no project
  project?: { id: number; name: string; brief: string; repo: string | null; link: string };
  lead?: TreeAgent;
  tasks: TreeTask[];
  older: number; // tasks that ended a while ago, left out
  status?: Status; // the project's brief, else its lead's
  dot?: Dot;
};

// foldTasks orders a project's tasks for the tree: the ones still going
// first, waiting on a person before running, then the finished ones
// (succeeded, failed, cancelled) apart, to fold under one row. Newest
// first within each.
export function foldTasks(tasks: TreeTask[]): { live: TreeTask[]; done: TreeTask[] } {
  const rank = (t: TreeTask) => (t.status === 'waiting' ? 0 : 1);
  const newest = (a: TreeTask, b: TreeTask) => time(b.updated_at) - time(a.updated_at);
  const live = tasks.filter((t) => t.status === 'running' || t.status === 'waiting');
  return {
    live: live.sort((a, b) => rank(a) - rank(b) || newest(a, b)),
    done: tasks.filter((t) => !live.includes(t)).sort(newest),
  };
}

// Tree is the person's factory as a hierarchy: their chief of staff, then
// each project with its lead, its tasks, and each task's agent and step.
// status is the factory's brief, which the chief keeps.
export type Tree = { chief?: TreeAgent; projects: TreeProject[]; status?: Status; dot?: Dot };

// STATUS_WORDS are the words a person reads for a task's status.
const STATUS_WORDS: Record<string, string> = {
  waiting: 'needs you',
  succeeded: 'done',
  exhausted: 'out of turns',
};
const STEP_WORDS: Record<string, string> = { build: 'building', review: 'reviewing', fix: 'fixing', plan: 'planning', merge: 'merging' };

// taskRow is a task's row in the tree: its name, what it is doing and how
// long since it last moved, such as ["pwa", "building", "1m"]. A running
// task says its step, which stands in for the agent on it.
export function taskRow(t: Pick<TreeTask, 'name' | 'status' | 'state' | 'updated_at' | 'dot'>, now: Date): [string, string, string] {
  const word =
    t.dot === 'lead'
      ? 'with lead'
      : t.status === 'running'
        ? (STEP_WORDS[t.state] ?? `at ${t.state}`)
        : (STATUS_WORDS[t.status] ?? t.status);
  return [t.name, word, ago(t.updated_at, now)];
}

// taskLabel is a task's row in a line: pwa · building · 1m.
export const taskLabel = (t: Parameters<typeof taskRow>[0], now: Date) => taskRow(t, now).join(' · ');

export function tree(
  runs: Run[],
  projects: Project[],
  agents: Agent[],
  recipes: RecipeInfo[],
  pending: RequestRow[],
  recent: RequestRow[],
  asks: Ask[],
  now: Date,
  briefs: BriefNote[] = [],
): Tree {
  const needs = needsYou(runs, recipes, pending, recent, now, asks);
  const brief = (scope: string) => briefs.find((b) => b.scope === scope)?.body;
  // A brief that asks something of the person marks its node like a task
  // waiting on them.
  const asking = (scope: string): Dot | undefined => (status(brief(scope))?.you ? 'you' : undefined);
  const named = (a?: Agent): TreeAgent | undefined =>
    a && { id: a.id, name: agentName(a, projects), session_id: a.session_id, link: agentLink(a.id), status: status(brief(`agent:${a.id}`)) };
  const refused = new Set(needs.refused.map((q) => effortOf(q, runs, projects, agents)));
  const dotOf = (r: Run): Dot | undefined => {
    const w = needs.waiting.find((x) => x.run_id === r.run_id);
    if (w) return w.pending ? 'working' : w.lead === 'asked' ? 'lead' : 'you';
    if (needs.ended.some((x) => x.run_id === r.run_id)) return 'failed';
    return active(r) ? 'working' : undefined;
  };
  const out = lanes(runs, projects, now, false, agents).map((l): TreeProject => {
    const tasks = l.runs.map((r): TreeTask => {
      const t = active(r) ? (r.turn ?? r.point) : undefined;
      return {
        run_id: r.run_id,
        name: r.name,
        description: r.description,
        link: r.link,
        task: r.task,
        status: r.status,
        state: r.state,
        reason: r.reason,
        updated_at: r.updated_at,
        dot: dotOf(r),
        ...(t ? { agent: { role: t.role, state: t.state, status: t.status, turn: t.turn, started_at: t.started_at, url: t.url } } : {}),
      };
    });
    const lead = named(l.lead);
    const own = l.project ? `project:${l.project.id}` : undefined;
    return {
      effort: l.effort,
      project: l.project && {
        id: l.project.id,
        name: l.project.name,
        brief: l.project.brief,
        repo: l.project.repo,
        link: projectLink(l.project.name),
      },
      lead,
      tasks,
      older: l.older,
      status: first(status(own && brief(own)), lead?.status),
      dot: worst([
        ...tasks.map((t) => t.dot),
        refused.has(l.effort) ? 'you' : undefined,
        own ? asking(own) : undefined,
        l.lead ? asking(`agent:${l.lead.id}`) : undefined,
      ]),
    };
  });
  const chief = agents.filter((a) => a.role === CHIEF).at(-1);
  return {
    chief: named(chief),
    projects: out,
    status: first(status(brief('factory')), named(chief)?.status),
    dot: worst([...out.map((p) => p.dot), asking('factory'), chief ? asking(`agent:${chief.id}`) : undefined]),
  };
}

// ActivityItem is one thing an agent did, as the factory recorded it: a
// task it started, a question the factory put to it and what it did with
// it, or a write to a notebook. A task carries its run as it stands now:
// step, outcome and PR.
export type ActivityItem =
  | { kind: 'started'; at: Date; run_id: string; run?: Run }
  | { kind: 'asked'; at: Date; run_id: string; run?: Run; answered?: { outcome: string; note?: string }; left?: string }
  | { kind: 'wrote'; at: Date; note_id: number; scope: string; name: string; action: 'write' | 'rename' | 'delete'; version: number };

// activity is what an agent has done, newest first, from the factory's own
// records rather than its transcript. A lead's starts are the start
// requests marked by a lead in its project, made while it was the
// project's newest lead; its questions are the asks put to it, with the
// answer it gave (the first answer by a lead after the wait) or why it
// left the question. events holds the asked runs' waits and answers.
export function activity(
  agent: Agent,
  agents: Agent[],
  projects: Project[],
  runs: Run[],
  requests: RequestRow[],
  asks: Ask[],
  events: EventRow[],
  writes: NoteWrite_[],
): ActivityItem[] {
  const out: ActivityItem[] = [];
  const runOf = (id: string) => runs.find((r) => r.run_id === id);
  const project = projects.find((p) => p.id === agent.project_id);
  if (project && agent.role === LEAD) {
    const leads = agents
      .filter((a) => a.role === LEAD && a.project_id === project.id)
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id - b.id);
    for (const q of requests) {
      const d = (q.data ?? {}) as { by?: string; effort?: string };
      if (q.kind !== 'start' || d.by !== LEAD || d.effort !== project.name || !q.run_id) continue;
      // The project's newest lead when the start was made; none yet, no one.
      const then = leads.filter((a) => a.created_at <= q.created_at).at(-1);
      if (then?.id === agent.id) out.push({ kind: 'started', at: q.created_at, run_id: q.run_id, run: runOf(q.run_id) });
    }
  }
  for (const a of asks.filter((a) => a.agent_id === agent.id)) {
    // Its answer is a lead's answer to this wait: after it, before the
    // run's next wait.
    const later = events.filter((e) => e.run_id === a.run_id && e.seq > a.wait_seq);
    const next = later.find((e) => e.type === 'waiting')?.seq ?? Infinity;
    const ans = later.find((e) => e.type === 'answer' && e.seq < next && (e.data as { by?: string })?.by === LEAD);
    const d = (ans?.data ?? {}) as { outcome?: string; note?: string };
    out.push({
      kind: 'asked',
      at: a.asked_at,
      run_id: a.run_id,
      run: runOf(a.run_id),
      ...(ans ? { answered: { outcome: d.outcome ?? '', ...(d.note ? { note: d.note } : {}) } } : {}),
      ...(a.left_at ? { left: a.why ?? '' } : {}),
    });
  }
  for (const w of writes) {
    out.push({ kind: 'wrote', at: w.at, note_id: w.note_id, scope: w.scope, name: w.name, action: w.action, version: w.version });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}


// fromCommand is where a link to the old Command page (/command) goes now:
// the Chief of staff page, keeping the params that open a side panel there
// and dropping Command's own (?project=, ?all=).
export function fromCommand(params: Record<string, string | string[] | undefined>): string {
  const keep = new URLSearchParams();
  for (const k of ['run', 'turn', 'agent', 'proj', 'notebook', 'tab']) {
    const v = params[k];
    const one = Array.isArray(v) ? v[0] : v;
    if (one) keep.set(k, one);
  }
  const q = keep.toString();
  return q ? `/?${q}` : '/';
}
