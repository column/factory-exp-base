import type { NoteInfo } from './api';

// readable are the factory notebook's docs the person reads: not the desk's
// plumbing, nor what has been archived.
export function readable<T extends Pick<NoteInfo, 'name'>>(notes: T[]): T[] {
  return notes.filter((n) => n.name !== 'desk' && n.name !== 'desk-done' && !n.name.startsWith('archive/'));
}
