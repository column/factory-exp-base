import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type Agent,
  type Ask,
  type EventRow,
  type Heartbeat,
  type Kind,
  type RecipeInfo,
  type Repo,
  type RequestRow,
  type Run,
  getEvents,
  getInterventions,
  interventions,
  type Intervention,
  getRecipes,
  getSchema,
  getRequests,
  getRuns,
  history,
  homeSession,
  homeUrl,
  agentInput,
  deriveRuns,
  getAsks,
  postLeave,
  postRequest,
  putAsk,
  getAgents,
  leadOf,
  postAgentSession,
  patchAgent,
  getProjects,
  getTree,
  postProject,
  deleteProject,
  CHIEF,
  agentName,
  newRunId,
  postApplied,
  postEvent,
  prUrl,
  projectInput,
  type Project,
  putHeartbeat,
  putRecipes,
  runIdPattern,
  stepIns,
  unretired,
} from '../lib/api';
import {
  type Note,
  type NoteVersion,
  deleteNote,
  getNote,
  getNoteHistory,
  getNotes,
  patchNote,
  putNote,
} from '../lib/api';
import { status as briefStatus, parseBrief } from '../lib/brief';
import { briefing, desk, getDesk, postDeskDone } from '../lib/api';
import { deskCount, deskItems, deskLine, FACTORY_REPOS, newDeskItems, parseDesk, prNeeds, removeDeskItem } from '../lib/desk';
import { linkTarget, markDecided, parseDecision, sanitizeSvg, splitNeedsYou, svgImage, taskHref } from '../lib/briefing';
import { RECENT, activity, foldTasks, fromCommand, health, lanes, needsYou, span, taskLabel, tree, type Tree, type TreeTask } from '../lib/view';
import { agentLink, nameFromTask, nameRuns, projectLink, resolveLink, taskLink, taskNamePattern, uniqueName } from '../lib/names';
import { NODE_H, NODE_W, layout } from '../lib/graph';
import { taskSummary } from '../lib/summary';
import { readable } from '../lib/notes';
import { TEMPLATES } from '../lib/templates';
import {
  type WorkflowStats,
  getWorkflowStats,
  median,
  p90,
  quantile,
  runHref,
  stepTimes,
  successRate,
  windowSince,
  workflowStats,
} from '../lib/workflows';
import heartbeat from './heartbeat-events.json';
import recipeFixture from './recipes.json';

const fixture = recipeFixture.recipes as RecipeInfo[];
const recipe = (name: string) => fixture.find((r) => r.name === name)!;

// memRepo is Repo the way the tables behave: (owner, run_id, seq) is unique,
// and every read is one owner's.
function memRepo(): Repo {
  const events: (EventRow & { owner: string })[] = [];
  const requests: (RequestRow & { owner: string })[] = [];
  const recipes = new Map<string, RecipeInfo[]>();
  const beats = new Map<string, Heartbeat>();
  const projects: (Project & { owner: string })[] = [];
  const agents: (Agent & { owner: string })[] = [];
  const asks: (Ask & { owner: string })[] = [];
  const roles = new Map<string, string[]>();
  const notes: (Note & { owner: string })[] = [];
  const versions: (NoteVersion & { owner: string; note_id: number; body: string })[] = [];
  let noteIds = 0;
  const strip = <T extends { owner: string }>({ owner: _, ...row }: T) => row;
  return {
    async events(owner, runId) {
      return events.filter((e) => e.owner === owner && (!runId || e.run_id === runId)).map(strip);
    },
    async addEvent(owner, ev) {
      if (events.some((e) => e.owner === owner && e.run_id === ev.run_id && e.seq === ev.seq)) return false;
      events.push({ owner, ...ev });
      return true;
    },
    async pendingRequests(owner) {
      return requests.filter((q) => q.owner === owner && !q.applied_at).map(strip);
    },
    async recentRequests(owner, limit) {
      return requests.filter((q) => q.owner === owner).reverse().slice(0, limit).map(strip);
    },
    async addRequest(owner, kind: Kind, runId, data) {
      requests.push({ owner, id: requests.length + 1, run_id: runId, kind, data, created_at: new Date(), applied_at: null, error: null });
    },
    async markApplied(owner, id, error) {
      const q = requests.find((q) => q.owner === owner && q.id === id);
      if (!q) return false;
      Object.assign(q, { applied_at: new Date(), error });
      return true;
    },
    async recipes(owner) {
      return recipes.get(owner) ?? [];
    },
    async roles(owner) {
      return roles.get(owner) ?? [];
    },
    async putRecipes(owner, list, r) {
      recipes.set(owner, list);
      roles.set(owner, r);
    },
    async migrated() {
      return 1797014694779;
    },
    async heartbeats(owner) {
      return [...beats].filter(([k]) => k.startsWith(owner + ' ')).map(([, b]) => b);
    },
    async beat(owner, hb) {
      beats.set(`${owner} ${hb.source}`, hb);
    },
    async projects(owner, retired) {
      return projects.filter((p) => p.owner === owner && (retired || !p.retired_at)).map(strip);
    },
    async retireProject(owner, id, at) {
      const p = projects.find((p) => p.owner === owner && p.id === id && !p.retired_at);
      if (p) p.retired_at = at;
      return !!p;
    },
    async addProject(owner, name, brief, repo, lead) {
      if (projects.some((p) => p.owner === owner && p.name === name)) return false;
      projects.push({ owner, id: projects.length + 1, name, brief, repo, created_at: new Date(), retired_at: null });
      if (lead) await this.addAgent(owner, lead.role, projects.length, lead.message);
      return projects.length;
    },
    async agents(owner, retired) {
      const gone = (a: Agent) => projects.some((p) => p.id === a.project_id && p.retired_at);
      return agents.filter((a) => a.owner === owner && (retired || !gone(a))).map(strip);
    },
    async addAgent(owner, role, projectId, message) {
      agents.push({ owner, id: agents.length + 1, role, name: null, project_id: projectId, session_id: null, created_at: new Date() });
      await this.addRequest(owner, 'create_agent', null, { agent_id: agents.length, message });
      return agents.length;
    },
    async ensureAgent(owner, role, message) {
      const found = agents.filter((a) => a.owner === owner && a.role === role).at(-1);
      return found ? found.id : this.addAgent(owner, role, null, message);
    },
    async asks(owner) {
      return asks.filter((a) => a.owner === owner).map(strip);
    },
    async addAsk(owner, runId, waitSeq, agentId) {
      if (asks.some((a) => a.owner === owner && a.run_id === runId && a.wait_seq === waitSeq)) return;
      asks.push({ owner, run_id: runId, wait_seq: waitSeq, agent_id: agentId, asked_at: new Date(), left_at: null, why: null });
    },
    async leaveAsk(owner, runId, waitSeq, why) {
      const a = asks.find((a) => a.owner === owner && a.run_id === runId && a.wait_seq === waitSeq);
      if (a) Object.assign(a, { left_at: new Date(), why });
      return !!a;
    },
    async renameAgent(owner, id, name) {
      const a = agents.find((a) => a.owner === owner && a.id === id);
      if (a) a.name = name;
      return !!a;
    },
    async eventsOf(owner, runIds, types) {
      return events.filter((e) => e.owner === owner && runIds.includes(e.run_id) && types.includes(e.type)).map(strip);
    },
    async leadStarts(owner, project) {
      return requests
        .filter((q) => q.owner === owner && q.kind === 'start' && (q.data as { by?: string }).by === 'lead' && (q.data as { effort?: string }).effort === project)
        .map(strip);
    },
    async writesBy(owner, by, limit) {
      return versions
        .filter((v) => v.owner === owner && v.by === by)
        .reverse()
        .slice(0, limit)
        .map(({ owner: _, body: __, ...v }) => v);
    },
    async briefs(owner) {
      return notes.filter((n) => n.owner === owner && n.name === 'brief').map((n) => ({ scope: n.scope, body: n.body, updated_by: n.updated_by, updated_at: n.updated_at }));
    },
    async notes(owner, scope) {
      return notes
        .filter((n) => n.owner === owner && (!scope || n.scope === scope))
        .sort((a, b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name))
        .map(({ owner: _, body: __, created_at: ___, ...n }) => n);
    },
    async note(owner, id) {
      const n = notes.find((n) => n.owner === owner && n.id === id);
      return n && strip(n);
    },
    async noteHistory(owner, id) {
      return versions
        .filter((v) => v.owner === owner && v.note_id === id)
        .reverse()
        .map(({ owner: _, note_id: __, body: ___, ...v }) => v);
    },
    async noteVersion(owner, id, version) {
      const v = versions.find((v) => v.owner === owner && v.note_id === id && v.version === version);
      if (!v) return undefined;
      const { owner: _, note_id: __, ...rest } = v;
      return rest;
    },
    async writeNote(owner, w, request) {
      let n = notes.find((n) => n.owner === owner && ('id' in w ? n.id === w.id : n.scope === w.scope && n.name === w.name));
      if (!n && 'id' in w) return 'missing';
      if (w.base !== undefined && w.base !== (n?.version ?? 0)) return 'conflict';
      const now = new Date();
      if (!n) {
        const { scope, name } = w as { scope: string; name: string };
        n = { owner, id: ++noteIds, scope, name, format: w.format, body: '', version: 0, updated_by: '', updated_at: now, size: 0, created_at: now };
        notes.push(n);
      }
      Object.assign(n, { format: w.format, body: w.body, size: w.body.length, version: n.version + 1, updated_by: w.by, updated_at: now });
      versions.push({ owner, note_id: n.id, version: n.version, action: 'write', scope: n.scope, name: n.name, format: n.format, body: n.body, by: w.by, at: now, size: n.size });
      if (request) await this.addRequest(owner, request.kind, null, request.data);
      return { id: n.id, version: n.version };
    },
    async renameNote(owner, id, name, by, base) {
      const n = notes.find((n) => n.owner === owner && n.id === id);
      if (!n) return 'missing';
      if (base !== undefined && base !== n.version) return 'conflict';
      if (notes.some((o) => o !== n && o.owner === owner && o.scope === n.scope && o.name === name)) return 'taken';
      Object.assign(n, { name, version: n.version + 1, updated_by: by });
      versions.push({ owner, note_id: n.id, version: n.version, action: 'rename', scope: n.scope, name, format: n.format, body: n.body, by, at: new Date(), size: n.size });
      return { version: n.version };
    },
    async deleteNote(owner, id, by, base) {
      const i = notes.findIndex((n) => n.owner === owner && n.id === id);
      if (i < 0) return 'missing';
      if (base !== undefined && base !== notes[i].version) return 'conflict';
      const [n] = notes.splice(i, 1);
      versions.push({ owner, note_id: n.id, version: n.version + 1, action: 'delete', scope: n.scope, name: n.name, format: n.format, body: n.body, by, at: new Date(), size: n.size });
      return 'ok';
    },
    async setAgentSession(owner, id, session) {
      const a = agents.find((a) => a.owner === owner && a.id === id && (a.session_id ?? session) === session);
      if (a) a.session_id = session;
      return !!a;
    },
  };
}

const run = heartbeat[0].run_id;
const url = (q: string) => new URL(`http://app/api/x?${q}`);

async function post(repo: Repo, owner: string, rows: EventRow[]) {
  for (const row of rows) assert.equal((await postEvent(repo, owner, row)).status, 200);
}

test('an event log is the owner’s, and a taken seq is a 409', async () => {
  const repo = memRepo();
  await post(repo, 'ann', heartbeat.slice(0, 3));
  assert.deepEqual((await postEvent(repo, 'ann', heartbeat[2])).body, { error: 'seq_taken' });
  assert.equal((await postEvent(repo, 'ann', heartbeat[2])).status, 409);

  const mine = (await getEvents(repo, 'ann', url(`run=${run}`))).body as { events: EventRow[] };
  assert.deepEqual(mine.events.map((e) => e.seq), [1, 2, 3]);
  assert.deepEqual(await getEvents(repo, 'bob', url(`run=${run}`)), { status: 200, body: { events: [] } });

  // Someone else writing the run's next seq doesn't block it.
  assert.equal((await postEvent(repo, 'bob', heartbeat[3])).status, 200);
  assert.equal((await postEvent(repo, 'ann', heartbeat[3])).status, 200);
  assert.equal((await getEvents(repo, 'ann', url('run=../x'))).status, 400);
});

test('a malformed event is a 400 and is not stored', async () => {
  const repo = memRepo();
  for (const body of [
    undefined,
    { ...heartbeat[0], seq: 0 },
    { ...heartbeat[0], run_id: 'Bad Id' },
    { ...heartbeat[0], type: '' },
    { ...heartbeat[0], data: 'x' },
  ]) {
    assert.equal((await postEvent(repo, 'ann', body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await repo.events('ann'), []);
});

// pick keeps the fields a test looks at, as a response sends them: JSON
// drops the ones left undefined.
function pick(runs: Run[], ...keys: (keyof Run)[]) {
  return JSON.parse(JSON.stringify(runs.map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])))));
}

test('runs fold from events: waiting with its seq, answered, then ended', async () => {
  const repo = memRepo();
  const runs = async (owner = 'ann') => ((await getRuns(repo, owner)).body as { runs: Run[] }).runs;
  const keys = ['run_id', 'recipe', 'task', 'effort', 'status', 'state', 'wait_seq', 'turns'] as const;

  await post(repo, 'ann', heartbeat.slice(0, 7));
  assert.deepEqual(pick(await runs(), ...keys), [
    { run_id: run, recipe: 'heartbeat', task: 'say hello', effort: 'proof', status: 'waiting', state: 'you', wait_seq: 7, turns: 1 },
  ]);
  await post(repo, 'ann', heartbeat.slice(7, 8));
  assert.deepEqual(pick(await runs(), 'status', 'state', 'wait_seq'), [{ status: 'running', state: 'you' }]);
  await post(repo, 'ann', heartbeat.slice(8));
  const [r] = await runs();
  assert.deepEqual(pick([r], 'status', 'state', 'trail', 'started_at', 'updated_at'), [
    {
      status: 'succeeded',
      state: 'done',
      trail: ['beat', 'you', 'done'],
      started_at: '2026-12-11T01:42:31.661093Z',
      updated_at: '2026-12-11T01:42:33.77457Z',
    },
  ]);
  assert.equal(r.turn, undefined);
  assert.equal(r.point, undefined, 'a script turn has no agent');
  assert.deepEqual(await runs('bob'), []);
});

test('a run’s history: each turn with where it ran, how long, and how it ended', () => {
  const h = history(heartbeat as EventRow[])!;
  assert.deepEqual(
    h.steps.map((s) => s.kind),
    ['start', 'enter', 'turn', 'enter', 'wait', 'answer', 'enter', 'end'],
  );
  const turn = h.steps.find((s) => s.kind === 'turn')!;
  assert.ok(turn.kind === 'turn');
  assert.deepEqual(
    { ...turn.turn, tail: turn.turn.tail?.slice(0, 15) },
    {
      turn: 1,
      state: 'beat',
      role: undefined,
      provider: 'shell',
      command: heartbeat[2].data.command,
      started_at: '2026-12-11T01:42:31.661762Z',
      finished_at: '2026-12-11T01:42:31.873475Z',
      status: 'completed',
      outcome: 'ok',
      note: undefined,
      detail: undefined,
      tail: 'heartbeat from ',
      session: undefined,
      url: undefined,
    },
  );
  const answer = h.steps.find((s) => s.kind === 'answer');
  assert.deepEqual(answer, { kind: 'answer', at: '2026-12-11T01:42:33.773874Z', state: 'you', outcome: 'done', note: 'looks alive' });
  assert.equal(history([]), undefined);
});

// agentRun is a run whose agent is mid-turn on a session.
const agentRun: EventRow[] = [
  { run_id: 'r1', seq: 1, type: 'run_started', data: { time: '2026-12-11T10:00:00Z', recipe: 'build-review', task: 'fix it' } },
  { run_id: 'r1', seq: 2, type: 'state_entered', data: { time: '2026-12-11T10:00:01Z', state: 'build' } },
  { run_id: 'r1', seq: 3, type: 'turn_started', data: { time: '2026-12-11T10:00:02Z', turn: 1, state: 'build', role: 'builder', provider: 'jpow' } },
  {
    run_id: 'r1',
    seq: 4,
    type: 'turn_handle',
    data: {
      time: '2026-12-11T10:00:30Z',
      turn: 1,
      session: 's-1',
      handle: { id: 's-1', session: 's-1', url: 'https://internalapps.column.com/home/jpow/sessions/s-1' },
    },
  },
];

test('the agent on a run is the session of its current or last agent turn', () => {
  const h = history(agentRun)!;
  assert.equal(h.run.turn?.status, 'running');
  assert.equal(h.run.point?.session, 's-1');
  assert.equal(h.run.point?.url, 'https://internalapps.column.com/home/jpow/sessions/s-1');
  assert.equal(h.run.effort, '', 'a run without an effort is unfiled');

  const after = history([
    ...agentRun,
    { run_id: 'r1', seq: 5, type: 'turn_finished', data: { time: '2026-12-11T10:05:00Z', turn: 1, result: { status: 'completed', outcome: 'done', fields: { pr: 'https://github.com/o/r/pull/7' }, interventions: ['message: use tabs'] } } },
    { run_id: 'r1', seq: 6, type: 'state_entered', data: { time: '2026-12-11T10:05:01Z', state: 'checks' } },
    { run_id: 'r1', seq: 7, type: 'turn_started', data: { time: '2026-12-11T10:05:02Z', turn: 2, state: 'checks', provider: 'shell', command: 'gh pr checks' } },
  ])!;
  assert.equal(after.run.turn?.command, 'gh pr checks');
  assert.equal(after.run.point?.turn, 1, 'the builder stays the agent while a script runs');
  assert.equal(after.run.point?.status, 'completed');
  assert.equal(after.run.pr, 'https://github.com/o/r/pull/7');
  assert.deepEqual(after.run.point?.interventions, ['message: use tabs']);
});

