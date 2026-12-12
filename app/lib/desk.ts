// The desk's pure parts: the chief of staff's desk doc, its numbered items
// and Done, and the desk's items, doc and live, with their count. Imports
// stay relative and type-only so `npm test` compiles this file on its own.
import type { OpenDecision, PrCheck, Run } from './api';
import type { Waiting } from './view';

// DESK is what explicitly needs the person, as the chief of staff keeps it:
// the notebook doc factory/desk, a "## On the desk" numbered list and a
// "## What goes on the desk" rule.
export const DESK = { scope: 'factory', name: 'desk' };

// DESK_DONE is the PRs the person marked done on the desk, a JSON doc in the
// factory notebook ({"prs": [url, ...]}). The app can't tell when a PR is
// merged or closed, so a PR stays on the desk until then.
export const DESK_DONE = { scope: 'factory', name: 'desk-done' };

// DeskEntry is one numbered item under On the desk: its text, the lines it
// spans in the doc, and the PR it names, if any.
export type DeskEntry = { text: string; start: number; end: number; pr?: string };

// DeskBlock is a part of the desk doc as the page draws it: markdown, the
// list of numbered items with their Done buttons, or the rule section,
// folded, without its heading.
export type DeskBlock = { kind: 'markdown'; text: string } | { kind: 'items' } | { kind: 'rule'; text: string };

// DeskDoc is the desk doc read: its numbered items, and its blocks in order.
export type DeskDoc = { items: DeskEntry[]; blocks: DeskBlock[] };

// FACTORY_REPOS are the factory's own repos. Their PRs merge through the
// factory, so a run's PR there isn't on the desk.
export const FACTORY_REPOS = ['github.com/column/factory-exp-base', 'github.com/column/factory-exp-cyu'];

const factoryPr = (url: string) => FACTORY_REPOS.some((r) => url.startsWith(`https://${r}/`));

const PR = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?![\w/])/;

// prIn finds the first GitHub PR link in a line of markdown.
export const prIn = (text: string) => PR.exec(text)?.[0];

const lines = (text: string) => text.replace(/\r\n?/g, '\n').split('\n');

// headings finds each heading outside fences: its line, level and title.
function headings(ls: string[]): { at: number; level: number; title: string }[] {
  const out = [];
  let fenced = false;
  for (let i = 0; i < ls.length; i++) {
    if (/^\s*(```|~~~)/.test(ls[i])) fenced = !fenced;
    const h = !fenced && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(ls[i]);
    if (h) out.push({ at: i, level: h[1].length, title: h[2] });
  }
  return out;
}

// section is where the first heading matching title starts and ends: up
// to the next heading as big or bigger.
function section(ls: string[], title: RegExp): { start: number; end: number } | undefined {
  const hs = headings(ls);
  const i = hs.findIndex((h) => title.test(h.title));
  if (i < 0) return undefined;
  const next = hs.slice(i + 1).find((h) => h.level <= hs[i].level);
  return { start: hs[i].at, end: next ? next.at : ls.length };
}

const ON_DESK = /^on the desk\b/i;
const RULE = /^what goes on the desk\b/i;
const ITEM = /^(\d+)([.)])\s+(.*)$/;

// parseDesk reads the desk doc. An item is a numbered line at the margin
// under On the desk, with the indented lines after it.
export function parseDesk(text: string): DeskDoc {
  const ls = lines(text);
  const items: DeskEntry[] = [];
  const on = section(ls, ON_DESK);
  if (on) {
    let fenced = false;
    for (let i = on.start + 1; i < on.end; i++) {
      if (/^\s*(```|~~~)/.test(ls[i])) fenced = !fenced;
      const m = !fenced && ITEM.exec(ls[i]);
      if (!m) continue;
      let end = i + 1;
      for (let j = i + 1; j < on.end; j++) {
        if (/^\s+\S/.test(ls[j])) end = j + 1;
        else if (ls[j].trim()) break;
      }
      const body = [m[3], ...ls.slice(i + 1, end).map((l) => l.trim()).filter(Boolean)].join('\n');
      const pr = prIn(body);
      items.push({ text: body, start: i, end, ...(pr ? { pr } : {}) });
      i = end - 1;
    }
  }
  const rule = section(ls, RULE);
  const skip = new Set(items.flatMap((it) => Array.from({ length: it.end - it.start }, (_, k) => it.start + k)));
  const blocks: DeskBlock[] = [];
  let md: string[] = [];
  const flush = () => {
    if (md.join('').trim()) blocks.push({ kind: 'markdown', text: md.join('\n') });
    md = [];
  };
  for (let i = 0; i < ls.length; i++) {
    if (rule && i === rule.start) {
      flush();
      blocks.push({ kind: 'rule', text: ls.slice(rule.start + 1, rule.end).join('\n') });
      i = rule.end - 1;
      continue;
    }
    if (!skip.has(i)) md.push(ls[i]);
    if (on && i === on.start) {
      flush();
      blocks.push({ kind: 'items' });
    }
  }
  flush();
  return { items, blocks };
}

// deskKey names an item across versions of the desk doc: its bold title,
// or its first line, so renumbering and edits below the title don't make
// it new.
const deskKey = (text: string) => (/\*\*(.+?)\*\*/.exec(text)?.[1] ?? text.split('\n')[0]).trim().toLowerCase();

// newDeskItems counts the items first put on the desk between since and
// until, from the desk doc's versions, oldest first: an item is new when
// no version before it, back to the last one before since, had it.
export function newDeskItems(versions: { at: Date; body: string }[], since: Date, until: Date): number {
  const seen = new Set<string>();
  let n = 0;
  for (const v of versions) {
    if (v.at > until) break;
    for (const it of parseDesk(v.body).items) {
      const k = deskKey(it.text);
      if (!seen.has(k) && v.at >= since) n++;
      seen.add(k);
    }
  }
  return n;
}

