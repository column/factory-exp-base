'use server';

import { revalidatePath } from 'next/cache';

import { newRunId, runIdPattern } from '@/lib/api';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

// The board and the inbox only record requests. The person's conductor
// applies them on its next tick.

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
  if (!runIdPattern.test(id)) throw new Error('bad run id');
  return id;
}

export async function startRun(form: FormData) {
  const recipe = field(form, 'recipe', 64);
  const task = field(form, 'task');
  if (!recipe || !task) throw new Error('a start needs a recipe and a task');
  await dbRepo.addRequest(await owner(), 'start', newRunId(), { recipe, task });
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
  revalidatePath('/inbox');
}

export async function stopRun(form: FormData) {
  await dbRepo.addRequest(await owner(), 'stop', runId(form), { note: field(form, 'note') });
  revalidatePath('/inbox');
  revalidatePath('/');
}