test('step-ins are answers, stops and session interventions, counted in the state they happened in', () => {
  const ev = (run: string, seq: number, type: string, data: object): EventRow => ({ run_id: run, seq, type, data });
  const events = [
    ...(heartbeat as EventRow[]), // answered in you
    ev('s', 1, 'run_started', { recipe: 'slow' }),
    ev('s', 2, 'state_entered', { state: 'work' }),
    ev('s', 3, 'run_ended', { end: 'cancelled', reason: 'stopped from the factory app' }),
    ev('d', 1, 'run_started', { recipe: 'build-review' }),
    ev('d', 2, 'state_entered', { state: 'cancelled' }),
    ev('d', 3, 'run_ended', { end: 'cancelled' }), // the recipe's own drop: not a stop
    ev('b', 1, 'run_started', { recipe: 'build-review' }),
    ev('b', 2, 'state_entered', { state: 'build' }),
    ev('b', 3, 'turn_finished', { turn: 1, state: 'build', result: { status: 'completed', interventions: ['message: use tabs', 'aborted the turn'] } }),
  ];
  assert.deepEqual(stepIns(events), [
    { run_id: run, recipe: 'heartbeat', state: 'you', kind: 'answer' },
    { run_id: 's', recipe: 'slow', state: 'work', kind: 'stop' },
    { run_id: 'b', recipe: 'build-review', state: 'build', kind: 'session' },
    { run_id: 'b', recipe: 'build-review', state: 'build', kind: 'session' },
  ]);

});