// removeDeskItem takes the nth item (from 0) off the desk doc and numbers
// the rest again. It returns undefined when there is no such item.
export function removeDeskItem(text: string, n: number): string | undefined {
  const items = parseDesk(text).items;
  const gone = items[n];
  if (!gone) return undefined;
  const ls = lines(text);
  let k = 0;
  for (const it of items) {
    if (it === gone) continue;
    ls[it.start] = ls[it.start].replace(/^\d+/, String(++k));
  }
  ls.splice(gone.start, gone.end - gone.start);
  return ls.join('\n');
}

// DeskItem is one thing on the desk: a numbered item in the doc, a task
// waiting on the person, a PR ready to merge, or an open decision.
export type DeskItem =
  | { kind: 'doc'; index: number; text: string; pr?: string }
  | { kind: 'task'; run_id: string; name: string; effort: string; state: string; reason?: string; why?: string; href: string }
  | { kind: 'pr'; url: string; run_id: string; name: string; effort: string; pr_title?: string; needs?: string; approved?: boolean }
  | ({ kind: 'decision' } & OpenDecision);

// prNeeds is why a run's PR isn't ready, as the conductor's last pr_state
// says, or undefined when it is: mergeable, every check green and no
// unresolved review thread. One it hasn't read isn't ready either.
export function prNeeds(c: PrCheck | undefined): string | undefined {
  if (!c) return 'not checked yet';
  const why = [
    c.mergeable === 'CONFLICTING' ? 'conflicts with its base' : c.mergeable !== 'MERGEABLE' ? 'mergeable unknown' : '',
    c.checks !== 'green' ? `checks ${c.checks || 'unknown'}` : '',
    c.unresolved > 0 ? `${c.unresolved} unresolved thread${c.unresolved > 1 ? 's' : ''}` : '',
  ].filter(Boolean);
  return why.length ? why.join(', ') : undefined;
}

// deskItems puts the desk together: the doc's items, in its order, then
// tasks waiting on the person with no lead on them, or that a lead left for
// them, then PRs outside the factory's repos of runs that succeeded and
// aren't done, merged or closed on any run, then open decisions. A PR is ready only when it's
// green and conflict-free; others carry why they need work. A PR the doc
// names shows once, as the doc's item.
export function deskItems(d: {
  doc?: string;
  done?: string[];
  waiting: Waiting[];
  runs: Run[];
  decisions: OpenDecision[];
}): DeskItem[] {
  const entries = d.doc ? parseDesk(d.doc).items : [];
  const items: DeskItem[] = entries.map((e, index) => ({ kind: 'doc', index, text: e.text, ...(e.pr ? { pr: e.pr } : {}) }));
  for (const w of d.waiting) {
    if (w.pending || w.lead === 'asked') continue;
    items.push({
      kind: 'task',
      run_id: w.run_id,
      name: w.name,
      effort: w.effort,
      state: w.state,
      ...(w.reason ? { reason: w.reason } : {}),
      ...(w.why ? { why: w.why } : {}),
      href: `/?run=${encodeURIComponent(w.run_id)}`,
    });
  }
  const url = (r: Run) => (r.pr && prIn(r.pr) === r.pr.trim() ? r.pr.trim() : undefined);
  // A PR merged or closed on any run is off the desk, whichever run holds it.
  const seen = new Set([
    ...(d.done ?? []),
    ...entries.flatMap((e) => (e.pr ? [e.pr] : [])),
    ...d.runs.flatMap((r) => (r.pr_state && url(r) ? [url(r)!] : [])),
  ]);
  for (const r of [...d.runs].sort((a, b) => a.updated_at.localeCompare(b.updated_at))) {
    const u = url(r);
    if (r.status !== 'succeeded' || !u || factoryPr(u) || seen.has(u)) continue;
    seen.add(u);
    const needs = prNeeds(r.pr_check);
    items.push({ kind: 'pr', url: u, run_id: r.run_id, name: r.name, effort: r.effort, ...(r.pr_title ? { pr_title: r.pr_title } : {}), ...(needs ? { needs } : {}), ...(r.state === 'awaiting-merge' ? { approved: true } : {}) });
  }
  for (const x of d.decisions) items.push({ kind: 'decision', ...x });
  return items;
}

// DeskLine is a live item as the inbox draws it: a bold ask, linked when
// href is set, and one muted line of context. It never carries a task's
// prompt.
export type DeskLine = { ask: string; href?: string; context: string };

// deskLine draws a task waiting on the person or a live PR.
export function deskLine(x: Extract<DeskItem, { kind: 'task' | 'pr' }>): DeskLine {
  if (x.kind === 'task') return { ask: x.name || x.run_id, context: [x.effort, x.why ?? x.reason].filter(Boolean).join(' · ') };
  const m = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(x.url);
  return { ask: x.pr_title || (m ? `Sign off ${m[1]}#${m[2]}` : `Sign off ${x.url}`), href: x.url, context: [x.name || x.run_id, x.effort, x.approved ? 'reviewbot-approved, ready to merge' : undefined].filter(Boolean).join(' · ') };
}

// deskCount is the nav's badge: everything on the desk, doc and live.
export const deskCount = (items: DeskItem[]) => items.length;

// donePrs reads DESK_DONE's list; anything else reads as none.
export function donePrs(body: string | undefined): string[] {
  try {
    const prs = (JSON.parse(body ?? '') as { prs?: unknown }).prs;
    return Array.isArray(prs) ? prs.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}
