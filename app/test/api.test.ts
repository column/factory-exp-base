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
import { RECENT, activity, health, lanes, needsYou, span, tree, type Tree } from '../lib/view';
import { NODE_H, NODE_W, layout } from '../lib/graph';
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
    async projects(owner) {
      return projects.filter((p) => p.owner === owner).map(strip);
    },
    async addProject(owner, name, brief, repo, lead) {
      if (projects.some((p) => p.owner === owner && p.name === name)) return false;
      projects.push({ owner, id: projects.length + 1, name, brief, repo, created_at: new Date() });
      if (lead) await this.addAgent(owner, lead.role, projects.length, lead.message);
      return projects.length;
    },
    async agents(owner) {
      return agents.filter((a) => a.owner === owner).map(strip);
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
    async writeNote(owner, w) {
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
    run_id: id, recipe: 'heartbeat', task: id, effort, status, state: 'beat',
    started_at: updated, updated_at: updated, turns: 1, trail: ['beat'],
  });
  const old = new Date(now.getTime() - RECENT - 1000).toISOString();
  const project = (id: number, name: string, created: string): Project => ({
    id, name, brief: '', repo: null, created_at: new Date(created),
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
  assert.deepEqual([q.kind, q.run_id, q.data], ['start', run_id, { recipe: 'heartbeat', task: 'say hello', effort: 'docs', repo: 'column/factory-exp-cyu', by: 'lead' }]);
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
  assert.equal(runHref({ run_id: 'r3', name: 'fix-tabs' }), '/?task=fix-tabs', 'a run with a name links by it');
  assert.equal(runHref(s.latest[0]), '/?run=r4');

  const later = new Date(Date.UTC(2026, 11, 8, 1, 30));
  const week = workflowStats('build-review', events, windowSince('7d', later), later, undefined);
  assert.deepEqual(week.latest.map((l) => l.run_id), ['r4', 'r3'], 'the 7d window starts Dec 1, 1:30');
  const all = workflowStats('build-review', events, windowSince('all', now), now, undefined);
  assert.equal(all.runs, 5);
  assert.equal(all.since, null);

  const many = Array.from({ length: 25 }, (_, i) => runLog(`m${i}`, 'x', i, [['build', 1]], 'succeeded')).flat();
  assert.equal(workflowStats('x', many, null, now, undefined).latest.length, 20);
});

test('workflow stats: interventions per merged PR when the app counts them, and none otherwise', () => {
  const events = [...runLog('r1', 'build-review', 0, [['build', 10]], 'succeeded'), ...runLog('r2', 'heartbeat', 0, [['beat', 1]], 'succeeded')];
  const now = dec(2);
  assert.equal(workflowStats('build-review', events, null, now, undefined).interventions, null, 'no interventions route');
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
  const fixToChecks = g.edges.find((e) => e.from === 'fix' && e.to === 'checks')!;
  assert.ok(fixToChecks.back, 'the fix loop goes back');
  const self = layout({ start: 'a', states: [{ name: 'a', kind: 'agent', on: { again: 'a' } }] });
  assert.deepEqual(self.edges.map((e) => [e.from, e.to, e.back]), [['a', 'a', true]]);
  assert.deepEqual(layout({ start: '', states: [{ name: 'x', kind: 'human', on: { go: '' } }] }).edges, [], 'a recipe from before graphs');
  assert.deepEqual(layout({ start: '', states: [] }).nodes, []);
});