test('recipes are kept per owner, graphs and all', async () => {
  const repo = memRepo();
  assert.equal((await putRecipes(repo, 'ann', recipeFixture)).status, 200);
  assert.deepEqual((await getRecipes(repo, 'ann')).body, recipeFixture);
  assert.deepEqual((await getRecipes(repo, 'bob')).body, { recipes: [] });
  for (const body of [undefined, { recipes: [{ name: 'x' }] }, { recipes: [{ name: 'x', start: 'a', states: [{ name: 'a', kind: 'robot' }] }] }]) {
    assert.equal((await putRecipes(repo, 'ann', body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual((await getRecipes(repo, 'ann')).body, recipeFixture);
});

test('a conductor from before graphs can still post its recipes', async () => {
  const repo = memRepo();
  const legacy = { recipes: [{ name: 'heartbeat', states: ['beat', 'done', 'you'], outcomes: { you: ['again', 'done'] } }] };
  assert.equal((await putRecipes(repo, 'ann', legacy)).status, 200);
  const [r] = await repo.recipes('ann');
  assert.equal(r.start, '');
  const waiting = needsYou(
    [{ ...history(heartbeat.slice(0, 7) as EventRow[])!.run }],
    [r],
    [],
    [],
    new Date('2026-12-11T02:00:00Z'),
  ).waiting;
  assert.deepEqual(waiting[0].outcomes, ['again', 'done'], 'its human states still take answers');
});

test('heartbeats: the latest per source, stamped by the app', async () => {
  const repo = memRepo();
  const now = new Date('2026-12-11T12:00:00Z');
  assert.equal((await putHeartbeat(repo, 'ann', { source: 'tick', duration_ms: 900, interval_s: 600 }, now)).status, 200);
  assert.equal((await putHeartbeat(repo, 'ann', { source: 'tick', duration_ms: 1200, interval_s: 600, error: 'x'.repeat(2000), session: 'cron-abc' }, now)).status, 200);
  assert.equal((await putHeartbeat(repo, 'ann', { source: 'cron', duration_ms: 1, interval_s: 1 })).status, 400);
  const [hb] = await repo.heartbeats('ann');
  assert.equal(hb.duration_ms, 1200);
  assert.equal(hb.error?.length, 1024);
  assert.equal('session' in hb, false, 'a session from an older conductor is dropped');
  assert.equal(hb.at, now);
  assert.deepEqual(await repo.heartbeats('bob'), []);
});

test('health: stale after two intervals, failed when the last tick failed', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const beat = (source: 'tick' | 'watch', minsAgo: number, extra: Partial<Heartbeat> = {}): Heartbeat => ({
    source,
    at: new Date(now.getTime() - minsAgo * 60_000),
    duration_ms: 1000,
    interval_s: source === 'tick' ? 600 : 30,
    error: null,
    ...extra,
  });
  assert.deepEqual(health([], now), { tick: undefined, due: undefined, stale: true, failed: undefined, watching: false });

  const h = health([beat('tick', 3), beat('watch', 0.2)], now);
  assert.equal(h.stale, false);
  assert.equal(h.watching, true);
  assert.equal(h.due?.toISOString(), '2026-12-11T12:07:00.000Z');

  assert.equal(health([beat('tick', 21)], now).stale, true);
  assert.equal(health([beat('tick', 3, { error: 'boom' })], now).failed, 'boom');
  assert.equal(health([beat('tick', 3), beat('watch', 0.1, { error: 'app down' })], now).failed, 'app down');
  assert.equal(health([beat('tick', 3), beat('watch', 5, { error: 'old' })], now).failed, undefined, 'a dead watcher’s error is old news');
});

test('projects: every project gets a lane by name, then other efforts while they have recent tasks, unfiled last; old ended tasks are counted, not shown', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const r = (id: string, effort: string, status: string, updated: string): Run => ({
    run_id: id, name: id, description: id, link: '', recipe: 'heartbeat', task: id, effort, status, state: 'beat',
    started_at: updated, updated_at: updated, turns: 1, trail: ['beat'],
  });
  const old = new Date(now.getTime() - RECENT - 1000).toISOString();
  const project = (id: number, name: string, created: string): Project => ({
    id, name, brief: '', repo: null, created_at: new Date(created), retired_at: null,
  });
  const ls = lanes(
    [
      r('a', '', 'running', '2026-12-11T11:59:00Z'),
      r('b', 'pay', 'succeeded', '2026-12-11T11:00:00Z'),
      r('c', 'pay', 'waiting', '2026-12-11T10:00:00Z'),
      r('d', 'pay', 'succeeded', old),
      r('e', 'old', 'failed', old),
    ],
    [project(1, 'pay', '2026-12-01T00:00:00Z'), project(2, 'zed', '2026-12-11T11:30:00Z')],
    now,
  );
  assert.deepEqual(
    ls.map((l) => [l.effort, l.project?.id, l.runs.map((x) => x.run_id), l.older]),
    [['pay', 1, ['c', 'b'], 1], ['zed', 2, [], 0], ['', undefined, ['a'], 0]],
  );
  assert.equal(lanes([r('d', 'pay', 'succeeded', old)], [], now, true)[0].runs.length, 1);
});

test('needs you: waiting runs with their outcomes, recent failures, refused requests', async () => {
  const now = new Date('2026-12-11T02:00:00Z');
  const waiting = history(heartbeat.slice(0, 7) as EventRow[])!.run;
  const failed: Run = { ...waiting, run_id: 'f', status: 'exhausted', updated_at: '2026-12-11T01:00:00Z' };
  const stale: Run = { ...failed, run_id: 'g', updated_at: '2026-12-01T01:00:00Z' };
  const req = (id: number, error: string | null, applied: string | null, kind: Kind = 'start'): RequestRow => ({
    id, run_id: 'x', kind, data: {}, created_at: now, applied_at: applied ? new Date(applied) : null, error,
  });
  const pending = [{ ...req(9, null, null, 'answer'), run_id: waiting.run_id }];
  const n = needsYou([waiting, failed, stale], fixture, pending, [req(1, 'no recipe "nope"', '2026-12-11T01:30:00Z'), req(2, null, '2026-12-11T01:30:00Z'), req(3, 'old', '2026-12-01T00:00:00Z')], now);
  assert.deepEqual(n.waiting.map((w) => [w.run_id, w.outcomes, w.pending]), [[waiting.run_id, ['again', 'done'], 'answer']]);
  assert.deepEqual(n.ended.map((r) => r.run_id), ['f']);
  assert.deepEqual(n.refused.map((q) => q.id), [1]);
});

test('a project needs a name that can be an effort label, and maybe a repo', async () => {
  assert.deepEqual(projectInput('  Payments v2 ', ' Move ACH to the new ledger '), { name: 'Payments v2', brief: 'Move ACH to the new ledger', repo: null });
  assert.equal((projectInput('x', '', 'https://github.com/column/factory-exp-cyu/') as { repo: string }).repo, 'column/factory-exp-cyu');
  for (const [name, brief, repo] of [['', ''], ['a/b', ''], ['x'.repeat(65), ''], ['ok', 'x'.repeat(1001)], ['ok', '', 'not a repo'], ['ok', '', 'o/' + 'x'.repeat(200)]]) {
    assert.equal(typeof projectInput(name, brief, repo), 'string', name);
  }
  const repo = memRepo();
  assert.equal(await repo.addProject('ann', 'pay', '', null), 1);
  assert.equal(await repo.addProject('ann', 'pay', 'again', null), false, 'names are unique per owner');
  assert.equal(await repo.addProject('bob', 'pay', '', 'column/x'), 2);
  assert.equal(await repo.addProject('ann', 'docs', '', null, { role: 'lead', message: 'hi' }), 3);
  assert.deepEqual(
    (await repo.agents('ann')).map((a) => [a.role, a.project_id]),
    [['lead', 3]],
    'a project and its lead are made together',
  );
});

test('agents: a role from the repo, maybe a project, and one session each', async () => {
  const repo = memRepo();
  await repo.addProject('ann', 'pay', 'Move ACH', 'column/pay');
  const projects = await repo.projects('ann');
  const roles = ['builder', 'lead'];
  assert.deepEqual(agentInput('lead', roles, '1', projects, ' hi '), { role: 'lead', projectId: 1, message: 'hi' });
  assert.deepEqual(agentInput('builder', roles, '', projects, ''), { role: 'builder', projectId: null, message: '' });
  assert.match(agentInput('chief', roles, '', projects, '') as string, /no role chief/);
  assert.match(agentInput('lead', roles, '', projects, '') as string, /pick one/);
  assert.match(agentInput('builder', roles, '9', projects, '') as string, /no such project/);

  const first = await repo.addAgent('ann', 'lead', 1, 'hi');
  const second = await repo.addAgent('ann', 'lead', 1, '');
  await repo.addAgent('ann', 'builder', null, '');
  assert.deepEqual((await repo.pendingRequests('ann')).map((q) => [q.kind, q.data]), [
    ['create_agent', { agent_id: first, message: 'hi' }],
    ['create_agent', { agent_id: second, message: '' }],
    ['create_agent', { agent_id: 3, message: '' }],
  ]);
  assert.equal(leadOf(await repo.agents('ann'), 1)?.id, second, 'the newest lead leads');
  assert.equal(leadOf(await repo.agents('ann'), 2), undefined);

  assert.equal((await postAgentSession(repo, 'ann', String(first), { session_id: 'api-1' })).status, 200);
  assert.equal(leadOf(await repo.agents('ann'), 1)?.id, first, 'a lead with a session beats a newer one still starting');
  assert.equal((await postAgentSession(repo, 'ann', String(first), { session_id: 'api-1' })).status, 200, 'the same session again');
  assert.equal((await postAgentSession(repo, 'ann', String(first), { session_id: 'api-2' })).status, 409);
  assert.equal((await postAgentSession(repo, 'bob', String(first), { session_id: 'api-2' })).status, 404);
  assert.equal((await postAgentSession(repo, 'ann', String(second), { session_id: '../x' })).status, 400);

  const { agents } = (await getAgents(repo, 'ann')).body as { agents: { id: number; session_id: string | null; project?: { name: string; repo: string | null } }[] };
  assert.deepEqual(agents.map((a) => [a.id, a.session_id, a.project?.name, a.project?.repo]), [
    [1, 'api-1', 'pay', 'column/pay'],
    [2, null, 'pay', 'column/pay'],
    [3, null, undefined, undefined],
  ]);
  assert.deepEqual((await getAgents(repo, 'bob')).body, { agents: [] });
});

test('agents go by a name from their role and project until they or the person set one', async () => {
  const repo = memRepo();
  await repo.addProject('ann', 'Pay', 'Move ACH', 'column/pay');
  await repo.addAgent('ann', 'lead', 1, '');
  await repo.addAgent('ann', 'chief_of_staff', null, '');
  const names = async (owner = 'ann') =>
    ((await getAgents(repo, owner)).body as { agents: { name: string }[] }).agents.map((a) => a.name);
  assert.deepEqual(await names(), ['Pay lead', 'Chief of staff']);

  const r = await patchAgent(repo, 'ann', '1', { name: '  ACH   wrangler ' });
  assert.deepEqual(r, { status: 200, body: { ok: true, name: 'ACH wrangler' } });
  assert.deepEqual(await names(), ['ACH wrangler', 'Chief of staff']);
  assert.equal((await patchAgent(repo, 'bob', '1', { name: 'mine' })).status, 404, 'owner-scoped');
  assert.equal((await patchAgent(repo, 'ann', '9', { name: 'x' })).status, 404);
  assert.equal((await patchAgent(repo, 'ann', 'x', { name: 'x' })).status, 400);
  assert.equal((await patchAgent(repo, 'ann', '1', { name: 'x'.repeat(65) })).status, 400);
  assert.equal((await patchAgent(repo, 'ann', '1', { name: 'a\u0007b' })).status, 400);
  assert.equal((await patchAgent(repo, 'ann', '1', {})).status, 400);
  assert.deepEqual((await patchAgent(repo, 'ann', '1', { name: null })).body, { ok: true, name: 'Pay lead' }, 'null goes back to the default');
  assert.deepEqual((await patchAgent(repo, 'ann', '1', { name: ' ' })).body, { ok: true, name: 'Pay lead' });
  assert.equal(agentName({ name: null, role: 'builder', project_id: 1 }, [{ id: 1, name: 'Pay' }]), 'Pay builder');
});

test('the conductor posts the roles with the recipes', async () => {
  const repo = memRepo();
  assert.equal((await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead', 'builder'] })).status, 200);
  assert.deepEqual(await repo.roles('ann'), ['lead', 'builder']);
  assert.equal((await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['../x'] })).status, 400);
  assert.equal((await putRecipes(repo, 'ann', recipeFixture)).status, 200, 'a conductor from before roles');
  assert.deepEqual(await repo.roles('ann'), []);
});

test('session links must point at Home', () => {
  assert.equal(homeSession('cron-4c99'), 'https://internalapps.column.com/home/jpow/sessions/cron-4c99');
  assert.equal(homeSession('a b'), undefined);
  assert.equal(homeSession('..'), undefined);
  assert.equal(homeSession(null), undefined);
  assert.equal(homeUrl('https://internalapps.column.com/home/jpow/sessions/cron-4c99'), 'https://internalapps.column.com/home/jpow/sessions/cron-4c99');
  for (const bad of ['javascript:alert(1)', 'https://internalapps.column.com.evil.io/home/jpow/sessions/x', 'https://internalapps.column.com/home/jpow/sessions/x/../../y', 'https://internalapps.column.com/home/jpow/sessions/..\\..\\x', 'https://internalapps.column.com/home/jpow/sessions/..', 'https://internalapps.column.com/home/jpow/sessions/%E0', null, undefined]) {
    assert.equal(homeUrl(bad), undefined, String(bad));
  }
});

test('durations read briefly', () => {
  assert.deepEqual([span(4_000), span(185_000), span(80 * 60_000), span(26 * 3600_000), span(72 * 3600_000)], ['4s', '3m', '1h 20m', '26h', '3d']);
});

test('the conductor reads pending requests and marks them applied, its own only', async () => {
  const repo = memRepo();
  await repo.addRequest('ann', 'start', 'r1', { recipe: 'heartbeat', task: 't' });
  await repo.addRequest('ann', 'stop', 'r0', {});
  await repo.addRequest('bob', 'start', 'r2', { recipe: 'heartbeat', task: 't' });

  const pending = async () => ((await getRequests(repo, 'ann', url('pending=1'))).body as { requests: RequestRow[] }).requests;
  assert.deepEqual((await pending()).map((q) => q.id), [1, 2]);

  assert.equal((await postApplied(repo, 'ann', '1', { error: '' })).status, 200);
  assert.equal((await postApplied(repo, 'ann', '2', { error: 'the run never waited on a person' })).status, 200);
  assert.equal((await postApplied(repo, 'ann', '3', {})).status, 404);
  assert.equal((await postApplied(repo, 'ann', 'x', {})).status, 400);
  assert.equal((await postApplied(repo, 'ann', '1', { error: 7 })).status, 400);

  assert.deepEqual(await pending(), []);
  const all = ((await getRequests(repo, 'ann', url(''))).body as { requests: RequestRow[] }).requests;
  assert.deepEqual(all.map((q) => [q.id, q.error]), [[2, 'the run never waited on a person'], [1, null]]);
  assert.equal((await repo.pendingRequests('bob')).length, 1);
});

test('run ids look like the conductor’s', () => {
  const id = newRunId(new Date('2026-12-11T01:42:31.661Z'));
  assert.match(id, /^20261211-014231-[0-9a-f]{6}$/);
  assert.match(id, runIdPattern);
});

test('only GitHub PR links become links', () => {
  assert.equal(prUrl('https://github.com/column/x/pull/12'), 'https://github.com/column/x/pull/12');
  assert.equal(prUrl('javascript:alert(1)'), undefined);
  assert.equal(prUrl('https://github.com.evil.io/a/b/pull/1'), undefined);
  assert.equal(prUrl('12'), undefined);
});

test('the schema endpoint says which migration the database has, for holding back an app that needs a newer one', async () => {
  const res = await getSchema(memRepo());
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { latest: 1797014694779 });
});

test('a lead answers a waiting task through the API, and the first answer wins', async () => {
  const repo = memRepo();
  await post(repo, 'ann', heartbeat.slice(0, 7)); // waiting in you, at seq 7
  await repo.putRecipes('ann', fixture, []);
  const answer = { kind: 'answer', run_id: run, wait_seq: 7, outcome: 'done', note: 'the brief covers it', by: 'lead' };
  assert.equal((await postRequest(repo, 'ann', { ...answer, outcome: 'ship' })).status, 400, 'an outcome the step takes');
  assert.equal((await postRequest(repo, 'ann', { ...answer, wait_seq: 6 })).status, 409, 'the wait the task is in now');
  assert.equal((await postRequest(repo, 'ann', { ...answer, by: 'bob' })).status, 400);
  assert.equal((await postRequest(repo, 'bob', answer)).status, 404, 'only the owner\'s tasks');
  assert.equal((await postRequest(repo, 'ann', answer)).status, 202);
  assert.equal((await postRequest(repo, 'ann', { ...answer, outcome: 'again', by: undefined })).status, 409, 'one answer at a time');
  const [q] = await repo.pendingRequests('ann');
  assert.deepEqual([q.kind, q.run_id, q.data], ['answer', run, { outcome: 'done', note: 'the brief covers it', wait_seq: 7, by: 'lead' }]);
});

test('asks: asked once per wait, "with lead" until the lead answers or leaves it', async () => {
  const repo = memRepo();
  await post(repo, 'ann', heartbeat.slice(0, 7));
  await repo.putRecipes('ann', fixture, []);
  const ask = { run_id: run, wait_seq: 7, agent_id: 1 };
  assert.equal((await putAsk(repo, 'ann', ask)).status, 200);
  assert.equal((await putAsk(repo, 'ann', { ...ask, agent_id: 2 })).status, 200, 'asking again changes nothing');
  assert.equal((await putAsk(repo, 'ann', { ...ask, wait_seq: 0 })).status, 400);
  const asks = ((await getAsks(repo, 'ann')).body as { asks: Ask[] }).asks;
  assert.deepEqual(asks.map((a) => [a.run_id, a.wait_seq, a.agent_id]), [[run, 7, 1]]);

  const runs = deriveRuns((await repo.events('ann')) as EventRow[]);
  const waiting = (a: Ask[]) => needsYou(runs, fixture, [], [], new Date(), a).waiting[0];
  assert.equal(waiting(asks).lead, 'asked');
  assert.equal(waiting([]).lead, undefined);

  assert.equal((await postLeave(repo, 'ann', { run_id: run, wait_seq: 7, why: '' })).status, 400, 'a why is required');
  assert.equal((await postLeave(repo, 'ann', { run_id: run, wait_seq: 8, why: 'x' })).status, 404);
  assert.equal((await postLeave(repo, 'ann', { run_id: run, wait_seq: 7, why: 'It changes the scope.' })).status, 200);
  const left = waiting(await repo.asks('ann'));
  assert.deepEqual([left.lead, left.why], ['left', 'It changes the scope.']);
});

test('a lead\'s answer is not a step-in, and the history says who answered', () => {
  const events = [...(heartbeat.slice(0, 7) as EventRow[]), { run_id: run, seq: 8, type: 'answer', data: { state: 'you', outcome: 'done', by: 'lead' } }];
  assert.deepEqual(stepIns(events), []);
  const a = history(events)!.steps.find((s) => s.kind === 'answer');
  assert.equal(a?.kind === 'answer' && a.by, 'lead');
});

test('telling the lead a task ended neither reopens it nor adds a step', () => {
  const ended = [...(heartbeat as EventRow[])];
  const last = ended.at(-1)!;
  const told = { run_id: run, seq: last.seq + 1, type: 'lead_told', data: { time: '2099-01-01T00:00:00Z', outcome: 'told', session: 's' } };
  const before = history(ended)!;
  const after = history([...ended, told])!;
  assert.deepEqual(after, before);
  assert.deepEqual(deriveRuns([...ended, told]), deriveRuns(ended));
});

test('a lead starts a task in its project through the API', async () => {
  const repo = memRepo();
  await repo.putRecipes('ann', fixture, []);
  await repo.addProject('ann', 'docs', '', 'column/factory-exp-cyu');
  const start = { kind: 'start', recipe: 'heartbeat', task: ' say hello ', project: 'docs', by: 'lead' };
  assert.equal((await postRequest(repo, 'ann', { ...start, recipe: 'nope' })).status, 400);
  assert.equal((await postRequest(repo, 'ann', { ...start, project: 'nope' })).status, 400);
  assert.equal((await postRequest(repo, 'ann', { ...start, task: ' ' })).status, 400);
  const r = await postRequest(repo, 'ann', start);
  assert.equal(r.status, 202);
  const { run_id } = r.body as { run_id: string };
  const [q] = await repo.pendingRequests('ann');
  assert.deepEqual([q.kind, q.run_id, q.data], ['start', run_id, { recipe: 'heartbeat', task: 'say hello', name: 'say-hello', effort: 'docs', repo: 'column/factory-exp-cyu', by: 'lead' }]);
});

test('a start may name its own repo and base, in the column org only', async () => {
  const repo = memRepo();
  await repo.putRecipes('ann', fixture, []);
  await repo.addProject('ann', 'docs', '', 'column/factory-exp-cyu');
  const start = { kind: 'start', recipe: 'heartbeat', task: 'x', project: 'docs', by: 'lead' };
  const data = async (body: object) => {
    const r = await postRequest(repo, 'ann', { ...start, ...body });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const { run_id } = r.body as { run_id: string };
    return (await repo.pendingRequests('ann')).find((q) => q.run_id === run_id)!.data as Record<string, string>;
  };

  // Another repo and base, stored on the request; a GitHub URL is trimmed.
  const other = await data({ repo: 'column/column', base: 'release/2026-12' });
  assert.deepEqual([other.repo, other.base, other.effort], ['column/column', 'release/2026-12', 'docs']);
  assert.equal((await data({ repo: ' https://github.com/column/factory-exp-base/ ' })).repo, 'column/factory-exp-base');
  // Without them, the project's repo and its default branch.
  const plain = await data({});
  assert.deepEqual([plain.repo, plain.base], ['column/factory-exp-cyu', undefined]);
  assert.deepEqual([(await data({ base: 'dev' })).repo, (await data({ base: 'feature/x.y_1' })).base], ['column/factory-exp-cyu', 'feature/x.y_1']);
  // Without a project, only the repo named.
  const bare = await data({ project: undefined, repo: 'Column/column' });
  assert.deepEqual([bare.repo, bare.effort], ['Column/column', '']);

  const refused = async (body: object, want: RegExp) => {
    const r = await postRequest(repo, 'ann', { ...start, ...body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(JSON.stringify(r.body), want);
  };
  await refused({ repo: 'someone/column' }, /only work in a repo in the column org/);
  await refused({ repo: 'column' }, /owner\/name/);
  await refused({ repo: 'column/a/b' }, /owner\/name/);
  for (const r of ['https://github.com/', '/']) await refused({ repo: r }, /owner\/name/); // not the project's repo, nor none
  for (const base of ['-x', 'main..evil', 'a b', '../main', 'main/', 'main.', 'a//b', 'a/.b', 'x.lock', 'x.lock/y']) await refused({ base }, /a base is a branch name/);
  await refused({ project: undefined, base: 'main' }, /a base needs a repo/);
  // A project outside the org can't start tasks in its own repo either.
  await repo.addProject('ann', 'elsewhere', '', 'someone/thing');
  await refused({ project: 'elsewhere' }, /only work in a repo in the column org/);
  assert.equal((await postRequest(repo, 'ann', { ...start, project: 'elsewhere', repo: 'column/column' })).status, 202);

  // A name, a repo and a base together; the name is still unique in the
  // project, and a retired project still takes no task, whatever its repo.
  const named = await postRequest(repo, 'ann', { ...start, name: 'any-repo', repo: 'column/column', base: 'dev' });
  assert.equal(named.status, 202);
  assert.deepEqual([(named.body as { name: string }).name, (await data({ name: 'any-repo-2', repo: 'column/column' })).name], ['any-repo', 'any-repo-2']);
  assert.equal((await postRequest(repo, 'ann', { ...start, name: 'any-repo', repo: 'column/column' })).status, 409);
  await repo.retireProject('ann', (await repo.projects('ann')).find((x) => x.name === 'docs')!.id, new Date());
  assert.equal((await postRequest(repo, 'ann', { ...start, repo: 'column/column', base: 'dev' })).status, 409);
});

test('the notebook: named documents under a scope, written by name or id, each version kept', async () => {
  const repo = memRepo();
  await repo.addProject('ann', 'Pay', 'Move ACH', null);
  await repo.addAgent('ann', 'lead', 1, '');
  const url = (q = '') => new URL(`http://x/api/notebook${q}`);
  const put = (body: unknown, owner = 'ann') => putNote(repo, owner, body);

  assert.deepEqual((await put({ scope: 'project:Pay', name: ' decisions ', body: '# Decisions\n- use the new ledger', by: 1 })).body, { ok: true, id: 1, version: 1 });
  assert.deepEqual((await put({ scope: 'project:1', name: 'decisions', body: '# Decisions\n- ledger v2', base_version: 1, by: 1 })).body, { ok: true, id: 1, version: 2 }, 'the same document, by the project\'s id');
  assert.equal((await put({ id: 1, body: 'stale', base_version: 1 })).status, 409, 'written on top of another write');
  assert.deepEqual((await put({ scope: 'agent:1', name: 'state', body: { open: ['pr 12'] } })).body, { ok: true, id: 2, version: 1 }, 'JSON as JSON');
  assert.equal((await put({ scope: 'factory', name: 'people/ben', format: 'json', body: '{"likes": "short PRs"}' })).status, 200);

  assert.equal((await put({ scope: 'project:9', name: 'x', body: '' })).status, 400);
  assert.equal((await put({ scope: 'agent:2', name: 'x', body: '' })).status, 400);
  assert.equal((await put({ scope: 'team', name: 'x', body: '' })).status, 400);
  assert.equal((await put({ scope: 'factory', name: '', body: '' })).status, 400);
  assert.equal((await put({ scope: 'factory', name: 'a\nb', body: '' })).status, 400);
  assert.equal((await put({ scope: 'factory', name: 'x', format: 'json', body: '{nope' })).status, 400);
  assert.equal((await put({ scope: 'factory', name: 'x', body: 'x'.repeat(600 * 1024) })).status, 400);
  assert.equal((await put({ scope: 'factory', body: '' })).status, 400, 'a write names a document');
  assert.equal((await put({ id: 99, body: '' })).status, 404);
  assert.equal((await put({ scope: 'project:1', name: 'decisions', body: 'mine' }, 'bob')).status, 400, "bob has no project 1");

  const list = (await getNotes(repo, 'ann', url('?scope=project:Pay'))).body as { scope: string; notes: { name: string; version: number; updated_by: string; size: number }[] };
  assert.equal(list.scope, 'project:1');
  assert.deepEqual(list.notes.map((n) => [n.name, n.version, n.updated_by]), [['decisions', 2, 'agent:1']]);
  assert.equal(((await getNotes(repo, 'ann', url())).body as { notes: unknown[] }).notes.length, 3, 'every scope');
  assert.deepEqual((await getNotes(repo, 'bob', url())).body, { notes: [] });

  const doc = (await getNote(repo, 'ann', '2', url())).body as Note;
  assert.equal(doc.format, 'json');
  assert.deepEqual(JSON.parse(doc.body), { open: ['pr 12'] });
  assert.equal((await getNote(repo, 'bob', '2', url())).status, 404);

  assert.equal((await patchNote(repo, 'ann', '1', { name: 'decisions/2026', by: 1 })).status, 200);
  await put({ scope: 'project:1', name: 'notes', body: '' });
  assert.equal((await patchNote(repo, 'ann', '4', { name: 'decisions/2026' })).status, 409);
  assert.equal((await patchNote(repo, 'bob', '1', { name: 'mine' })).status, 404);

  assert.equal((await put({ scope: 'project:1', name: 'notes', body: 'x', base_version: 0 })).status, 409, 'base_version 0 only makes a document');
  assert.equal((await put({ scope: 'project:1', name: 'fresh', body: 'x', base_version: 0 })).status, 200);
  assert.equal((await put({ scope: 'factory', name: 'x', body: '', by: 7 })).status, 400, 'by names one of your agents');
  assert.equal((await patchNote(repo, 'ann', '1', { name: 'd', base_version: 1 })).status, 409, 'renamed on top of another write');
  assert.equal((await deleteNote(repo, 'ann', '1', url('?base_version=1'))).status, 409);
  assert.equal((await deleteNote(repo, 'ann', '1', url('?by=1&base_version=3'))).status, 200);
  assert.equal((await getNote(repo, 'ann', '1', url())).status, 404);
  const history = (await getNoteHistory(repo, 'ann', '1')).body as { versions: NoteVersion[] };
  assert.deepEqual(history.versions.map((v) => [v.version, v.action, v.name, v.by]), [
    [4, 'delete', 'decisions/2026', 'agent:1'],
    [3, 'rename', 'decisions/2026', 'agent:1'],
    [2, 'write', 'decisions', 'agent:1'],
    [1, 'write', 'decisions', 'agent:1'],
  ]);
  assert.equal(((await getNote(repo, 'ann', '1', url('?version=1'))).body as { body: string }).body, '# Decisions\n- use the new ledger');
  assert.equal((await getNoteHistory(repo, 'bob', '1')).status, 404);
  assert.equal((await deleteNote(repo, 'ann', '1', url())).status, 404);
});

test('the chief of staff makes a project with its lead, and there is one chief however often it is asked for', async () => {
  const repo = memRepo();
  assert.equal((await postProject(repo, 'ann', { name: 'Pay', brief: 'Move ACH' })).status, 400, 'no lead role yet');
  await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead', CHIEF] });
  const r = await postProject(repo, 'ann', { name: 'Pay', brief: 'Move ACH', repo: 'column/pay', message: 'Ship returns' });
  assert.deepEqual(r, { status: 201, body: { ok: true, id: 1, lead_agent_id: 1 } });
  assert.deepEqual((await repo.pendingRequests('ann')).map((q) => q.data), [{ agent_id: 1, message: 'Ship returns' }]);
  assert.equal((await postProject(repo, 'ann', { name: 'Pay', brief: '' })).status, 409);
  assert.equal((await postProject(repo, 'ann', { name: '../x', brief: '' })).status, 400);
  const { projects } = (await getProjects(repo, 'ann')).body as { projects: { name: string; lead?: { id: number; name: string } }[] };
  assert.deepEqual(projects.map((p) => [p.name, p.lead?.id, p.lead?.name]), [['Pay', 1, 'Pay lead']]);
  assert.deepEqual((await getProjects(repo, 'bob')).body, { projects: [] });

  const chief = await repo.ensureAgent('ann', CHIEF, 'hello');
  assert.equal(await repo.ensureAgent('ann', CHIEF, 'hello'), chief);
  assert.equal((await repo.agents('ann')).filter((a) => a.role === CHIEF).length, 1);
});

test('the tree: chief at the root, projects with leads, tasks with their agent and step, dots that bubble up', async () => {
  const repo = memRepo();
  await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead', CHIEF] });
  await postProject(repo, 'ann', { name: 'Pay', brief: 'Move ACH' });
  await postProject(repo, 'ann', { name: 'Quiet', brief: '' });
  await repo.ensureAgent('ann', CHIEF, '');
  const t0 = Date.parse('2026-12-11T10:00:00Z');
  const at = (m: number) => new Date(t0 + m * 60_000).toISOString();
  const add = (run: string, seq: number, type: string, data: Record<string, unknown>) =>
    repo.addEvent('ann', { run_id: run, seq, type, data: { seq, type, time: at(seq), ...data } });
  // A task waiting on the person, one running with a builder on it, and
  // one that failed, all in Pay.
  await add('r-wait', 1, 'run_started', { recipe: 'heartbeat', task: 'Say hi', effort: 'Pay' });
  await add('r-wait', 2, 'state_entered', { state: 'you' });
  await add('r-wait', 3, 'waiting', { state: 'you', reason: 'is it alive?' });
  await add('r-run', 1, 'run_started', { recipe: 'build-review', task: 'Fix R10s', effort: 'Pay' });
  await add('r-run', 2, 'state_entered', { state: 'build' });
  await add('r-run', 3, 'turn_started', { turn: 1, state: 'build', role: 'builder', provider: 'jpow' });
  await add('r-run', 4, 'turn_handle', { turn: 1, handle: { session: 's-1', url: 'https://internalapps.column.com/home/jpow/sessions/s-1' } });
  await add('r-bad', 1, 'run_started', { recipe: 'heartbeat', task: 'Broke', effort: 'Pay' });
  await add('r-bad', 2, 'run_ended', { end: 'failed', reason: 'boom' });
  const now = new Date(t0 + 30 * 60_000);
  const get = async () => (await getTree(repo, 'ann', now)).body as Tree;

  let t = await get();
  assert.deepEqual(t.chief && [t.chief.id, t.chief.name], [3, 'Chief of staff']);
  assert.deepEqual(t.projects.map((p) => [p.effort, p.lead?.name, p.dot]), [['Pay', 'Pay lead', 'you'], ['Quiet', 'Quiet lead', undefined]]);
  assert.equal(t.dot, 'you', 'a waiting task marks its project and the root');
  const pay = t.projects[0];
  assert.deepEqual(pay.tasks.map((x) => [x.run_id, x.dot]), [['r-run', 'working'], ['r-wait', 'you'], ['r-bad', 'failed']], 'active first, newest first');
  const running = pay.tasks.find((x) => x.run_id === 'r-run')!;
  assert.deepEqual(running.agent && [running.agent.role, running.agent.state, running.agent.status], ['builder', 'build', 'running']);
  assert.equal(pay.tasks.find((x) => x.run_id === 'r-bad')!.agent, undefined, 'an ended task has no agent on it');

  // Asked of the lead, the wait stops needing the person: failed is next.
  await repo.addAsk('ann', 'r-wait', 3, 1);
  t = await get();
  assert.equal(t.projects[0].tasks.find((x) => x.run_id === 'r-wait')!.dot, 'lead');
  assert.equal(t.dot, 'failed');
  assert.deepEqual(tree([], [], [], [], [], [], [], now), { chief: undefined, projects: [], status: undefined, dot: undefined });
});

test('the tree shows Unfiled only while it has live tasks, and only those; a retired project never lands there', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const r = (id: string, effort: string, status: string): Run => ({
    run_id: id, name: id, description: id, link: '', recipe: 'heartbeat', task: id, effort, status, state: 'beat',
    started_at: '2026-12-11T11:00:00Z', updated_at: '2026-12-11T11:59:00Z', turns: 1, trail: ['beat'],
  });
  const project = (id: number, name: string, retired: boolean): Project => ({
    id, name, brief: '', repo: null, created_at: new Date('2026-12-01T00:00:00Z'), retired_at: retired ? now : null,
  });
  const lanesOf = (runs: Run[], all: Project[] = []) => {
    const u = unretired(all, runs);
    return tree(u.runs, u.projects, [], [], [], [], [], now).projects.map((p) => [p.effort, p.tasks.map((t) => t.run_id), p.older]);
  };
  assert.deepEqual(lanesOf([r('a', '', 'succeeded'), r('b', '', 'failed')]), [], 'only ended unfiled tasks: no Unfiled lane');
  assert.deepEqual(lanesOf([r('a', '', 'running'), r('b', '', 'succeeded')]), [['', ['a'], 0]], 'just the running one');
  const all = [project(1, 'pay', false), project(2, 'old', true)];
  assert.deepEqual(
    lanesOf([r('a', 'old', 'running'), r('b', 'old', 'succeeded'), r('c', '2', 'waiting'), r('d', 'pay', 'succeeded')], all),
    [['pay', ['d'], 0]],
    "a retired project's tasks, by name or id, show nowhere, Unfiled included",
  );
});

test('foldTasks: waiting then running, newest first; finished apart, newest first', () => {
  const task = (run_id: string, status: string, updated_at: string): TreeTask =>
    ({ run_id, name: run_id, description: '', link: '', task: '', status, state: '', updated_at });
  const tasks = [
    task('ok-old', 'succeeded', '2026-01-01T00:00:00Z'),
    task('run-old', 'running', '2026-01-02T00:00:00Z'),
    task('wait-old', 'waiting', '2026-01-01T00:00:00Z'),
    task('bad', 'failed', '2026-01-05T00:00:00Z'),
    task('run-new', 'running', '2026-01-06T00:00:00Z'),
    task('wait-new', 'waiting', '2026-01-03T00:00:00Z'),
    task('gone', 'cancelled', '2026-01-04T00:00:00Z'),
  ];
  const { live, done } = foldTasks(tasks);
  assert.deepEqual(live.map((t) => t.run_id), ['wait-new', 'wait-old', 'run-new', 'run-old']);
  assert.deepEqual(done.map((t) => t.run_id), ['bad', 'gone', 'ok-old']);
  assert.deepEqual(foldTasks(tasks.filter((t) => t.status === 'succeeded')).live, [], 'only finished: nothing live');
});

test('briefs: labelled lines, and a one-line status that leads with what the person is needed for', () => {
  const body = '# Brief\n- **Goal:** ACH returns on the new ledger\nNow: backfilling October\nDecided: keep the old table until Q1, because finance reads it\nNeeds you: nothing\nNext: open the PR';
  assert.deepEqual(parseBrief(body).map((l) => l.label), ['Goal', 'Now', 'Decided', 'Needs you', 'Next']);
  assert.deepEqual(briefStatus(body), { text: 'backfilling October', you: false });
  assert.deepEqual(briefStatus(body.replace('Needs you: nothing', 'Needs you: a yes on dropping R10s')), { text: 'a yes on dropping R10s', you: true });
  for (const none of ['none', 'Nothing.', '-', 'n/a', 'nothing right now']) {
    assert.equal(briefStatus(`Now: x\nNeeds you: ${none}`)?.you, false, none);
  }
  assert.equal(briefStatus('Now: x\nNeeds you: **nothing**')?.you, false, 'emphasis on the value');
  assert.equal(briefStatus('Now: x\n**Needs you: nothing**')?.you, false, 'emphasis on the line');
  assert.equal(briefStatus('Now: x\nNeeds you: `none`')?.you, false);
  assert.deepEqual(briefStatus('Needs you: nothing\nNeeds you: a call on Ops'), { text: 'a call on Ops', you: true }, 'any of several lines');
  assert.deepEqual(briefStatus('just a line'), { text: 'just a line', you: false });
  assert.equal(briefStatus(''), undefined);
});

test('the tree shows each brief in a line, and a brief that needs the person marks its node', async () => {
  const repo = memRepo();
  await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead', CHIEF] });
  await postProject(repo, 'ann', { name: 'Pay', brief: '' });
  await postProject(repo, 'ann', { name: 'Ops', brief: '' });
  await repo.ensureAgent('ann', CHIEF, '');
  await putNote(repo, 'ann', { scope: 'factory', name: 'brief', body: 'Moving: Pay backfill\nStuck: nothing' });
  await putNote(repo, 'ann', { scope: 'project:1', name: 'brief', body: 'Now: backfill\nNeeds you: none' });
  await putNote(repo, 'ann', { scope: 'agent:2', name: 'brief', body: 'Now: waiting\nNeeds you: the Ops repo name' });
  await putNote(repo, 'ann', { scope: 'agent:3', name: 'brief', body: 'Now: watching two leads' });
  const t = (await getTree(repo, 'ann')).body as Tree;
  assert.deepEqual(t.status, { text: 'Pay backfill', you: false });
  await putNote(repo, 'ann', { scope: 'agent:3', name: 'brief', body: 'Now: x\nNeeds you: pick Ops or Pay first' });
  assert.deepEqual(((await getTree(repo, 'ann')).body as Tree).status, { text: 'pick Ops or Pay first', you: true }, 'the line says why the root is marked');
  await putNote(repo, 'ann', { scope: 'agent:3', name: 'brief', body: 'Now: watching two leads' });
  assert.deepEqual(t.chief?.status, { text: 'watching two leads', you: false });
  const [ops, pay] = t.projects;
  assert.deepEqual([pay.status?.text, pay.dot], ['backfill', undefined]);
  assert.deepEqual([ops.status, ops.dot], [{ text: 'the Ops repo name', you: true }, 'you'], 'no project brief: its lead\'s, and it needs you');
  assert.equal(t.dot, 'you');
});

test("an agent's activity: tasks it started, questions it answered or left, and its notebook writes, newest first", async () => {
  const repo = memRepo();
  await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead'] });
  await postProject(repo, 'ann', { name: 'Pay', brief: '' });
  const [lead] = await repo.agents('ann');
  const started = await postRequest(repo, 'ann', { kind: 'start', recipe: 'heartbeat', task: 'Say hi', project: 'Pay', by: 'lead' });
  const run_id = (started.body as { run_id: string }).run_id;
  await postRequest(repo, 'ann', { kind: 'start', recipe: 'heartbeat', task: 'Mine', project: 'Pay' }); // the person's own
  const add = (seq: number, type: string, data: Record<string, unknown>) => repo.addEvent('ann', { run_id, seq, type, data: { seq, type, time: new Date(Date.now() + seq * 1000).toISOString(), ...data } });
  await add(1, 'run_started', { recipe: 'heartbeat', task: 'Say hi', effort: 'Pay' });
  await add(2, 'waiting', { state: 'you' });
  await add(3, 'answer', { state: 'you', outcome: 'done', note: 'looks alive', by: 'lead' });
  await add(4, 'waiting', { state: 'you' });
  await add(5, 'answer', { state: 'you', outcome: 'later', by: 'lead' }); // another wait's
  await repo.addAsk('ann', run_id, 2, lead.id);
  await putNote(repo, 'ann', { scope: 'project:1', name: 'brief', body: 'Now: x', by: lead.id });
  const events = await repo.events('ann');
  const items = activity(lead, await repo.agents('ann'), await repo.projects('ann'), deriveRuns(events), await repo.leadStarts('ann', 'Pay'), await repo.asks('ann'), await repo.eventsOf('ann', [run_id], ['waiting', 'answer']), await repo.writesBy('ann', `agent:${lead.id}`, 50));
  assert.deepEqual(items.map((i) => i.kind).sort(), ['asked', 'started', 'wrote']);
  const asked = items.find((i) => i.kind === 'asked');
  assert.deepEqual(asked?.kind === 'asked' && asked.answered, { outcome: 'done', note: 'looks alive' });
  const s = items.find((i) => i.kind === 'started');
  assert.equal(s?.kind === 'started' && s.run?.task, 'Say hi');
  assert.equal(items.filter((i) => i.kind === 'started').length, 1, "the person's start isn't the lead's");
});

test('interventions: answers, interrupts, hand fixes, closed PRs, failures and stalls, since a time, the owner\'s only', async () => {
  const repo = memRepo();
  const now = new Date('2026-12-11T12:00:00Z');
  const pr = 'https://github.com/column/factory-exp-cyu/pull/7';
  const t = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  const ev = (run: string, seq: number, type: string, data: object): EventRow => ({ run_id: run, seq, type, data: { seq, type, ...data } });
  const started = (run: string, h: number, effort = 'payments') => [
    ev(run, 1, 'run_started', { time: t(h), recipe: 'build-review', task: 'x', effort }),
    ev(run, 2, 'state_entered', { time: t(h), state: 'build' }),
  ];
  await post(repo, 'ann', [
    // Answered by the person, then by a lead (not an intervention), then
    // stopped.
    ...started('a', 10),
    ev('a', 3, 'state_entered', { time: t(9), state: 'you' }),
    ev('a', 4, 'waiting', { time: t(9), state: 'you' }),
    ev('a', 5, 'answer', { time: t(8), state: 'you', outcome: 'go', note: 'try\nagain' }),
    ev('a', 6, 'waiting', { time: t(7), state: 'you' }),
    ev('a', 7, 'answer', { time: t(6), state: 'you', outcome: 'go', by: 'lead' }),
    ev('a', 8, 'run_ended', { time: t(5), end: 'cancelled', reason: 'stopped from the factory app: wrong repo' }),
    // A builder's PR with a hand fix in its session and on its branch,
    // closed unmerged. An old answer falls before since.
    ...started('b', 30, ''),
    ev('b', 3, 'waiting', { time: t(29), state: 'build' }),
    ev('b', 4, 'answer', { time: t(28), state: 'build', outcome: 'go' }),
    ev('b', 5, 'turn_finished', { time: t(4), turn: 1, state: 'build', result: { status: 'completed', fields: { pr }, interventions: ['message: use tabs', 'aborted the turn'] } }),
    ev('b', 6, 'run_ended', { time: t(4), end: 'succeeded' }),
    ev('b', 7, 'intervention', { time: t(3), kind: 'hand_fix', sha: 'abc1234', pr, detail: 'abc1234 by cyu: fix typo' }),
    ev('b', 8, 'intervention', { time: t(2), kind: 'closed_pr', pr, detail: 'closed without merging' }),
    // Failed, and out of turns.
    ...started('c', 3),
    ev('c', 3, 'run_ended', { time: t(1), end: 'failed', reason: 'build: error: boom' }),
    ...started('d', 3),
    ev('d', 3, 'run_ended', { time: t(1.5), end: 'exhausted', reason: "the run's max_turns of 20 is spent" }),
    // Stalled: waiting for two days; succeeded four days ago with its PR open.
    ...started('e', 48),
    ev('e', 3, 'waiting', { time: t(48), state: 'build' }),
    ...started('f', 100),
    ev('f', 3, 'turn_finished', { time: t(100), turn: 1, state: 'build', result: { status: 'completed', fields: { pr } } }),
    ev('f', 4, 'run_ended', { time: t(100), end: 'succeeded' }),
    // Not stalled: one merged, one quiet for less than a day, one succeeded
    // a day ago.
    ...started('g', 100),
    ev('g', 3, 'turn_finished', { time: t(96), turn: 1, state: 'build', result: { status: 'completed', fields: { pr } } }),
    ev('g', 4, 'run_ended', { time: t(96), end: 'succeeded' }),
    ev('g', 5, 'pr_merged', { time: t(0.5), pr }),
    ...started('h', 23),
    ...started('i', 30),
    ev('i', 3, 'turn_finished', { time: t(24), turn: 1, state: 'build', result: { status: 'completed', fields: { pr } } }),
    ev('i', 4, 'run_ended', { time: t(24), end: 'succeeded' }),
  ]);
  await post(repo, 'bob', [...started('z', 2), ev('z', 3, 'answer', { time: t(1), outcome: 'go' })]);

  const get = async (q = '', owner = 'ann') => {
    const r = await getInterventions(repo, owner, url(q), now);
    assert.equal(r.status, 200);
    return r.body as { since: string; interventions: Intervention[]; merged_prs: number };
  };
  const got = await get();
  assert.equal(got.since, t(24));
  assert.equal(got.merged_prs, 1);
  assert.deepEqual(
    got.interventions.map((i) => [i.kind, i.run_id, i.at]),
    [
      ['stalled', 'f', t(28)], // 100h ago + 3 days
      ['stalled', 'e', t(24)], // 48h ago + a day
      ['answer', 'a', t(8)],
      ['interrupt', 'a', t(5)],
      ['interrupt', 'b', t(4)],
      ['hand_fix', 'b', t(3)],
      ['closed_pr', 'b', t(2)],
      ['failed', 'd', t(1.5)],
      ['failed', 'c', t(1)],
    ],
  );
  const one = (kind: string, run: string) => got.interventions.find((i) => i.kind === kind && i.run_id === run)!;
  assert.deepEqual(one('answer', 'a'), { kind: 'answer', run_id: 'a', project: 'payments', at: t(8), pr: null, detail: 'answered you with go: try again' });
  assert.equal(one('interrupt', 'a').detail, 'stopped from the factory app: wrong repo');
  assert.deepEqual(one('interrupt', 'b'), { kind: 'interrupt', run_id: 'b', project: null, at: t(4), pr, detail: 'in turn 1 (build): message: use tabs (+1 more)' });
  assert.equal(one('hand_fix', 'b').detail, 'abc1234 by cyu: fix typo');
  assert.equal(one('failed', 'd').detail, "exhausted: the run's max_turns of 20 is spent");
  assert.equal(one('stalled', 'f').pr, pr);

  // since narrows the window, but a stall is listed while it lasts.
  assert.deepEqual(
    (await get(`since=${encodeURIComponent(t(2.5))}`)).interventions.map((i) => i.kind),
    ['stalled', 'stalled', 'closed_pr', 'failed', 'failed'],
  );
  assert.equal((await get(`since=${encodeURIComponent(t(40))}`)).interventions.filter((i) => i.kind === 'answer').length, 2);
  for (const since of ['yesterday', '2026-12-10T12:00:00', '2026-12-10']) {
    assert.equal((await getInterventions(repo, 'ann', url(`since=${since}`), now)).status, 400, since);
  }
  assert.deepEqual((await get('', 'bob')).interventions.map((i) => [i.kind, i.run_id]), [['answer', 'z']]);
  assert.deepEqual(await get('', 'carl'), {
    since: t(24),
    until: now.toISOString(),
    interventions: [],
    merged_prs: 0,
    merge_lag: { p50_s: null, p90_s: null, merged: 0, unmerged: 0 },
    person_answers: 0,
    desk_items: 0,
  });
});

test('interventions: a hand fix counts once per sha; merge lag p50/p90 from task end to merge, with unmerged tasks apart', async () => {
  const now = new Date('2026-12-12T12:00:00Z');
  const t = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  const ev = (run: string, seq: number, type: string, data: object): EventRow => ({ run_id: run, seq, type, data: { seq, type, ...data } });
  const pr = (n: number) => `https://github.com/column/factory-exp-cyu/pull/${n}`;
  // A task that ended `end` minutes ago with a PR merged `merged` minutes ago.
  const task = (run: string, end: number, merged?: number, rest: EventRow[] = []) => [
    ev(run, 1, 'run_started', { time: t(end + 10), recipe: 'build-review', task: 'x' }),
    ev(run, 2, 'turn_finished', { time: t(end), turn: 1, state: 'build', result: { status: 'completed', fields: { pr: pr(run.length) } } }),
    ev(run, 3, 'run_ended', { time: t(end), end: 'succeeded' }),
    ...rest,
    ...(merged === undefined ? [] : [ev(run, 9, 'pr_merged', { time: t(merged), pr: pr(run.length) })]),
  ];
  const fix = (run: string, seq: number, sha: string) => ev(run, seq, 'intervention', { time: t(30), kind: 'hand_fix', sha, detail: `${sha} by cyu: fix` });
  const events = [
    // Lags of 1, 2, 3, ..., 10 minutes.
    ...Array.from({ length: 10 }, (_, i) => task('m'.repeat(i + 1), 100 + i + 1, 100)).flat(),
    // The same hand fix carried by two tasks' branches, and one more.
    ...task('fa', 50, undefined, [fix('fa', 4, 'aaa'), fix('fa', 5, 'bbb')]),
    ...task('fb', 50, undefined, [fix('fb', 4, 'aaa')]),
    // A branch task in a factory repo, merged by the conductor 4 minutes later
    // and integrated (the same merge again: one).
    ev('br', 1, 'run_started', { time: t(60), recipe: 'vibe-build', workspace: { repo: 'column/factory-exp-base', branch: 'factory/br' } }),
    ev('br', 2, 'run_ended', { time: t(40), end: 'succeeded' }),
    ev('br', 3, 'branch_merged', { time: t(36), sha: 'm1' }),
    ev('in', 1, 'run_started', { time: t(60), recipe: 'integrate', workspace: { repo: 'column/factory-exp-base', branch: 'factory/in' } }),
    ev('in', 2, 'run_ended', { time: t(40), end: 'succeeded' }),
    ev('in', 3, 'branch_merged', { time: t(36), sha: 'm1' }),
    // Merged after the window's end; failed; a serious repo's branch with no PR.
    ...task('late', 20),
    ev('late', 9, 'pr_merged', { time: new Date(now.getTime() + 60_000).toISOString(), pr: pr(4) }),
    ev('x', 1, 'run_started', { time: t(20), recipe: 'build-review', workspace: { repo: 'column/column', branch: 'factory/x' } }),
    ev('x', 2, 'run_ended', { time: t(10), end: 'failed' }),
    ev('y', 1, 'run_started', { time: t(20), recipe: 'build-review', workspace: { repo: 'column/column', branch: 'factory/y' } }),
    ev('y', 2, 'run_ended', { time: t(10), end: 'succeeded' }),
  ];
  const got = interventions(events, new Date(t(24 * 60)), now);
  assert.deepEqual(got.interventions.filter((i) => i.kind === 'hand_fix').map((i) => i.detail), ['aaa by cyu: fix', 'bbb by cyu: fix']);
  assert.equal(got.merged_prs, 11);
  // 10 PR lags of 60..600s and the branch's 240s: p50 is the 6th of 11, p90 the 10th.
  assert.deepEqual(got.merge_lag, { p50_s: 300, p90_s: 540, merged: 11, unmerged: 3 }); // fa, fb, late

  // A window ending before the merges at t(100): all ten are unmerged at its end.
  const before = interventions(events, new Date(t(24 * 60)), new Date(t(100.5)));
  assert.deepEqual(before.merge_lag, { p50_s: null, p90_s: null, merged: 0, unmerged: 10 });
  const mid = interventions(events, new Date(t(24 * 60)), new Date(t(100)));
  assert.deepEqual(mid.merge_lag, { p50_s: 300, p90_s: 540, merged: 10, unmerged: 0 });
});

test('new desk items: first seen in the window, by bold title, across renumbering and edits', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 12, h));
  const doc = (...items: string[]) => `# Desk\n\n## On the desk\n${items.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n`;
  const versions = [
    { at: at(1), body: doc('**Keys**: answer A-E', '**DMs**: set the flag') },
    { at: at(3), body: doc('**DMs**: set the flag', '**Deploy** home') }, // Keys done, Deploy new
    { at: at(4), body: doc('**DMs**: set the flag (Ashley next week)', '**Deploy** home', '**Keys**: answer A-E') }, // edited, renumbered, back
    { at: at(5), body: doc('**DMs**', '**Deploy** home', 'plain item\n   more') },
    { at: at(9), body: doc('**Later**') },
  ];
  assert.equal(newDeskItems(versions, at(2), at(6)), 2); // Deploy, plain item
  assert.equal(newDeskItems(versions, at(0), at(6)), 4);
  assert.equal(newDeskItems(versions, at(6), at(10)), 1);
});

