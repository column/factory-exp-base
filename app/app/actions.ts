'use server';

import { revalidatePath } from 'next/cache';

import { agentInput, LEAD, nameInput, projectInput, runIdPattern } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

// Answers, stops and new agents only record requests: the person's
// conductor applies them. Projects and agents' rows live in the app.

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
  revalidatePath('/');
}

export async function stopRun(form: FormData) {
  await dbRepo.addRequest(await owner(), 'stop', runId(form), { note: field(form, 'note') });
  revalidatePath('/');
}

// LEAD_HELLO is a new lead's first message when the person gives none.
const LEAD_HELLO = 'Read your brief, then say in two lines what you will decide on your own and what you will leave for me.';

// addProject makes a project, and its lead when the form asks for one.
export async function addProject(form: FormData) {
  const who = await owner();
  const p = projectInput(String(form.get('name') ?? ''), String(form.get('brief') ?? ''), String(form.get('repo') ?? ''));
  if (typeof p === 'string') throw new Error(p);
  const lead = form.get('lead') === 'on';
  if (lead && !(await dbRepo.roles(who)).includes(LEAD)) throw new Error(`no role ${LEAD} in your repo's agents/`);
  const id = await dbRepo.addProject(who, p.name, p.brief, p.repo);
  if (id === false) throw new Error(`you already have a project named ${p.name}`);
  // A lead that fails to start leaves the project without one, and its
  // lane offers Create lead.
  if (lead) await dbRepo.addAgent(who, LEAD, id, field(form, 'message') || LEAD_HELLO);
  revalidatePath('/');
}

// newAgent starts an agent: a row now, and a request the conductor applies
// by creating its session as the person.
export async function newAgent(form: FormData) {
  const who = await owner();
  const [roles, projects] = await Promise.all([dbRepo.roles(who), dbRepo.projects(who)]);
  const a = agentInput(field(form, 'role', 64), roles, field(form, 'project', 32), projects, field(form, 'message'));
  if (typeof a === 'string') throw new Error(a);
  await dbRepo.addAgent(who, a.role, a.projectId, a.message || (a.role === LEAD ? LEAD_HELLO : ''));
  revalidatePath('/');
}

// renameAgent names an agent, the way the agent itself does through PATCH
// /api/agents/:id. An empty name goes back to the one from its role and
// project.
export async function renameAgent(id: number, name: string) {
  const n = nameInput(name);
  if (n && typeof n === 'object') throw new Error(n.error);
  if (!(await dbRepo.renameAgent(await owner(), id, n))) throw new Error('no such agent');
  revalidatePath('/');
}
