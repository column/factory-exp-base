// Task names, and links into the factory's tree. A task goes by a short
// name a person can say out loud, such as screenshot-paste, unique within
// its project. Plain functions with relative imports, so `npm test` reaches
// them.
import type { Agent, Project, RequestRow, Run } from './api';

// taskNamePattern is a task's name: a lowercase slug.
export const taskNamePattern = /^[a-z0-9][a-z0-9-]{1,39}$/;

// APP_URL is where the app lives; links are absolute so agents can hand
// them to the person anywhere.
export const APP_URL = 'https://internalapps.column.com/factory-exp/';

// STOP are words that say little about a task, left out of its name.
const STOP = new Set(
  (
    'a an the and or but nor so of to in on at by for from with without into onto over under about as is are be been ' +
    'being was were do does did done it its this that these those there here we you your our my me i us they them their ' +
    'he she his her can could should would will shall may might must please just also then than when where which who whom ' +
    'whose what why how all any each every some no not only very more most such own same other again new make sure use ' +
    'using via per up out off if else let lets get gets etc way factory app run daily view'
  ).split(' '),
);

// LEAD_VERBS open most tasks and say little, so a name leaves them off.
const LEAD_VERBS = /^(?:make|add|fix|build|give|let|update|create|implement|improve|change|set|bring)\s+/i;

// gist is the part of a task's text its name comes from: past a leading
// "In column/<repo> (base <b>)," and any "Repo column/<repo>, base <b>.",
// its first clause, less a leading verb such as make, add or fix.
function gist(task: string): string {
  const rest = task
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\brepo column\/[\w.-]+, base [\w./-]+\.\s*/gi, ' ')
    .replace(/^\s*in column\/[\w.-]+(?: \([^)]*\))?,\s*/i, '')
    .trim();
  return rest.split(/[.,:;()!?]\s|[,:;()]| and | — /)[0].trim().replace(LEAD_VERBS, '');
}

// nameFromTask makes a name from a task's text. A task that opens with
// "Task name: <x>." goes by x; else the name is the first few meaningful
// words of its gist (see gist), slugged, or of its whole text when the gist
// has none. URLs and owner/repo paths are left out.
export function nameFromTask(task: string): string {
  const given = /^\s*[Tt]ask name:\s*([a-z0-9][a-z0-9-]*)(?=[\s.,;:(]|$)/.exec(task)?.[1];
  if (given && taskNamePattern.test(given)) return given;
  return slugFrom(gist(task)) ?? slugFrom(task) ?? 'task';
}

function slugFrom(text: string): string | undefined {
  const words = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b[\w.-]+\/[\w./-]+/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const seen = new Set<string>();
  const meaningful = words.filter((w) => w.length > 1 && !STOP.has(w) && !seen.has(w) && seen.add(w));
  if (!words.length) return undefined;
  const picked = meaningful.length ? meaningful.slice(0, 3) : words.slice(0, 2);
  let name = '';
  for (const w of picked) {
    const next = name ? `${name}-${w}` : w.slice(0, 40);
    if (next.length > 40) break;
    name = next;
  }
  return taskNamePattern.test(name) ? name : undefined;
}

// uniqueName is name, or else name-2, name-3 and on: the first one not
// taken.
export function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const next = name.slice(0, 40 - suffix.length).replace(/-+$/, '') + suffix;
    if (!taken.has(next)) return next;
  }
}

// nameRuns gives every run a name and its link. A run started before
// names gets one from its task at read time: runs keep the order their
// events were written in, and every run's own name is taken first, so a
// generated name stays the same from one read to the next.
export function nameRuns(runs: Run[]): Run[] {
  const taken = new Map<string, Set<string>>();
  const of = (effort: string) => {
    let s = taken.get(effort);
    if (!s) taken.set(effort, (s = new Set()));
    return s;
  };
  for (const r of runs) if (r.name) of(r.effort).add(r.name);
  for (const r of runs) {
    if (!r.name) of(r.effort).add((r.name = uniqueName(nameFromTask(r.task), of(r.effort))));
    r.link = taskLink(r.name, r.effort);
  }
  return runs;
}