test('GET /api/interventions: until bounds the window, and the desk doc\'s new items count', async () => {
  const repo = memRepo();
  await repo.writeNote('ann', { scope: 'factory', name: 'desk', format: 'markdown', body: '## On the desk\n1. **A**\n', by: 'agent:2' });
  await repo.writeNote('ann', { scope: 'factory', name: 'desk', format: 'markdown', body: '## On the desk\n1. **A**\n2. **B**\n', by: 'agent:2' });
  const now = new Date();
  const q = (since: Date, until: Date) => url(`since=${encodeURIComponent(since.toISOString())}&until=${encodeURIComponent(until.toISOString())}`);
  const body = (await getInterventions(repo, 'ann', q(new Date(now.getTime() - 3600_000), new Date(now.getTime() + 1000)))).body as { desk_items: number; until: string };
  assert.equal(body.desk_items, 2);
  const old = (await getInterventions(repo, 'ann', q(new Date(now.getTime() - 7200_000), new Date(now.getTime() - 3600_000)))).body as { desk_items: number };
  assert.equal(old.desk_items, 0);
  assert.equal((await getInterventions(repo, 'ann', url('until=tomorrow'))).status, 400);
});

test('the PR check\'s events don\'t move a run: a waiting run stays waiting, an ended one ended', async () => {
  const repo = memRepo();
  const pr = 'https://github.com/column/factory-exp-cyu/pull/7';
  const ev = (seq: number, type: string, data: object): EventRow => ({ run_id: 'r', seq, type, data: { seq, type, time: '2026-12-11T00:00:00Z', ...data } });
  const runs = async () => ((await getRuns(repo, 'ann')).body as { runs: Run[] }).runs;
  await post(repo, 'ann', [
    ev(1, 'run_started', { recipe: 'build-review' }),
    ev(2, 'turn_finished', { turn: 1, state: 'build', result: { status: 'completed', fields: { pr } } }),
    ev(3, 'waiting', { state: 'you' }),
    ev(4, 'intervention', { time: '2026-12-11T01:00:00Z', kind: 'hand_fix', sha: 'abc', pr }),
  ]);
  assert.deepEqual(pick(await runs(), 'status', 'wait_seq', 'updated_at', 'pr_state'), [{ status: 'waiting', wait_seq: 3, updated_at: '2026-12-11T00:00:00Z' }]);
  await post(repo, 'ann', [ev(5, 'answer', { outcome: 'drop' }), ev(6, 'run_ended', { end: 'cancelled' }), ev(7, 'pr_merged', { pr })]);
  assert.deepEqual(pick(await runs(), 'status', 'pr_state'), [{ status: 'cancelled', pr_state: 'merged' }]);
  await post(repo, 'ann', [ev(8, 'intervention', { kind: 'closed_pr', pr })]);
  assert.deepEqual(pick(await runs(), 'pr_state'), [{ pr_state: 'closed' }]);
  // A new PR is checked afresh, and the old one's events don't end its check.
  const next = 'https://github.com/column/factory-exp-cyu/pull/8';
  await post(repo, 'ann', [ev(9, 'turn_finished', { turn: 2, result: { status: 'completed', fields: { pr: next } } }), ev(10, 'pr_merged', { pr })]);
  assert.deepEqual(pick(await runs(), 'pr', 'pr_state'), [{ pr: next }]);
});

