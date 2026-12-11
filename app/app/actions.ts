'use server';

import { revalidatePath } from 'next/cache';

import { leadInput, newRunId, projectInput, runIdPattern } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

// Starts, answers and stops only record requests: the person's conductor
// applies them. Projects and their leads live in the app.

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

// startRun starts a task: a run of a recipe, filed under a project, whose
// name becomes the run's effort.
export async function startRun(form: FormData) {
  const who = await owner();
  const recipe = field(form, 'recipe', 64);
  const task = field(form, 'task');
  const effort = field(form, 'project', 64);
  if (!recipe || !task) throw new Error('a task needs a workflow and what to do');
  if (effort && !(await dbRepo.projects(who)).some((p) => p.name === effort)) {
    throw new Error(`no project ${effort}`);
  }
  await dbRepo.addRequest(who, 'start', newRunId(), { recipe, task, effort });
  revalidatePath('/');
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

export async function addProject(form: FormData) {
  const p = projectInput(String(form.get('name') ?? ''), String(form.get('brief') ?? ''));
  if (typeof p === 'string') throw new Error(p);
  if (!(await dbRepo.addProject(await owner(), p.name, p.brief))) {
    throw new Error(`you already have a project named ${p.name}`);
  }
  revalidatePath('/');
}

export async function setLead(form: FormData) {
  const id = Number(form.get('project'));
  const lead = leadInput(String(form.get('lead') ?? ''));
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('bad project');
  if (typeof lead === 'string') throw new Error(lead);
  if (!(await dbRepo.setLead(await owner(), id, lead.session))) throw new Error('no such project');
  revalidatePath('/');
}
