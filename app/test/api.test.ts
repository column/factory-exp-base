import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type EventRow,
  type Kind,
  type Recipes,
  type Repo,
  type RequestRow,
  getEvents,
  getInbox,
  getRecipes,
  getRequests,
  getRuns,
  newRunId,
  postApplied,
  postEvent,
  prUrl,
  putRecipes,
  runIdPattern,
} from '../lib/api';
import heartbeat from './heartbeat-events.json';

// memRepo is Repo the way the tables behave: (owner, run_id, seq) is unique,
// and every read is one owner's.
function memRepo(): Repo {
  const events: (EventRow & { owner: string })[] = [];
  const requests: (RequestRow & { owner: string })[] = [];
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

test('runs fold from events: waiting with its seq, answered, then ended', async () => {
  const repo = memRepo();
  // As the response sends them: JSON drops the fields left undefined.
  const runs = async (owner = 'ann') => JSON.parse(JSON.stringify((await getRuns(repo, owner)).body)).runs;

  await post(repo, 'ann', heartbeat.slice(0, 7));
  assert.deepEqual(await runs(), [
    { run_id: run, recipe: 'heartbeat', task: 'say hello', status: 'waiting', state: 'you', wait_seq: 7 },
  ]);
  await post(repo, 'ann', heartbeat.slice(7, 8));
  assert.deepEqual(await runs(), [
    { run_id: run, recipe: 'heartbeat', task: 'say hello', status: 'running', state: 'you' },
  ]);
  await post(repo, 'ann', heartbeat.slice(8));
  assert.deepEqual(await runs(), [
    { run_id: run, recipe: 'heartbeat', task: 'say hello', status: 'succeeded', state: 'done' },
  ]);
  assert.deepEqual(await runs('bob'), []);
});

test('a run shows the PR its last agent reported', async () => {
  const repo = memRepo();
  const finished = (seq: number, fields?: Record<string, string>) => ({
    run_id: 'r1',
    seq,
    type: 'turn_finished',
    data: { type: 'turn_finished', result: { status: 'completed', fields } },
  });
  await post(repo, 'ann', [finished(1, { pr: 'https://github.com/o/r/pull/7' }), finished(2)]);
  const { runs } = (await getRuns(repo, 'ann')).body as { runs: { pr?: string }[] };
  assert.equal(runs[0].pr, 'https://github.com/o/r/pull/7');
});

test('the inbox lists waiting runs with their outcomes and any answer already sent', async () => {
  const repo = memRepo();
  const recipes: Recipes = new Map();
  const waiting = async (owner = 'ann') =>
    ((await getInbox(repo, recipes, owner)).body as { runs: { outcomes: string[]; pending?: Kind }[] }).runs;
  await post(repo, 'ann', heartbeat.slice(0, 7));
  assert.deepEqual((await waiting())[0].outcomes, []);

  putRecipes(recipes, 'ann', {
    recipes: [{ name: 'heartbeat', states: ['beat', 'done', 'you'], outcomes: { you: ['again', 'done'] } }],
  });
  await repo.addRequest('ann', 'answer', run, { outcome: 'done', wait_seq: 7 });
  const [r] = await waiting();
  assert.deepEqual(r.outcomes, ['again', 'done']);
  assert.equal(r.pending, 'answer');
  assert.deepEqual(await waiting('bob'), []);
});

test('recipes are per owner and must be well formed', () => {
  const recipes: Recipes = new Map();
  const list = [{ name: 'heartbeat', states: ['beat'], outcomes: {} }];
  assert.equal(putRecipes(recipes, 'ann', { recipes: list }).status, 200);
  assert.deepEqual(getRecipes(recipes, 'ann').body, { recipes: list });
  assert.deepEqual(getRecipes(recipes, 'bob').body, { recipes: [] });
  assert.equal(putRecipes(recipes, 'ann', { recipes: [{ name: 'x' }] }).status, 400);
  assert.equal(putRecipes(recipes, 'ann', undefined).status, 400);
  assert.deepEqual(getRecipes(recipes, 'ann').body, { recipes: list });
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