test('a task with no PR shows its branch, a compare link, and after merge its merge sha', async () => {
  const repo = memRepo();
  const ev = (seq: number, type: string, data: object): EventRow => ({ run_id: 'r', seq, type, data: { seq, type, time: '2026-12-11T00:00:00Z', ...data } });
  const runs = async () => ((await getRuns(repo, 'ann')).body as { runs: Run[] }).runs;
  const fields = ['status', 'repo', 'branch', 'compare', 'merge_sha', 'pr', 'pr_state'] as const;
  await post(repo, 'ann', [
    ev(1, 'run_started', { recipe: 'vibe-build', workspace: { repo: 'column/factory-exp-cyu', branch: 'factory/r', base: '' } }),
    ev(2, 'turn_finished', { turn: 1, state: 'build', result: { status: 'completed', fields: { branch: 'factory/r' } } }),
    ev(3, 'run_ended', { end: 'succeeded' }),
  ]);
  assert.deepEqual(pick(await runs(), ...fields), [
    { status: 'succeeded', repo: 'column/factory-exp-cyu', branch: 'factory/r', compare: 'https://github.com/column/factory-exp-cyu/compare/main...factory/r' },
  ]);
  await post(repo, 'ann', [ev(4, 'branch_merged', { time: '2026-12-11T01:00:00Z', sha: 'abc1234def', branch: 'factory/r', pr: '' })]);
  const [run] = await runs();
  assert.deepEqual(pick([run], ...fields), [
    { status: 'succeeded', repo: 'column/factory-exp-cyu', branch: 'factory/r', compare: 'https://github.com/column/factory-exp-cyu/commit/abc1234def', merge_sha: 'abc1234def', pr_state: 'merged' },
  ]);
  assert.equal(run.updated_at, '2026-12-11T00:00:00Z', "the merge doesn't move the run");
  const all = await repo.events('ann');
  assert.equal(interventions(all, new Date('2026-12-10T00:00:00Z'), new Date('2026-12-12T00:00:00Z')).merged_prs, 1);
  assert.deepEqual(deskItems({ waiting: [], runs: [run], decisions: [] }), [], 'never a PR to sign off');
});

test('a pr_state event is the run\'s PR check, and doesn\'t move the run; an old PR\'s is ignored', async () => {
  const repo = memRepo();
  const pr = 'https://github.com/column/pay/pull/7';
  const ev = (seq: number, type: string, data: object): EventRow => ({ run_id: 'r', seq, type, data: { seq, type, time: '2026-12-11T00:00:00Z', ...data } });
  const runs = async () => ((await getRuns(repo, 'ann')).body as { runs: Run[] }).runs;
  const at = '2026-12-11T02:00:00Z';
  await post(repo, 'ann', [
    ev(1, 'run_started', { recipe: 'build-review' }),
    ev(2, 'turn_finished', { turn: 1, state: 'build', result: { status: 'completed', fields: { pr } } }),
    ev(3, 'run_ended', { end: 'succeeded' }),
    ev(4, 'pr_state', { time: at, pr, mergeable: 'CONFLICTING', checks: 'failing', unresolved: 2, at }),
  ]);
  assert.deepEqual(pick(await runs(), 'status', 'updated_at', 'pr_check'), [
    { status: 'succeeded', updated_at: '2026-12-11T00:00:00Z', pr_check: { mergeable: 'CONFLICTING', checks: 'failing', unresolved: 2, at } },
  ]);
  await post(repo, 'ann', [ev(5, 'pr_state', { pr: 'https://github.com/column/pay/pull/6', mergeable: 'MERGEABLE', checks: 'green', unresolved: 0, at })]);
  assert.equal((await runs())[0].pr_check?.mergeable, 'CONFLICTING', 'another PR\'s state');
});

test('task names are short lowercase slugs', () => {
  for (const ok of ['screenshot-paste', 'retire-projects', 'r2', 'a'.repeat(40)]) assert.ok(taskNamePattern.test(ok), ok);
  for (const bad of ['', 'x', '-lead', 'Screenshot', 'two words', 'snake_case', 'a'.repeat(41), 'ünï']) assert.ok(!taskNamePattern.test(bad), bad);
});

test('a name made from a task is its first few meaningful words, slugged', () => {
  assert.equal(nameFromTask('Paste a screenshot into the chat'), 'paste-screenshot-chat');
  assert.equal(nameFromTask('Retire projects'), 'retire-projects');
  assert.equal(nameFromTask('In column/factory-exp-base, see https://x.io/y: fix the R10 returns!'), 'see-fix-r10');
  assert.equal(nameFromTask('Café menü'), 'cafe-menu');
  assert.equal(nameFromTask('do it'), 'do-it', 'too few meaningful words: the first ones');
  assert.equal(nameFromTask('?!'), 'task');
  assert.equal(nameFromTask('x'.repeat(60)), 'x'.repeat(40));
  assert.equal(nameFromTask(`${'a'.repeat(30)} ${'b'.repeat(20)}`), 'a'.repeat(30), 'words that would pass 40 are left off');
  assert.equal(uniqueName('fix', new Set(['fix', 'fix-2'])), 'fix-3');
  assert.equal(uniqueName('a'.repeat(40), new Set(['a'.repeat(40)])), `${'a'.repeat(38)}-2`);
  assert.equal(uniqueName(`${'a'.repeat(38)}-b`, new Set([`${'a'.repeat(38)}-b`])), `${'a'.repeat(38)}-2`, 'no double dash');
});

test('a name made from a real task skips its task-name, repo and verb boilerplate', () => {
  const real: [string, string][] = [
    ['Task name: pwa. In column/factory-exp-base (base main), make the factory app (app/) an installable PWA that opens standalone, with no browser top bar. Draft PR with tests; never merge or mark ready.', 'pwa'],
    ['In column/factory-exp-base (base main), add a way to retire a project in the factory app (app/). Open a draft PR with tests; never merge or mark ready.', 'retire-project'],
    ['In column/factory-exp-base (base main), build the daily mandate run from docs/plan.md (The mandate; build order step 8). Draft PR with tests; never merge or mark ready.', 'mandate'],
    ['In column/factory-exp-base (base main), add a briefing view to the factory app: one place where Charles reviews status and decides.', 'briefing'],
    ['Task name: slack-reach (part 1, waking the chief of staff). In column/factory-exp-base (base main), make the conductor message the chief of staff.', 'slack-reach'],
    ['In column/factory-exp-cyu (repo column/factory-exp-cyu, base main), tighten one line of README.md: the sentence "The conductor reads a checkout".', 'tighten-one-line'],
    ['Make the conductor retry a turn start that fails on a transient infrastructure error, and send infra failures to the project\'s lead. Repo column/factory-exp-base, base main.', 'conductor-retry-turn'],
    ['Fix the installed factory PWA (from #48) so it opens with no bars. Repo column/factory-exp-base, base main. Draft PR; never merge or mark ready.', 'installed-pwa'],
  ];
  for (const [task, name] of real) {
    assert.equal(nameFromTask(task), name, task);
    assert.equal(nameFromTask(task), name, 'the same on every read');
  }
  const runs = nameRuns(real.map(([task], i) => ({ task: i < 2 ? real[0][0] : task, effort: 'factory-builder', name: '' }) as Run));
  assert.deepEqual(runs.slice(0, 2).map((r) => r.name), ['pwa', 'pwa-2'], 'unique in its project');
});

test('a task row reads name, status and age', () => {
  const now = new Date('2026-12-12T00:10:00Z');
  const t = { name: 'pwa', status: 'running', state: 'build', updated_at: '2026-12-12T00:09:00Z' };
  assert.equal(taskLabel(t, now), 'pwa · building · 1m');
  assert.equal(taskLabel({ ...t, state: 'review' }, now), 'pwa · reviewing · 1m');
  assert.equal(taskLabel({ ...t, state: 'beat' }, now), 'pwa · at beat · 1m');
  assert.equal(taskLabel({ ...t, status: 'waiting', state: 'you' }, now), 'pwa · needs you · 1m');
  assert.equal(taskLabel({ ...t, status: 'waiting', dot: 'lead' }, now), 'pwa · with lead · 1m');
  assert.equal(taskLabel({ ...t, status: 'succeeded', state: 'done', updated_at: '2026-12-11T22:10:00Z' }, now), 'pwa · done · 2h');
  assert.equal(taskLabel({ ...t, status: 'failed' }, now), 'pwa · failed · 1m');
});

test('starting a task: a given name must be free in its project, and a made one gets -2, -3', async () => {
  const repo = memRepo();
  await repo.putRecipes('ann', fixture, []);
  await repo.addProject('ann', 'docs', '', null);
  await repo.addProject('ann', 'pay', '', null);
  const start = (body: Record<string, unknown>) => postRequest(repo, 'ann', { kind: 'start', recipe: 'heartbeat', task: 'Paste a screenshot', ...body });
  const name = (r: { body: unknown }) => (r.body as { name: string }).name;

  assert.equal((await start({ name: 'Bad Name' })).status, 400);
  assert.equal((await start({ name: 'x' })).status, 400);
  const first = await start({ project: 'docs', name: 'shots' });
  assert.equal(first.status, 202);
  assert.deepEqual(
    [name(first), (first.body as { link: string }).link],
    ['shots', 'https://internalapps.column.com/factory-exp/?task=shots&project=docs'],
  );
  assert.equal((await start({ project: 'docs', name: 'shots' })).status, 409, 'taken by a pending start');
  assert.equal((await start({ project: 'pay', name: 'shots' })).status, 202, 'another project may have it');
  assert.equal((await start({ name: 'shots' })).status, 202, 'and so may unfiled tasks');

  // Made names: the task's words, then -2, -3 while taken.
  assert.equal(name(await start({ project: 'docs' })), 'paste-screenshot');
  assert.equal(name(await start({ project: 'docs' })), 'paste-screenshot-2');

  // Taken by a run, once the conductor has started it and marked it applied.
  for (const q of await repo.pendingRequests('ann')) await repo.markApplied('ann', q.id, null);
  await repo.addEvent('ann', { run_id: 'r-1', seq: 1, type: 'run_started', data: { task: 'Paste a screenshot', name: 'paste-screenshot', effort: 'docs' } });
  await repo.addEvent('ann', { run_id: 'r-2', seq: 1, type: 'run_started', data: { task: 'Paste a screenshot', effort: 'docs' } });
  assert.equal((await start({ project: 'docs', name: 'paste-screenshot' })).status, 409);
  assert.equal(name(await start({ project: 'docs' })), 'paste-screenshot-3', 'r-2, from before names, goes by paste-screenshot-2');
  assert.equal((await start({ project: 'docs', name: 'paste-screenshot-2' })).status, 409);
});

