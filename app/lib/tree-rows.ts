// The factory tree's rows and the types they fold from. Client components
// import this, so it must stay free of server modules: only types from
// ./api, never values (see test/client-imports.test.ts).
import type { Status } from './brief';
import { ago, time } from './time';

// Dot is what a node in the factory's tree shows, most urgent first: you
// (it waits on the person), failed, lead (a question is with the lead) and
// working. A node shows the most urgent dot of anything under it.
export type Dot = 'you' | 'failed' | 'lead' | 'working';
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
