// Keyboard shortcuts, as pure logic: whether a key is the page's to take
// (ignored), what a key does after the ones before it (step), and what the
// palette searches (paletteItems). components/shortcuts.tsx does the rest.
// Relative imports, so `npm test` reaches it.
import type { Project, Run } from './api';
import { agentLink, APP_URL, projectLink, taskLink } from './names';

export type Action = 'palette' | 'help' | 'chief' | 'inbox' | 'tree' | 'next' | 'prev' | 'close' | 'collapse';

export type KeyLike = { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean };

// Focus is the element with focus, as much of it as the guard reads.
export type Focus = { tagName: string; isContentEditable?: boolean } | null | undefined;

// SEQUENCE_MS is how long a g waits for its second key.
export const SEQUENCE_MS = 1000;

// KEYS are the keys, for the ? dialog.
export const KEYS: [string, string][] = [
  ['⌘/ctrl K', 'search'],
  ['g c', 'chief of staff'],
  ['g i', 'inbox'],
  ['g t', 'tree'],
  ['j / k', 'next / previous node'],
  ['Enter', 'open'],
  ['Esc', 'close'],
  ['[', 'fold the tree'],
  ['1–9', 'panel tab'],
  ['?', 'keys'],
];

// ignored says a key is not ours: focus is in a field, a contenteditable or
// a frame (the Home chat), or another dialog is open.
export function ignored(active: Focus, otherDialog: boolean): boolean {
  if (otherDialog) return true;
  if (!active) return false;
  return active.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT|IFRAME)$/i.test(active.tagName);
}

// dialogs selects an open dialog that holds the keys: any but the side
// panel (SideSheet) and those the except selectors match.
export function dialogs(...except: string[]): string {
  const not = ['[data-side-panel]', ...except].map((s) => `:not(${s})`).join('');
  return `[role=dialog]${not}, [role=alertdialog]`;
}

// Seq is a sequence under way: when its g was pressed.
export type Seq = { g?: number };

const AFTER_G: Record<string, Action> = { c: 'chief', i: 'inbox', t: 'tree' };
const SINGLE: Record<string, Action> = { j: 'next', k: 'prev', Escape: 'close', '[': 'collapse', '?': 'help' };

// step takes a key at now and gives the next state and what the key does,
// if anything. Modifiers make a key do nothing, but cmd or ctrl-k. A g
// waits SEQUENCE_MS for c, i or t; any other key, held one too, ends the
// wait.
export function step(seq: Seq, e: KeyLike, now: number): { seq: Seq; action?: Action } {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') return { seq: {}, action: 'palette' };
  if (e.metaKey || e.ctrlKey || e.altKey) return { seq: {} };
  if (seq.g !== undefined && now - seq.g <= SEQUENCE_MS && AFTER_G[e.key]) return { seq: {}, action: AFTER_G[e.key] };
  if (e.key === 'g') return { seq: { g: now } };
  return { seq: {}, action: SINGLE[e.key] };
}

export type Item = { name: string; kind: 'task' | 'project' | 'agent'; href: string };

// local is a link into the tree on this app, from its absolute one.
const local = (link: string) => `/${link.slice(APP_URL.length)}`;

// paletteItems are what the palette searches, each with its deep link:
// projects, agents, then tasks, newest first.
export function paletteItems(
  runs: Pick<Run, 'name' | 'effort'>[],
  projects: Pick<Project, 'name'>[],
  agents: { id: number; name: string }[],
): Item[] {
  return [
    ...projects.map((p): Item => ({ name: p.name, kind: 'project', href: local(projectLink(p.name)) })),
    ...agents.map((a): Item => ({ name: a.name, kind: 'agent', href: local(agentLink(a.id)) })),
    ...[...runs].reverse().map((r): Item => ({ name: r.name, kind: 'task', href: local(taskLink(r.name, r.effort)) })),
  ];
}