test('runs and the tree carry each task\'s name, description and link; runs from before names get a stable one', async () => {
  const repo = memRepo();
  await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead'] });
  await postProject(repo, 'ann', { name: 'Pay Ops', brief: '' });
  const now = new Date('2026-12-11T10:30:00Z');
  const started = (run: string, data: Record<string, unknown>) =>
    repo.addEvent('ann', { run_id: run, seq: 1, type: 'run_started', data: { time: '2026-12-11T10:00:00Z', recipe: 'heartbeat', effort: 'Pay Ops', ...data } });
  await started('r-old', { task: 'Fix the R10 returns' });
  await started('r-new', { task: 'Fix R10 returns again', name: 'r10-returns' });
  await started('r-old2', { task: 'Fix R10 returns' });
  await started('r-bad', { task: 'Weird', name: 'Not A Slug' });

  const runs = async () => ((await getRuns(repo, 'ann')).body as { runs: Run[] }).runs;
  const want = [
    ['r-old', 'r10-returns-2'],
    ['r-new', 'r10-returns'],
    ['r-old2', 'r10-returns-3'],
    ['r-bad', 'weird'],
  ];
  assert.deepEqual((await runs()).map((r) => [r.run_id, r.name]), want, 'a given name is kept; old runs take the next free one');
  assert.deepEqual((await runs()).map((r) => [r.run_id, r.name]), want, 'the same on every read');
  const [old] = await runs();
  assert.equal(old.description, 'Fix the R10 returns');
  assert.equal(old.link, 'https://internalapps.column.com/factory-exp/?task=r10-returns-2&project=Pay+Ops');

  const t = (await getTree(repo, 'ann', now)).body as Tree;
  const pay = t.projects[0];
  assert.equal(pay.project?.link, 'https://internalapps.column.com/factory-exp/?project=Pay+Ops');
  assert.equal(pay.lead?.link, 'https://internalapps.column.com/factory-exp/?agent=1');
  const task = pay.tasks.find((x) => x.run_id === 'r-old')!;
  assert.deepEqual([task.name, task.description, task.link], ['r10-returns-2', 'Fix the R10 returns', old.link]);

  const { projects } = (await getProjects(repo, 'ann')).body as { projects: { link: string; lead?: { link: string } }[] };
  assert.deepEqual([projects[0].link, projects[0].lead?.link], [pay.project?.link, pay.lead?.link]);
  const { agents } = (await getAgents(repo, 'ann')).body as { agents: { link: string }[] };
  assert.deepEqual(agents.map((a) => a.link), ['https://internalapps.column.com/factory-exp/?agent=1']);
});

test('links are absolute, and escape what they carry', () => {
  assert.equal(taskLink('shots', ''), 'https://internalapps.column.com/factory-exp/?task=shots&project=', 'unfiled');
  assert.equal(taskLink('shots', 'R&D + ops'), 'https://internalapps.column.com/factory-exp/?task=shots&project=R%26D+%2B+ops');
  assert.equal(projectLink('Pay'), 'https://internalapps.column.com/factory-exp/?project=Pay');
  assert.equal(agentLink(7), 'https://internalapps.column.com/factory-exp/?agent=7');
  const back = new URL(taskLink('shots', 'R&D + ops')).searchParams;
  assert.deepEqual([back.get('task'), back.get('project')], ['shots', 'R&D + ops']);
});

test('a link into the tree resolves to the panel a click would open, or the matches', () => {
  const run = (id: string, name: string, effort: string, status: string, agent = false): Run => ({
    run_id: id, name, description: `about ${name}`, link: '', recipe: 'build-review', task: `about ${name}`, effort, status,
    state: 'build', started_at: '', updated_at: '', turns: 1, trail: [],
    ...(agent ? { point: { turn: 1, state: 'build', role: 'builder', provider: 'jpow', started_at: '', status: 'running' } } : {}),
  });
  const runs = [
    run('r1', 'shots', 'Pay', 'running', true),
    run('r2', 'shots', 'Docs', 'succeeded', true),
    run('r3', 'retire', 'Docs', 'running'),
    run('r4', 'ledger', 'Pay', 'waiting', true),
  ];
  const projects = [{ id: 1, name: 'Pay' }, { id: 2, name: 'Docs' }];
  const agents = [{ id: 1, name: 'Pay lead' }, { id: 2, name: 'Docs lead' }, { id: 3, name: 'Sam' }, { id: 4, name: 'Sam' }];
  const go = (want: Record<string, string>) => resolveLink(want, runs, projects, agents);

  assert.deepEqual(go({ task: 'shots', project: 'Pay' }), { open: { turn: 'r1' } }, 'a task with an agent on it opens its chat');
  assert.deepEqual(go({ task: 'shots', project: 'docs' }), { open: { run: 'r2' } }, 'an ended task opens its details');
  assert.deepEqual(go({ task: 'retire' }), { open: { run: 'r3' } }, 'unique across projects, and no agent yet');
  assert.deepEqual(go({ task: 'ledger' }), { open: { turn: 'r4' } });
  const both = go({ task: 'shots' });
  assert.ok(both && 'matches' in both);
  assert.deepEqual(both.matches.map((m) => [m.detail, m.open]), [['Pay: about shots', { turn: 'r1' }], ['Docs: about shots', { run: 'r2' }]]);
  assert.deepEqual(go({ task: 'nope', project: 'Pay' }), { missing: 'No task named nope in Pay' });
  assert.deepEqual(go({ task: 'retire', project: 'Pay' }), { missing: 'No task named retire in Pay' });
  assert.deepEqual(go({ task: 'retire', project: '' }), { missing: 'No task named retire in Unfiled' }, 'an empty project is unfiled tasks');
  assert.deepEqual(resolveLink({ task: 'shots', project: '' }, [...runs, run('r5', 'shots', '', 'succeeded')], projects, agents), { open: { run: 'r5' } });

  assert.deepEqual(go({ project: 'Docs' }), { open: { proj: '2' } });
  assert.deepEqual(go({ project: 'Nope' }), { missing: 'No project named Nope' });

  assert.deepEqual(go({ agent: '2' }), { open: { agent: '2' } });
  assert.deepEqual(go({ agent: 'pay lead' }), { open: { agent: '1' } });
  const sams = go({ agent: 'Sam' });
  assert.ok(sams && 'matches' in sams);
  assert.deepEqual(sams.matches.map((m) => m.open.agent), ['3', '4']);
  assert.deepEqual(go({ agent: '9' }), { missing: 'No agent named 9' });
  assert.equal(go({}), undefined);
});

test('the tree marks every task waiting on the person, filed or not, and keeps the dot while the lead only has it asked', async () => {
  const repo = memRepo();
  await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead'] });
  await postProject(repo, 'ann', { name: 'Pay', brief: '' });
  const t0 = Date.parse('2026-12-11T10:00:00Z');
  const at = (m: number) => new Date(t0 + m * 60_000).toISOString();
  const add = (run: string, seq: number, type: string, data: Record<string, unknown>) =>
    repo.addEvent('ann', { run_id: run, seq, type, data: { seq, type, time: at(seq), ...data } });
  const wait = async (run: string, effort: string) => {
    await add(run, 1, 'run_started', { recipe: 'heartbeat', task: run, effort });
    await add(run, 2, 'state_entered', { state: 'you' });
    await add(run, 3, 'waiting', { state: 'you', reason: 'ok?' });
  };
  await wait('r-pay', 'Pay');
  await wait('r-loose', '');
  const now = new Date(t0 + 30 * 60_000);
  const dots = async () =>
    Object.fromEntries(((await getTree(repo, 'ann', now)).body as Tree).projects.map((p) => [p.effort, [p.dot, p.tasks.map((t) => t.dot)]]));

  assert.deepEqual(await dots(), { Pay: ['you', ['you']], '': ['you', ['you']] }, 'unfiled tasks show, under no project');
  await repo.addAsk('ann', 'r-pay', 3, 1);
  assert.deepEqual((await dots()).Pay, ['lead', ['lead']], 'with the lead, it does not need the person yet');
  await repo.leaveAsk('ann', 'r-pay', 3, 'It changes the scope.');
  assert.deepEqual((await dots()).Pay, ['you', ['you']], 'left for the person, it needs them again');
});

test('links to the old Command page keep only the side panels the Chief of staff page opens', () => {
  assert.equal(fromCommand({}), '/');
  assert.equal(fromCommand({ project: 'Pay', all: '1' }), '/');
  assert.equal(fromCommand({ project: 'Pay', proj: '3' }), '/?proj=3');
  assert.equal(fromCommand({ run: 'r1', turn: 'r1', agent: '4', tab: 'notebook', notebook: 'factory', x: 'y' }), '/?run=r1&turn=r1&agent=4&notebook=factory&tab=notebook');
  assert.equal(fromCommand({ agent: ['4', '5'], run: '' }), '/?agent=4');
});

test('a decision doc: its header, options or approve/reject, and marked decided with the choice', () => {
  const doc = '---\nstatus: open\noptions: [a, "b c"]\nrecommend: a\n---\n## Options\n- a: cheap\n';
  assert.deepEqual(parseDecision(doc), { status: 'open', options: ['a', 'b c'], recommend: 'a', choice: undefined, body: '## Options\n- a: cheap\n' });
  assert.deepEqual(parseDecision('---\r\nstatus: Open\r\noptions: x, y\r\n---\r\nbody')?.options, ['x', 'y'], 'CRLF, and a list without brackets');
  assert.deepEqual(parseDecision('---\nstatus: open\n---\n')?.options, [], 'no options: approve or reject');
  assert.equal(parseDecision('# no header\nstatus: open'), undefined);
  assert.equal(parseDecision('---\noptions: [a]\n---\nx'), undefined, 'no status, no decision');
  const decided = markDecided(doc, 'b c');
  assert.equal(decided, '---\nstatus: decided\noptions: [a, "b c"]\nrecommend: a\nchoice: b c\n---\n## Options\n- a: cheap\n');
  assert.deepEqual(parseDecision(decided)?.status, 'decided');
  assert.equal(parseDecision(markDecided(decided, 'a'))?.choice, 'a', 'one choice line');
});

test('decide: marks the doc decided through the notebook and records the request; 409 once decided or moved on', async () => {
  const repo = memRepo();
  await repo.addProject('ann', 'Pay', 'Move ACH', null);
  await repo.addAgent('ann', 'lead', 1, '');
  const write = (name: string, body: string) => putNote(repo, 'ann', { scope: 'project:1', name, body, by: 1 });
  await write('decisions/ledger', '---\nstatus: open\noptions: [v1, v2]\nrecommend: v2\n---\nPick a ledger.\n');
  await write('decisions/ship', '---\nstatus: open\n---\nShip it?\n');
  await write('decisions/old', '---\nstatus: decided\nchoice: approve\n---\n');
  await write('notes', '---\nstatus: open\n---\nnot a decision');
  await putNote(repo, 'ann', { scope: 'factory', name: 'briefing', body: '## Needs you\n\n## In flight\n' });
  const decide = (b: object, owner = 'ann') => postRequest(repo, owner, { kind: 'decide', project: 'Pay', note_id: 1, note_version: 1, choice: 'v1', ...b });

  const b = await briefing(repo, 'ann');
  assert.equal(b.doc?.body, '## Needs you\n\n## In flight\n');
  assert.deepEqual(b.decisions.map((d) => [d.note.name, d.project.name, d.decision.options]), [['decisions/ledger', 'Pay', ['v1', 'v2']], ['decisions/ship', 'Pay', []]]);
  assert.deepEqual(await briefing(repo, 'bob'), { doc: undefined, decisions: [] });

  assert.equal((await decide({ choice: 'v3' })).status, 400, 'a choice from its options');
  assert.equal((await decide({ note_id: 2, choice: 'v1' })).status, 400, 'approve or reject when it has none');
  assert.equal((await decide({ note_id: 4 })).status, 404, 'not a decision doc');
  assert.equal((await decide({ project: 'Ops' })).status, 400);
  assert.equal((await decide({}, 'bob')).status, 400, 'bob has no project Pay');
  await repo.addProject('bob', 'Pay', 'his own', null);
  assert.equal((await decide({}, 'bob')).status, 404, "another owner's doc");
  assert.equal((await decide({ note_version: 2 })).status, 409, 'a stale version');

  assert.deepEqual(await decide({ note: ' cheaper ' }), { status: 202, body: { ok: true, version: 2 } });
  const doc = (await getNote(repo, 'ann', '1', new URL('http://x/'))).body as Note;
  assert.equal(doc.body, '---\nstatus: decided\noptions: [v1, v2]\nrecommend: v2\nchoice: v1\n---\nPick a ledger.\n');
  assert.equal(doc.updated_by, 'person');
  const history = (await getNoteHistory(repo, 'ann', '1')).body as { versions: NoteVersion[] };
  assert.deepEqual(history.versions.map((v) => [v.version, v.by]), [[2, 'person'], [1, 'agent:1']], 'history keeps both');
  const sent = (await repo.pendingRequests('ann')).filter((q) => q.kind === 'decide');
  assert.deepEqual(sent.map((q) => [q.run_id, q.data]), [[null, { project: 'Pay', note_id: 1, note_version: 1, choice: 'v1', note: 'cheaper' }]]);

  assert.equal((await decide({ choice: 'v2' })).status, 409, 'already decided');
  assert.equal((await decide({ note_version: 2, choice: 'v2' })).status, 409, 'already decided, at its new version too');
  assert.equal((await decide({ note_id: 3, choice: 'approve' })).status, 409);
  assert.equal((await decide({ note_id: 2, choice: 'reject' })).status, 202);
  assert.deepEqual((await briefing(repo, 'ann')).decisions, [], 'none open');
});

