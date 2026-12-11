'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  agentInput,
  deleteNote,
  deleteProject,
  getNote,
  getNoteHistory,
  LEAD,
  LEAD_HELLO,
  nameInput,
  patchNote,
  postDeskDone,
  postRequest,
  projectInput,
  putNote,
  runIdPattern,
  takenName,
  type Note,
  type NoteFormat,
  type NoteVersion,
} from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

// Answers, stops and new agents only record requests: the person's
// conductor applies them. Projects and agents' rows live in the app. Each
// action refreshes every page, since both show the same factory.

async function owner(): Promise<string> {
  const session = await getCurrentSession();
  if (!session) throw new Error('no signed-in user');
  return session.user;
}

function field(form: FormData, name: string, max = 4000): string {
  const v = String(form.get(name) ?? '').trim();
  if (v.length > max) throw new Error(`${name} is longer than ${max} characters`);
  return v;
}

function runId(form: FormData): string {
  const id = field(form, 'run_id');
  if (!runIdPattern.test(id)) throw new Error('bad task id');
  return id;
}

// answerRun carries the seq of the wait it answers, so the conductor can
// drop an answer the run has moved past.
export async function answerRun(form: FormData) {
  const outcome = field(form, 'outcome', 64);
  const waitSeq = Number(form.get('wait_seq'));
  if (!outcome || !Number.isSafeInteger(waitSeq) || waitSeq < 1) {
    throw new Error('an answer needs an outcome and the wait it answers');
  }
  await dbRepo.addRequest(await owner(), 'answer', runId(form), {
    outcome,
    note: field(form, 'note'),
    wait_seq: waitSeq,
  });
  revalidatePath('/', 'layout');
}

export async function stopRun(form: FormData) {
  await dbRepo.addRequest(await owner(), 'stop', runId(form), { note: field(form, 'note') });
  revalidatePath('/', 'layout');
}


// addProject makes a project and its lead together: the person talks to a
// project through its lead.
export async function addProject(form: FormData) {
  const who = await owner();
  const p = projectInput(String(form.get('name') ?? ''), String(form.get('brief') ?? ''), String(form.get('repo') ?? ''));
  if (typeof p === 'string') throw new Error(p);
  if (!(await dbRepo.roles(who)).includes(LEAD)) throw new Error(`add a ${LEAD} role (agents/${LEAD}.md) to your repo first`);
  const lead = { role: LEAD, message: field(form, 'message') || LEAD_HELLO };
  if ((await dbRepo.addProject(who, p.name, p.brief, p.repo, lead)) === false) {
    throw new Error(await takenName(dbRepo, who, p.name));
  }
  revalidatePath('/', 'layout');
}

// newAgent starts an agent: a row now, and a request the conductor applies
// by creating its session as the person.
export async function newAgent(form: FormData) {
  const who = await owner();
  const [roles, projects] = await Promise.all([dbRepo.roles(who), dbRepo.projects(who)]);
  const a = agentInput(field(form, 'role', 64), roles, field(form, 'project', 32), projects, field(form, 'message'));
  if (typeof a === 'string') throw new Error(a);
  await dbRepo.addAgent(who, a.role, a.projectId, a.message || (a.role === LEAD ? LEAD_HELLO : ''));
  revalidatePath('/', 'layout');
}

// renameAgent names an agent, the way the agent itself does through PATCH
// /api/agents/:id. An empty name goes back to the one from its role and
// project.
export async function renameAgent(id: number, name: string) {
  const n = nameInput(name);
  if (n && typeof n === 'object') throw new Error(n.error);
  if (!(await dbRepo.renameAgent(await owner(), id, n))) throw new Error('no such agent');
  revalidatePath('/', 'layout');
}

// The notebook from the pages: the same handlers agents call through the
// API, as the person. Each returns what the API would, or an error to show.

type Failed = { error: string };

const failed = (r: { status: number; body: unknown }): Failed | undefined =>
  r.status >= 400 ? { error: (r.body as Failed).error ?? 'something went wrong' } : undefined;

const url = (q = '') => new URL(`http://app/${q}`);

export async function readNote(id: number, version?: number): Promise<(Note & { action?: NoteVersion['action'] }) | Failed> {
  const r = await getNote(dbRepo, await owner(), String(id), url(version ? `?version=${version}` : ''));
  return failed(r) ?? (r.body as Note);
}

export async function noteHistory(id: number): Promise<NoteVersion[] | Failed> {
  const r = await getNoteHistory(dbRepo, await owner(), String(id));
  return failed(r) ?? (r.body as { versions: NoteVersion[] }).versions;
}

// writeNote writes a document by id on top of base, or makes a new one by
// scope and name: never over one that has the name already.
export async function writeNote(
  target: { id: number; base?: number } | { scope: string; name: string },
  format: NoteFormat,
  body: string,
): Promise<{ id: number; version: number } | Failed> {
  const w = 'id' in target ? { id: target.id, base_version: target.base } : { ...target, base_version: 0 };
  const r = await putNote(dbRepo, await owner(), { ...w, format, body, by: 'person' });
  revalidatePath('/', 'layout');
  return failed(r) ?? (r.body as { id: number; version: number });
}

export async function renameNote(id: number, name: string, base: number): Promise<{ version: number } | Failed> {
  const r = await patchNote(dbRepo, await owner(), String(id), { name, base_version: base, by: 'person' });
  revalidatePath('/', 'layout');
  return failed(r) ?? (r.body as { version: number });
}

export async function removeNote(id: number, base: number): Promise<{ ok: true } | Failed> {
  const r = await deleteNote(dbRepo, await owner(), String(id), url(`?base_version=${base}`));
  revalidatePath('/', 'layout');
  return failed(r) ?? { ok: true };
}

// decide settles a decision doc the way POST /api/requests does: it marks
// the doc decided and records the request that tells the project's lead.
export async function decide(d: {
  project: string;
  note_id: number;
  note_version: number;
  choice: string;
  note: string;
}): Promise<{ ok: true } | Failed> {
  const r = await postRequest(dbRepo, await owner(), { kind: 'decide', ...d });
  revalidatePath('/', 'layout');
  return failed(r) ?? { ok: true };
}

// deskDone takes an item off the desk: the desk doc's nth numbered item, on
// top of the version the page read, or a live PR.
export async function deskDone(d: { item: number; base_version: number } | { pr: string }): Promise<{ ok: true } | Failed> {
  const r = await postDeskDone(dbRepo, await owner(), d);
  revalidatePath('/', 'layout');
  return failed(r) ?? { ok: true };
}

// retireProject retires a project through the same handler as DELETE
// /api/projects/:id, then goes back to the Chief of staff page, closing its panel.
// It returns the refusal to show, such as the tasks still running.
export async function retireProject(id: number): Promise<Failed> {
  const r = await deleteProject(dbRepo, await owner(), String(id));
  const f = failed(r);
  if (f) return f;
  revalidatePath('/', 'layout');
  redirect('/');
}