// takenNames are the names a project's tasks have: its runs', and those of
// starts the conductor has yet to apply.
export function takenNames(runs: Run[], pending: RequestRow[], effort: string): Set<string> {
  const names = runs.filter((r) => r.effort === effort).map((r) => r.name);
  for (const q of pending) {
    const d = (q.data ?? {}) as { name?: string; effort?: string };
    if (q.kind === 'start' && d.name && (d.effort ?? '') === effort) names.push(d.name);
  }
  return new Set(names);
}

const link = (params: Record<string, string>) => `${APP_URL}?${new URLSearchParams(params)}`;

// taskLink opens a task in the tree. A task under no project has an empty
// project, so the link means it and not a project's task by that name.
export const taskLink = (name: string, project: string) => link({ task: name, project });

export const projectLink = (name: string) => link({ project: name });

// agentLink goes by id: an agent's name may change, or be shared.
export const agentLink = (id: number) => link({ agent: String(id) });

// Want is what a link into the tree asks for, from the root's search
// params: ?task=<name>&project=<name> (empty for a task under no project),
// ?task=<name>, ?project=<name> or ?agent=<name or id>.
export type Want = { task?: string; project?: string; agent?: string };

// Match is one of several nodes a link could mean, with the panel that
// opens it.
export type Match = { label: string; detail: string; open: Record<string, string> };

// Found is where a link goes: the side panel to open (the same params a
// click in the tree sets), the matches when it could mean several, or why
// it goes nowhere.
export type Found = { open: Record<string, string> } | { matches: Match[]; what: string } | { missing: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// resolveLink finds what a link into the tree names. A task opens its
// agent's chat while it has one on it (?turn=), and else its details
// (?run=); a project opens its panel (?proj=), and an agent its own
// (?agent=). A task name alone resolves when one project has it. Nothing
// asked for is undefined.
export function resolveLink(
  want: Want,
  runs: Run[],
  projects: Pick<Project, 'id' | 'name'>[],
  agents: (Pick<Agent, 'id'> & { name: string })[],
): Found | undefined {
  const task = want.task?.trim();
  const project = want.project?.trim();
  const agent = want.agent?.trim();
  if (task) {
    const p = project ? (projects.find((x) => x.name === project) ?? projects.find((x) => same(x.name, project))) : undefined;
    const effort = p?.name ?? project;
    const found = runs.filter((r) => same(r.name, task) && (effort === undefined || r.effort === effort));
    if (found.length === 1) return { open: openTask(found[0]) };
    if (found.length === 0) return { missing: `No task named ${task}${effort === undefined ? '' : ` in ${effort || 'Unfiled'}`}` };
    return {
      what: `${found.length} tasks are named ${task}`,
      matches: found.map((r) => ({ label: r.name, detail: `${r.effort || 'Unfiled'}: ${r.task}`, open: openTask(r) })),
    };
  }
  if (project) {
    const p = projects.find((x) => x.name === project) ?? projects.find((x) => same(x.name, project));
    return p ? { open: { proj: String(p.id) } } : { missing: `No project named ${project}` };
  }
  if (agent) {
    const byId = /^\d+$/.test(agent) ? agents.find((a) => String(a.id) === agent) : undefined;
    const found = byId ? [byId] : agents.filter((a) => same(a.name, agent));
    if (found.length === 1) return { open: { agent: String(found[0].id) } };
    if (found.length === 0) return { missing: `No agent named ${agent}` };
    return {
      what: `${found.length} agents are named ${agent}`,
      matches: found.map((a) => ({ label: a.name, detail: `agent ${a.id}`, open: { agent: String(a.id) } })),
    };
  }
  return undefined;
}

// openTask is the panel a task opens: its agent's chat while one is on it,
// as the tree shows it, and else its details.
function openTask(r: Run): Record<string, string> {
  const live = r.status === 'running' || r.status === 'waiting';
  return live && (r.turn ?? r.point) ? { turn: r.run_id } : { run: r.run_id };
}