test('svg: a drawing keeps its shapes and loses anything that runs or reaches out', () => {
  const ok = '<svg viewBox="0 0 10 10"><g><rect width="4" height="4" fill="url(#g)"/><text x="1">a &amp; b</text></g></svg>';
  assert.equal(sanitizeSvg(ok), '<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><g><rect width="4" height="4" fill="url(#g)"/><text x="1">a &amp; b</text></g></svg>');
  const evil = [
    '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]>',
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">',
    '<script>alert(1)</script><SCRIPT xlink:href="x.js"/>',
    '<foreignObject><div onclick="x()">html</div><svg><rect/></svg></foreignObject>',
    '<a href="javascript:alert(1)"><circle r="1" ONMOUSEOVER="x()" style="background:url(https://e.vil/x)"/></a>',
    '<use href="https://e.vil/s.svg#a"/><use xlink:href="#ok"/>',
    '<image href="data:image/svg+xml,x"/><set attributeName="href" to="javascript:x"/>',
    '<path d="M0 0" fill="url(https://e.vil)" stroke="java&#x09;script:x"/>',
    '<style>@import url(https://e.vil/c.css); .a { fill: url(https://e.vil); } .b > .c { fill: red }</style>',
    '<iframe src="x"><rect/></iframe>',
    '<!-- <script>x</script> --><![CDATA[<script>]]>',
    '</svg>',
  ].join('');
  const out = sanitizeSvg(evil);
  for (const bad of ['<script', 'x.js', 'onload', 'onmouseover', 'foreignobject', 'html', 'javascript', 'e.vil', 'ENTITY', 'iframe', 'image', '<set', '<a ']) {
    assert.ok(!out.toLowerCase().includes(bad.toLowerCase()), `kept ${bad}: ${out}`);
  }
  assert.ok(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg">'), out);
  assert.ok(out.includes('<circle r="1"/>') && out.includes('<use xlink:href="#ok"/>') && out.includes('<path d="M0 0"/>'), out);
  assert.ok(out.includes('<style> .a { fill: none; } .b &gt; .c { fill: red }</style>'), out);
  assert.ok(out.includes('&lt;script&gt;'), 'CDATA is text');
  assert.equal(sanitizeSvg('<div>not a drawing</div>'), '');
  assert.equal(sanitizeSvg('<script>x</script>'), '');
  assert.equal(sanitizeSvg('<svg><rect>'), '<svg xmlns="http://www.w3.org/2000/svg"><rect></rect></svg>', 'closed for it');
  assert.ok(svgImage('https://internalapps.column.com/diagram/d/1.svg') && svgImage('/diagram/x.svg?v=2'));
  for (const src of ['https://e.vil/a.svg', 'https://internalapps.column.com.e.vil/a.svg', 'https://internalapps.column.com@e.vil/a.svg', 'http://internalapps.column.com/a.svg', '//e.vil/a.svg', '/\\e.vil/a.svg', 'javascript:a.svg', '/a.png']) {
    assert.ok(!svgImage(src), src);
  }
  const css = sanitizeSvg('<svg><style>.a { fill: u&#x72;l(https://e.vil/x) } @\\69mport "https://e.vil/c.css"; .b { background: u\\72l(https://e.vil) }</style></svg>');
  assert.ok(!css.includes('e.vil'), css);
});

test('task links: [name](task:name) opens the task on the main page; only http(s) and mailto go out', () => {
  assert.equal(taskHref('fix the README'), '/?task=fix%20the%20README');
  assert.deepEqual(linkTarget('task:20261211-ab'), { href: '/?task=20261211-ab', external: false });
  assert.deepEqual(linkTarget('task:fix%20it'), { href: '/?task=fix%20it', external: false });
  assert.deepEqual(linkTarget('task:a&run=x'), { href: '/?task=a%26run%3Dx', external: false }, 'one param, whatever the name holds');
  assert.deepEqual(linkTarget('https://github.com/x'), { href: 'https://github.com/x', external: true });
  assert.equal(linkTarget('javascript:alert(1)'), undefined);
  assert.equal(linkTarget('/admin'), undefined);
});

test('the briefing’s decisions go after its Needs you section', () => {
  const doc = '# Briefing\n\n## Needs you\n- one\n### detail\n```\n## not a heading\n```\n## In flight\n- two\n## Done\n';
  assert.deepEqual(splitNeedsYou(doc), {
    head: '# Briefing\n\n## Needs you\n- one\n### detail\n```\n## not a heading\n```',
    rest: '## In flight\n- two\n## Done\n',
  });
  assert.deepEqual(splitNeedsYou('## Needs you\n- x'), { head: '## Needs you\n- x', rest: '' });
  assert.equal(splitNeedsYou('## In flight'), undefined);
});


const DESK_DOC = [
  '# Desk',
  '',
  '## On the desk',
  '1. Merge [the ledger PR](https://github.com/column/pay/pull/12): checks pass.',
  '2. Grant the bot read on `payments_live`',
  '   for the backfill.',
  '',
  '3) Approve the deploy.',
  '',
  '## What goes on the desk',
  '- merges',
  '- grants',
  '',
].join('\n');

test('the desk doc: numbered items under On the desk with the PRs they name, and the rule folded', () => {
  const d = parseDesk(DESK_DOC);
  assert.deepEqual(
    d.items.map((i) => [i.text, i.pr]),
    [
      ['Merge [the ledger PR](https://github.com/column/pay/pull/12): checks pass.', 'https://github.com/column/pay/pull/12'],
      ['Grant the bot read on `payments_live`\nfor the backfill.', undefined],
      ['Approve the deploy.', undefined],
    ],
  );
  assert.deepEqual(d.blocks, [
    { kind: 'markdown', text: '# Desk\n\n## On the desk' },
    { kind: 'items' },
    { kind: 'rule', text: '- merges\n- grants\n' },
  ]);
  assert.deepEqual(parseDesk('## What goes on the desk\n1. not an item\n').items, [], 'only under On the desk');
  assert.deepEqual(parseDesk('## On the desk\n```\n1. code\n```\n').items, [], 'not in a fence');
  assert.deepEqual(parseDesk('').items, []);
});

test('Done takes one item off the desk doc and numbers the rest again', () => {
  assert.equal(
    removeDeskItem(DESK_DOC, 1),
    DESK_DOC.replace('2. Grant the bot read on `payments_live`\n   for the backfill.\n', '').replace('3) Approve', '2) Approve'),
  );
  assert.equal(removeDeskItem(DESK_DOC, 3), undefined);
});

const pr = (n: number) => `https://github.com/column/pay/pull/${n}`;
const green = { mergeable: 'MERGEABLE', checks: 'green', unresolved: 0, at: '2026-12-11T01:00:00Z' };
const succeeded = (id: string, p: string | undefined, at = '2026-12-11T01:00:00Z'): Run => ({
  run_id: id, name: `task-${id}`, description: `task ${id}`, link: '', recipe: 'r', task: `task ${id}`, effort: 'Pay', status: 'succeeded', state: 'done', pr: p, pr_check: green, started_at: at, updated_at: at, turns: 1, trail: [],
});

test('the desk calls a PR ready only when it\'s green and conflict-free, and says why the rest need work', () => {
  const runs = [
    succeeded('ok', pr(30)),
    { ...succeeded('conflict', pr(31)), pr_check: { ...green, mergeable: 'CONFLICTING' } },
    { ...succeeded('red', pr(32)), pr_check: { ...green, checks: 'failing', unresolved: 2 } },
    { ...succeeded('pending', pr(33)), pr_check: { ...green, checks: 'pending', mergeable: 'UNKNOWN' } },
    { ...succeeded('unread', pr(34)), pr_check: undefined },
    { ...succeeded('approved', pr(35)), state: 'awaiting-merge' },
  ];
  const items = deskItems({ waiting: [], runs, decisions: [] });
  assert.deepEqual(
    items.map((i) => i.kind === 'pr' && [i.run_id, i.needs, i.approved]),
    [
      ['ok', undefined, undefined],
      ['conflict', 'conflicts with its base', undefined],
      ['red', 'checks failing, 2 unresolved threads', undefined],
      ['pending', 'mergeable unknown, checks pending', undefined],
      ['unread', 'not checked yet', undefined],
      ['approved', undefined, true],
    ],
    'a task that ended awaiting-merge is reviewbot-approved',
  );
  assert.equal(prNeeds({ ...green, unresolved: 1 }), '1 unresolved thread');
});

test('the desk: doc items, then tasks on the person, PRs once each, and decisions; the count is all of them', () => {
  const waiting = history(heartbeat.slice(0, 7) as EventRow[])!.run;
  const w = (extra: object) => ({ ...waiting, outcomes: [], ...extra });
  const items = deskItems({
    doc: DESK_DOC,
    done: [pr(14)],
    waiting: [w({}), w({ run_id: 'asked', lead: 'asked' }), w({ run_id: 'left', lead: 'left', why: 'scope' }), w({ run_id: 'sent', pending: 'answer' })],
    runs: [succeeded('a', pr(12)), succeeded('b', pr(13)), succeeded('c', pr(13)), succeeded('d', pr(14)), succeeded('e', 'not a link'), { ...succeeded('f', pr(15)), status: 'failed' }, { ...succeeded('g', pr(16)), pr_state: 'merged' }, { ...succeeded('h', pr(17)), pr_state: 'closed' }],
    decisions: [],
  });
  assert.deepEqual(
    items.map((i) => (i.kind === 'doc' ? `doc ${i.index}` : i.kind === 'task' ? `task ${i.run_id}` : i.kind === 'pr' ? `pr ${i.url}` : i.kind)),
    ['doc 0', 'doc 1', 'doc 2', `task ${waiting.run_id}`, 'task left', `pr ${pr(13)}`],
    'pull/12 is the doc\'s, pull/14 is done, 15 failed, 16 and 17 merged or closed, and a task with a lead or an answer on its way isn\'t on the desk',
  );
  const left = items.find((i) => i.kind === 'task' && i.run_id === 'left');
  assert.equal(left?.kind === 'task' && left.href, '/?run=left', 'Answer opens its panel on /');
  assert.equal(deskCount(items), 6);
  const empty = deskItems({ doc: '## On the desk\n\n## What goes on the desk\n- merges\n', waiting: [], runs: [], decisions: [] });
  assert.deepEqual(empty, []);
  assert.equal(deskCount(empty), 0, 'no badge');
});

test('the desk leaves out PRs in the factory\'s own repos', () => {
  const own = FACTORY_REPOS.map((r, i) => succeeded(`own${i}`, `https://${r}/pull/${i + 1}`));
  const items = deskItems({ waiting: [], runs: [...own, succeeded('pay', pr(20)), { ...succeeded('m', pr(21)), pr_state: 'merged' }], decisions: [] });
  assert.deepEqual(items.map((i) => i.kind === 'pr' && i.url), [pr(20)], 'only the open PR outside the factory');
  assert.equal(deskCount(items), 1);
});

test('the inbox: doc items first in the doc\'s order, merged PRs dropped on any run, and no prompt text', () => {
  const cc = (n: number) => `https://github.com/column/column/pull/${n}`;
  const prompt = 'In column/column (base main), make Home\'s list quiet';
  const run = (id: string, p: string, extra: Partial<Run> = {}): Run => ({ ...succeeded(id, p), task: prompt, description: prompt, ...extra });
  const waiting = history(heartbeat.slice(0, 7) as EventRow[])!.run;
  const items = deskItems({
    doc: DESK_DOC,
    waiting: [{ ...waiting, task: prompt, description: prompt, name: 'home-quiet', outcomes: [], reason: 'needs a call' }],
    runs: [
      run('merged', cc(40450), { pr_state: 'merged' }),
      run('old', cc(40451), { pr_state: 'merged', updated_at: '2026-12-11T00:00:00Z' }),
      run('new', cc(40451), { updated_at: '2026-12-11T02:00:00Z' }),
      run('open', cc(40452)),
      run('titled', cc(40453), { pr_title: 'Slack DMs for owners' }),
    ],
    decisions: [],
  });
  assert.deepEqual(
    items.map((i) => (i.kind === 'doc' ? `doc ${i.index}` : i.kind === 'pr' ? `pr ${i.url}` : i.kind)),
    ['doc 0', 'doc 1', 'doc 2', 'task', `pr ${cc(40452)}`, `pr ${cc(40453)}`],
    '40450 merged, and 40451 merged on one of its two runs',
  );
  const lines = items.flatMap((i) => (i.kind === 'task' || i.kind === 'pr' ? [deskLine(i)] : []));
  assert.deepEqual(lines, [
    { ask: 'home-quiet', context: 'proof · needs a call' },
    { ask: 'Sign off column/column#40452', href: cc(40452), context: 'task-open · Pay' },
    { ask: 'Slack DMs for owners', href: cc(40453), context: 'task-titled · Pay' },
  ]);
  for (const i of items) if (i.kind === 'task' || i.kind === 'pr') assert.ok(!JSON.stringify(i).includes(prompt), 'no prompt on the item');
});

test('desk: read from the notebook and the runs, Done through the notebook with a 409 on a stale version, and only the owner\'s', async () => {
  const repo = memRepo();
  const empty = await desk(repo, 'ann');
  assert.deepEqual([empty.items, empty.count, empty.doc], [[], 0, undefined], 'an empty desk');

  await repo.addProject('ann', 'Pay', '', null);
  await repo.addAgent('ann', 'chief_of_staff', null, '');
  await putNote(repo, 'ann', { scope: 'project:1', name: 'decisions/ship', body: '---\nstatus: open\n---\nShip it?\n' });
  await putNote(repo, 'ann', { scope: 'factory', name: 'desk', body: DESK_DOC, by: 1 });
  const ev = (seq: number, type: string, data: object) => ({ run_id: 'r1', seq, type, data: { seq, type, time: '2026-12-11T01:00:00Z', ...data } });
  await post(repo, 'ann', [
    ev(1, 'run_started', { recipe: 'build', task: 'ledger', effort: 'Pay' }),
    ev(2, 'turn_started', { turn: 1, state: 'build', role: 'builder' }),
    ev(3, 'turn_finished', { turn: 1, result: { status: 'done', fields: { pr: pr(12) } } }),
    ev(4, 'run_ended', { end: 'succeeded' }),
  ]);
  await post(repo, 'ann', [{ ...ev(1, 'run_started', { recipe: 'build', task: 'docs', effort: 'Pay' }), run_id: 'r2' }]);
  await post(repo, 'ann', [3, 4].map((n) => ({ ...ev(n, n === 3 ? 'turn_finished' : 'run_ended', n === 3 ? { turn: 1, result: { fields: { pr: pr(20) } } } : { end: 'succeeded' }), run_id: 'r2' })));

  const d = await desk(repo, 'ann');
  assert.deepEqual(d.items.map((i) => i.kind), ['doc', 'doc', 'doc', 'pr', 'decision'], 'pull/12 shows once, as the doc\'s');
  assert.equal(d.count, 5);
  const got = await getDesk(repo, 'ann');
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, d);
  assert.deepEqual(((await getDesk(repo, 'bob')).body as { items: unknown[]; count: number }), { doc: undefined, items: [], count: 0 }, 'bob sees none of ann\'s');
  assert.equal((await postDeskDone(repo, 'bob', { item: 0, base_version: 1 })).status, 404, 'nor takes it off');

  assert.equal((await postDeskDone(repo, 'ann', { item: 1, base_version: 1 })).status, 200);
  const after = (await getNote(repo, 'ann', String(d.doc!.id), new URL('http://x/'))).body as Note;
  assert.equal(after.body, removeDeskItem(DESK_DOC, 1));
  assert.equal(after.updated_by, 'person');
  const versions = ((await getNoteHistory(repo, 'ann', String(after.id))).body as { versions: NoteVersion[] }).versions;
  assert.deepEqual(versions.map((v) => [v.version, v.by]), [[2, 'person'], [1, 'agent:1']], 'history keeps it, by person');
  assert.deepEqual(await postDeskDone(repo, 'ann', { item: 0, base_version: 1 }), { status: 409, body: { error: 'the desk changed: reload' } });
  assert.equal((await postDeskDone(repo, 'ann', { item: 9, base_version: 2 })).status, 404);

  assert.equal((await postDeskDone(repo, 'ann', { item: 0, base_version: 2 })).status, 200, 'the PR item');
  assert.deepEqual((await desk(repo, 'ann')).items.map((i) => i.kind), ['doc', 'pr', 'decision'], 'and its PR stays done');
  assert.equal((await postDeskDone(repo, 'ann', { pr: 'https://e.vil/pull/1' })).status, 400);
  assert.equal((await postDeskDone(repo, 'ann', { pr: pr(20) })).status, 200);
  assert.equal((await postDeskDone(repo, 'ann', { pr: pr(20) })).status, 200, 'twice is fine');
  assert.deepEqual((await desk(repo, 'ann')).items.map((i) => i.kind), ['doc', 'decision']);
  assert.equal((await desk(repo, 'bob')).count, 0);
});

test('retiring a project: refused while its tasks run, then it and its agents leave the lists; runs and notebooks stay', async () => {
  const repo = memRepo();
  await putRecipes(repo, 'ann', { ...recipeFixture, roles: ['lead', CHIEF] });
  await postProject(repo, 'ann', { name: 'docs', brief: 'Keep the READMEs short' }); // project 1, lead agent 1
  await postProject(repo, 'ann', { name: 'Pay', brief: '' }); // project 2, lead agent 2
  await repo.markApplied('ann', 1, null); // docs' lead has its session; Pay's is still starting
  await repo.addAgent('ann', 'builder', 1, ''); // agent 3, also in docs, still starting
  await repo.ensureAgent('ann', CHIEF, '');
  const add = (run: string, seq: number, type: string, data: Record<string, unknown>) =>
    repo.addEvent('ann', { run_id: run, seq, type, data: { seq, type, time: '2026-12-11T10:00:00Z', ...data } });
  await add('r-run', 1, 'run_started', { recipe: 'heartbeat', task: 'Trim', effort: 'docs' });
  await add('r-wait', 1, 'run_started', { recipe: 'heartbeat', task: 'Ask', effort: 'docs' });
  await add('r-wait', 2, 'waiting', { state: 'you' });
  await add('r-pay', 1, 'run_started', { recipe: 'heartbeat', task: 'Pay', effort: 'Pay' });
  await putNote(repo, 'ann', { scope: 'project:1', name: 'decisions', body: 'short', by: 1 });
  await putNote(repo, 'ann', { scope: 'agent:1', name: 'state', body: 'idle', by: 1 });
  const url = (q = '') => new URL(`http://x/api/x${q}`);
  const retire = (id: string, owner = 'ann') => deleteProject(repo, owner, id, new Date('2026-12-11T12:00:00Z'));

  assert.equal((await retire('9')).status, 404);
  assert.equal((await retire('1', 'bob')).status, 404, 'only the owner\'s');
  assert.equal((await retire('x')).status, 400);
  let r = await retire('1');
  assert.equal(r.status, 409, 'running and waiting tasks');
  assert.deepEqual((r.body as { runs: string[] }).runs, ['r-run', 'r-wait']);
  assert.match((r.body as { error: string }).error, /r-run, r-wait/);
  await add('r-run', 2, 'run_ended', { end: 'done' });
  r = await retire('1');
  assert.deepEqual((r.body as { runs: string[] }).runs, ['r-wait'], 'waiting on a person is not finished');
  await add('r-wait', 3, 'run_ended', { end: 'cancelled' });
  const start = { kind: 'start', recipe: 'heartbeat', task: 'one more', project: 'docs' };
  const { run_id } = (await postRequest(repo, 'ann', start)).body as { run_id: string };
  assert.deepEqual((await retire('1')).body, { error: `docs has tasks that aren't finished: ${run_id}. Stop them or let them end first`, runs: [run_id] }, 'a task about to start');
  const q = (await repo.pendingRequests('ann')).find((q) => q.run_id === run_id)!;
  await repo.markApplied('ann', q.id, 'never started');

  r = await retire('1');
  assert.deepEqual(r, { status: 200, body: { ok: true, retired_at: new Date('2026-12-11T12:00:00Z') } });
  assert.deepEqual(await deleteProject(repo, 'ann', '1'), r, 'retiring again changes nothing');
  assert.deepEqual(
    (await repo.pendingRequests('ann')).map((q) => [q.kind, (q.data as { agent_id?: number }).agent_id]),
    [['create_agent', 2], ['create_agent', 4]],
    'its agents still starting never get a session; the others\' requests stay',
  );

  const { projects } = (await getProjects(repo, 'ann')).body as { projects: Project[] };
  assert.deepEqual(projects.map((p) => p.name), ['Pay']);
  const { agents } = (await getAgents(repo, 'ann')).body as { agents: Agent[] };
  assert.deepEqual(agents.map((a) => a.id), [2, 4], 'its lead and builder are gone; Pay\'s lead and the chief stay');
  const t = (await getTree(repo, 'ann', new Date('2026-12-11T12:00:00Z'))).body as Tree;
  assert.deepEqual(t.projects.map((p) => p.effort), ['Pay'], 'its runs don\'t come back as an effort of their own');
  assert.equal(t.chief?.id, 4);

  const runs = ((await getRuns(repo, 'ann')).body as { runs: Run[] }).runs;
  assert.deepEqual(runs.filter((r) => r.effort === 'docs').map((r) => [r.run_id, r.status]), [['r-run', 'done'], ['r-wait', 'cancelled']]);
  assert.equal(((await getEvents(repo, 'ann', url('?run=r-wait'))).body as { events: EventRow[] }).events.length, 3);

  const notes = (scope: string) => getNotes(repo, 'ann', url(`?scope=${scope}`));
  assert.deepEqual(((await notes('project:1')).body as { notes: { name: string }[] }).notes.map((n) => n.name), ['decisions']);
  assert.deepEqual(((await notes('project:docs')).body as { scope: string }).scope, 'project:1');
  assert.deepEqual(((await notes('agent:1')).body as { notes: { name: string }[] }).notes.map((n) => n.name), ['state']);
  assert.equal((await getNote(repo, 'ann', '1', url())).status, 200);

  r = await postRequest(repo, 'ann', start);
  assert.deepEqual(r, { status: 409, body: { error: 'project docs is retired: it takes no new tasks' } });
  r = await postProject(repo, 'ann', { name: 'docs', brief: '' });
  assert.deepEqual(r, { status: 409, body: { error: 'docs belongs to a retired project: pick another name' } });
  assert.equal((await postProject(repo, 'ann', { name: 'Pay', brief: '' })).status, 409);
  assert.deepEqual((await postProject(repo, 'ann', { name: 'Pay', brief: '' })).body, { error: 'you already have a project named Pay' });
  assert.deepEqual(await postAgentSession(repo, 'ann', '3', { session_id: 's-3' }), { status: 409, body: { error: "the agent's project is retired" } });
  assert.equal((await postAgentSession(repo, 'ann', '2', { session_id: 's-2' })).status, 200);
});

// A hand-built run of a recipe: started at minute `at`, one turn per step,
// each `mins` long, then maybe ended.
function runLog(id: string, recipe: string, at: number, steps: [state: string, mins: number][], end?: string): EventRow[] {
  const t = (m: number) => new Date(Date.UTC(2026, 11, 1) + m * 60_000).toISOString();
  const rows: EventRow[] = [];
  const add = (type: string, data: Record<string, unknown>) => rows.push({ run_id: id, seq: rows.length + 1, type, data });
  add('run_started', { time: t(at), recipe, task: `task ${id}`, effort: '' });
  let m = at;
  steps.forEach(([state, mins], i) => {
    add('state_entered', { time: t(m), state });
    if (state === 'you') {
      add('waiting', { time: t(m), state });
      add('answer', { time: t(m + mins), state, outcome: 'go' });
    } else {
      add('turn_started', { time: t(m), turn: i + 1, state, role: state === 'checks' ? '' : 'builder', provider: 'jpow' });
      add('turn_finished', { time: t(m + mins), turn: i + 1, result: { status: 'completed', outcome: 'done' } });
    }
    m += mins;
  });
  if (end) add('run_ended', { time: t(m), end });
  return rows;
}

const dec = (day: number, h = 0) => new Date(Date.UTC(2026, 11, day, h));

test('workflow stats: median and p90, by nearest rank', () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(p90([]), null);
  assert.equal(p90([7]), 7);
  assert.equal(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 9);
  assert.equal(p90([10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 100]), 10);
  assert.equal(quantile([3, 1, 2], 1), 3);
});

test('workflow stats: success rate leaves running and waiting runs out', () => {
  assert.deepEqual(successRate(['succeeded', 'failed', 'cancelled', 'exhausted', 'running', 'waiting', 'succeeded']), { succeeded: 2, failed: 3, rate: 0.4 });
  assert.deepEqual(successRate(['running', 'waiting']), { succeeded: 0, failed: 0, rate: null });
});

test('workflow stats: a turn takes from its start to its finish, and a person\'s wait until the answer', () => {
  const log = runLog('a', 'build-review', 0, [['build', 10], ['checks', 2], ['you', 30], ['build', 4]], 'succeeded');
  assert.deepEqual(stepTimes(log), [
    { state: 'build', ms: 10 * 60_000 },
    { state: 'checks', ms: 2 * 60_000 },
    { state: 'you', ms: 30 * 60_000 },
    { state: 'build', ms: 4 * 60_000 },
  ]);
  const open = runLog('b', 'build-review', 0, [['build', 10]]).slice(0, -1); // the turn hasn't finished
  assert.deepEqual(stepTimes(open), []);
  assert.deepEqual(stepTimes([]), []);
});

test('workflow stats: one recipe\'s runs in the window, running ones in the count but not the rates or times', () => {
  const events = [
    ...runLog('r1', 'build-review', 0, [['build', 10], ['checks', 2]], 'succeeded'), // Dec 1, 12m
    ...runLog('r2', 'build-review', 60, [['build', 20], ['checks', 4]], 'failed'), // 24m
    ...runLog('r3', 'build-review', 120, [['build', 30]], 'succeeded'), // 30m
    ...runLog('r4', 'build-review', 180, [['build', 5]]), // still running
    ...runLog('r5', 'heartbeat', 0, [['beat', 1]], 'succeeded'), // another recipe
    ...runLog('old', 'build-review', -60 * 24 * 40, [['build', 999]], 'succeeded'), // 40 days before
  ];
  const now = dec(2);
  const s = workflowStats('build-review', events, windowSince('30d', now), now, undefined);
  assert.equal(s.runs, 4);
  assert.equal(s.running, 1);
  assert.equal(s.succeeded, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.success_rate, 2 / 3);
  assert.deepEqual(s.wall_ms, { median: 24 * 60_000, p90: 30 * 60_000 });
  assert.deepEqual(s.steps, [
    { state: 'build', runs: 4, median_ms: 15 * 60_000 },
    { state: 'checks', runs: 2, median_ms: 3 * 60_000 },
  ]);
  assert.deepEqual(
    s.latest.map((l) => [l.run_id, l.status, l.wall_ms]),
    [['r4', 'running', null], ['r3', 'succeeded', 30 * 60_000], ['r2', 'failed', 24 * 60_000], ['r1', 'succeeded', 12 * 60_000]],
  );
  assert.equal(runHref({ run_id: 'r3', name: 'fix-tabs', effort: 'Pay' }), '/?task=fix-tabs&project=Pay', 'a run with a name links by it');
  assert.equal(runHref({ run_id: 'r3', effort: '' }), '/?run=r3', 'else by its id');
  assert.equal(runHref(s.latest[0]), '/?task=task-r4&project=', 'every run has a name: an old one is given one');

  const later = new Date(Date.UTC(2026, 11, 8, 1, 30));
  const week = workflowStats('build-review', events, windowSince('7d', later), later, undefined);
  assert.deepEqual(week.latest.map((l) => l.run_id), ['r4', 'r3'], 'the 7d window starts Dec 1, 1:30');
  const all = workflowStats('build-review', events, windowSince('all', now), now, undefined);
  assert.equal(all.runs, 5);
  assert.equal(all.since, null);

  const many = Array.from({ length: 25 }, (_, i) => runLog(`m${i}`, 'x', i, [['build', 1]], 'succeeded')).flat();
  assert.equal(workflowStats('x', many, null, now, undefined).latest.length, 20);
});

test('workflow stats: interventions per merged PR, from the app\'s count or a feed, and none when it fails', () => {
  const events = [...runLog('r1', 'build-review', 0, [['build', 10]], 'succeeded'), ...runLog('r2', 'heartbeat', 0, [['beat', 1]], 'succeeded')];
  const now = dec(2);
  assert.deepEqual(workflowStats('build-review', events, null, now).interventions, { count: 0, merged_prs: 0, per_pr: null }, "the app's own count");
  let saw: string[] = [];
  const feed = (evs: EventRow[]) => {
    saw = [...new Set(evs.map((e) => e.run_id))];
    return { interventions: [{}, {}, {}], merged_prs: 2 };
  };
  assert.deepEqual(workflowStats('build-review', events, null, now, feed).interventions, { count: 3, merged_prs: 2, per_pr: 1.5 });
  assert.deepEqual(saw, ['r1'], 'only the recipe\'s runs');
  const none = () => ({ interventions: [{}], merged_prs: 0 });
  assert.deepEqual(workflowStats('build-review', events, null, now, none).interventions, { count: 1, merged_prs: 0, per_pr: null });
  const broken = () => {
    throw new Error('no data');
  };
  assert.equal(workflowStats('build-review', events, null, now, broken).interventions, null);
});

test('GET /api/workflows/stats: the caller\'s runs only, a window or a time, 404 for a workflow nobody has', async () => {
  const repo = memRepo();
  await putRecipes(repo, 'ann', recipeFixture);
  await post(repo, 'ann', runLog('a1', 'build-review', 0, [['build', 10]], 'succeeded'));
  await post(repo, 'bob', runLog('b1', 'build-review', 0, [['build', 10]], 'failed'));
  await post(repo, 'bob', runLog('b2', 'build-review', 5, [['build', 10]], 'failed'));
  const now = dec(2);
  const get = (owner: string, q: string) => getWorkflowStats(repo, owner, url(q), now, undefined);
  const ann = (await get('ann', 'recipe=build-review')).body as WorkflowStats;
  assert.deepEqual([ann.runs, ann.success_rate, ann.since], [1, 1, windowSince('30d', now)!.toISOString()]);
  assert.deepEqual(ann.latest.map((l) => l.run_id), ['a1']);
  const bob = await get('bob', 'recipe=build-review&since=all');
  assert.equal(bob.status, 200, 'runs without posted recipes still count');
  assert.deepEqual([(bob.body as WorkflowStats).runs, (bob.body as WorkflowStats).success_rate], [2, 0]);
  assert.equal(((await get('ann', `recipe=build-review&since=${encodeURIComponent('2026-12-01T00:01:00Z')}`)).body as WorkflowStats).runs, 0);
  assert.equal((await get('ann', 'recipe=build-review&since=yesterday')).status, 400);
  assert.equal((await get('carl', 'recipe=build-review')).status, 404);
  assert.equal((await get('ann', 'recipe=nope')).status, 404);
  await post(repo, 'ann', runLog('a2', 'retired', 0, [['build', 1]], 'succeeded'));
  const every = (await get('ann', '')).body as { workflows: WorkflowStats[] };
  assert.deepEqual(
    every.workflows.map((w) => [w.recipe, w.runs]),
    [...fixture.map((r) => [r.name, r.name === 'build-review' ? 1 : 0]), ['retired', 1]],
    'posted recipes, then ones only runs remember',
  );
});

test('recipes take their roles, with the agent, model and effort when set, and each state\'s actor', async () => {
  const repo = memRepo();
  const withRoles = {
    recipes: [
      {
        ...recipe('build-review'),
        states: recipe('build-review').states.map((s) => (s.kind === 'agent' ? { ...s, actor: s.name === 'review' ? 'reviewer' : 'builder' } : s)),
        roles: [
          { name: 'builder', provider: 'jpow', access: 'write' },
          { name: 'reviewer', provider: 'jpow', access: 'read', agent: 'claude-code', model: 'claude-fable-5-1', effort: 'high', model_provider: 'openrouter', fast: true },
        ],
      },
    ],
  };
  assert.equal((await putRecipes(repo, 'ann', withRoles)).status, 200);
  assert.deepEqual(await repo.recipes('ann'), withRoles.recipes);
  assert.deepEqual(recipe('build-review').roles?.map((r) => [r.name, r.provider, r.access]), [['builder', 'jpow', 'write'], ['reviewer', 'jpow', 'read']], 'what the conductor posts');
  const bare = { recipes: fixture.map(({ roles: _, ...r }) => ({ ...r, states: r.states.map(({ actor: __, ...s }) => s) })) };
  assert.equal((await putRecipes(repo, 'ann', bare)).status, 200, 'a conductor from before roles');
  assert.equal((await repo.recipes('ann'))[0].roles, undefined);
  const bad = { recipes: [{ ...withRoles.recipes[0], roles: [{ name: 'builder', fast: 'yes' }] }] };
  assert.equal((await putRecipes(repo, 'ann', bad)).status, 400);
  assert.equal((await putRecipes(repo, 'ann', { recipes: [{ ...withRoles.recipes[0], roles: [{ provider: 'jpow' }] }] })).status, 400, 'a role has a name');
});

test('the flow diagram places every state and draws every transition, loops included', () => {
  for (const r of [...fixture, { name: 'self', start: 'a', states: [{ name: 'a', kind: 'agent' as const, on: { again: 'a', ok: 'b' } }, { name: 'b', kind: 'final' as const, final: 'succeeded' }] }]) {
    const g = layout(r);
    assert.deepEqual(g.nodes.map((n) => n.name).sort(), r.states.map((s) => s.name).sort(), r.name);
    const drawn = g.edges.flatMap((e) => e.outcomes.map((o) => `${e.from} ${o} ${e.to}`)).sort();
    const want = r.states.flatMap((s) => Object.entries(s.on ?? {}).map(([o, to]) => `${s.name} ${o} ${to}`)).sort();
    assert.deepEqual(drawn, want, r.name);
    for (const n of g.nodes) {
      assert.ok(n.x >= 0 && n.y >= 0 && n.x + NODE_W <= g.width && n.y + NODE_H <= g.height, `${r.name}: ${n.name} is inside`);
    }
    const spots = new Set(g.nodes.map((n) => `${n.x},${n.y}`));
    assert.equal(spots.size, g.nodes.length, `${r.name}: no two states overlap`);
    for (const e of g.edges) assert.ok(!/NaN|Infinity/.test(e.path), e.path);
  }
  const g = layout(recipe('build-review'));
  const at = (n: string) => g.nodes.find((x) => x.name === n)!;
  assert.equal(at('build').layer, 0);
  assert.ok(at('build').start);
  assert.ok(at('you').escalate);
  assert.equal(at('checks').max, 5);
  assert.ok(at('review').layer > at('checks').layer, 'forward edges go right');
  const fixToOpenPR = g.edges.find((e) => e.from === 'fix' && e.to === 'open-pr')!;
  assert.ok(fixToOpenPR.back, 'the fix loop goes back');
  const self = layout({ start: 'a', states: [{ name: 'a', kind: 'agent', on: { again: 'a' } }] });
  assert.deepEqual(self.edges.map((e) => [e.from, e.to, e.back]), [['a', 'a', true]]);
  assert.deepEqual(layout({ start: '', states: [{ name: 'x', kind: 'human', on: { go: '' } }] }).edges, [], 'a recipe from before graphs');
  assert.deepEqual(layout({ start: '', states: [] }).nodes, []);
});

test('a lead stops a task through the API, and its stop is not a step-in', async () => {
  const repo = memRepo();
  await post(repo, 'ann', heartbeat.slice(0, 7)); // waiting in you
  const stop = { kind: 'stop', run_id: run, note: 'stuck on a flaky test', by: 'lead' };
  assert.equal((await postRequest(repo, 'bob', stop)).status, 404, 'only the owner\'s tasks');
  assert.equal((await postRequest(repo, 'ann', { ...stop, by: 'bob' })).status, 400);
  assert.equal((await postRequest(repo, 'ann', stop)).status, 202);
  assert.equal((await postRequest(repo, 'ann', stop)).status, 409, 'one stop at a time');
  const [q] = await repo.pendingRequests('ann');
  assert.deepEqual([q.kind, q.run_id, q.data], ['stop', run, { note: 'stuck on a flaky test', by: 'lead' }]);

  const done = memRepo();
  await post(done, 'ann', heartbeat);
  assert.equal((await postRequest(done, 'ann', stop)).status, 409, 'an ended task');

  const stopped = [
    ...(heartbeat.slice(0, 7) as EventRow[]),
    { run_id: run, seq: 8, type: 'run_ended', data: { time: '2099-01-01T00:00:00Z', end: 'cancelled', reason: 'stopped by the project\'s lead: stuck on a flaky test' } },
  ];
  assert.deepEqual(stepIns(stopped), []);
  assert.deepEqual(interventions(stopped, new Date(0), new Date('2099-01-02T00:00:00Z')).interventions.filter((i) => i.kind === 'interrupt'), []);
});

test('telling the lead a turn stalled neither moves the run nor adds a step', () => {
  const running = heartbeat.slice(0, 4) as EventRow[]; // mid-turn
  const last = running.at(-1)!;
  const told = { run_id: run, seq: last.seq + 1, type: 'lead_stalled', data: { time: '2099-01-01T00:00:00Z', turn: 1, reason: 'time', outcome: 'told' } };
  assert.deepEqual(history([...running, told]), history(running));
  assert.deepEqual(deriveRuns([...running, told]), deriveRuns(running));
});

test('taskSummary is the first sentence of a task, its boilerplate left out', () => {
  assert.equal(
    taskSummary('Make the task panel usable. Repo column/factory-exp-base, base main. Draft PR; never merge or mark ready.'),
    'Make the task panel usable.',
  );
  assert.equal(
    taskSummary('Task name: tree-names. In column/factory-exp-base (base main), give the tree\'s nodes short names. Keep it small.'),
    'Give the tree\'s nodes short names.',
  );
  assert.equal(taskSummary('In column/api (base main): fix the flaky\nretry test in pkg/x/y.go.\n\nThen open a PR.'), 'Fix the flaky retry test in pkg/x/y.go.');
  assert.equal(taskSummary('Task name: bump.'), '');
  assert.equal(taskSummary('Bump zod to 4.6.7 in app/package.json'), 'Bump zod to 4.6.7 in app/package.json');
  const long = taskSummary(`Task name: x. ${'word '.repeat(60)}end.`);
  assert.ok(long.length <= 120 && long.endsWith('word…'), long);
});

test('notebook templates: names, and bodies the briefing reads', () => {
  const t = Object.fromEntries(TEMPLATES.map((x) => [x.label, x]));
  assert.deepEqual(TEMPLATES.map((x) => [x.label, x.name]), [['Blank', ''], ['State', 'state'], ['Decision', 'decisions/'], ['Brief', 'brief'], ['Findings', 'findings']]);
  assert.equal(t.Blank.body('p'), '');
  assert.equal(t.State.body('ledger'), '# ledger state\n\n## Now\n\n## Next\n\n## Decisions\n');
  const d = parseDecision(t.Decision.body('p'));
  assert.equal(d?.status, 'open');
  assert.deepEqual(d?.options, ['a', 'b']);
  assert.equal(d?.recommend, 'a');
  assert.deepEqual(parseBrief(t.Brief.body('p')).map((l) => l.label), ['Goal', 'Now', 'Decided', 'Needs you', 'Next']);
  assert.deepEqual(briefStatus(t.Brief.body('p')), { text: '', you: false }, 'an empty brief needs nothing');
  assert.equal(t.Findings.body('p'), '# Findings\n\n- \n');
});

test('readable hides the desk and archived docs from the factory notebook', () => {
  const names = ['archive/briefing', 'archive/roadmap', 'desk', 'desk-done', 'now', 'working-with-charles', 'desktop'];
  assert.deepEqual(
    readable(names.map((name) => ({ name }))).map((n) => n.name),
    ['now', 'working-with-charles', 'desktop'],
  );
});
