// Briefs: the few lines each agent, project and the whole factory keep at
// the top of their notebook, a document named "brief" in their scope, so
// the person reads the state of things before any transcript. No imports,
// so server and client components and the tests all use it.
//
// An agent's or project's brief has five labelled lines, the factory's
// lines in priority order:
//
//   Goal: what it's trying to achieve
//   Now: what it's doing now
//   Decided: the last decision it made, and why
//   Needs you: what it needs from the person, or nothing
//   Next: its next step
//
// Anything else still reads: lines without a label show as they are.

export const BRIEF = 'brief';

export type BriefLine = { label?: string; text: string };

// Status is a brief in one line, for the tree: what it needs from the
// person when it needs something (you), else what it's doing now.
export type Status = { text: string; you: boolean };

const NOTHING = /^(nothing|none|no|n\/?a|-+|—|nothing (yet|now|right now|for now)|not yet|nothing needed)\.?$/i;

// parseBrief reads a brief's lines: "Label: text", or text alone. Markdown
// list marks and emphasis are dropped, and blank lines and headings
// skipped.
export function parseBrief(body: string): BriefLine[] {
  const out: BriefLine[] = [];
  for (let line of body.split('\n')) {
    line = line
      .trim()
      .replace(/^([-*+]|\d+[.)])\s+/, '')
      .replace(/\*\*|__/g, '')
      .trim();
    if (!line || /^#{1,6}\s/.test(line)) continue;
    const m = /^([A-Za-z][A-Za-z ']{0,24}?)\s*:\s+(.+)$/.exec(line);
    out.push(m ? { label: m[1].trim(), text: m[2].trim() } : { text: line });
  }
  return out;
}

// needs is the first thing a brief's "Needs you" lines ask of the person,
// if any; a line that says nothing, however marked up, asks nothing.
export function needs(lines: BriefLine[]): string | undefined {
  for (const l of lines) {
    if (!l.label || !/^needs( you| from you)?$/i.test(l.label)) continue;
    if (!NOTHING.test(l.text.replace(/^[`*_]+|[`*_]+$/g, '').trim())) return l.text;
  }
  return undefined;
}

// status is a brief in one line: what it needs from the person, else its
// Now line, else its first line.
export function status(body: string | undefined): Status | undefined {
  if (!body) return undefined;
  const lines = parseBrief(body);
  const need = needs(lines);
  if (need) return { text: need, you: true };
  const now = lines.find((l) => l.label && /^(now|doing|moving)$/i.test(l.label)) ?? lines[0];
  return now ? { text: now.text, you: false } : undefined;
}

// Glance is a project at a glance, for the top of its panel: what needs the
// person (the brief's ask, and tasks waiting on them), then what's going on
// (its Now line and run counts, zero parts left out).
export type Glance = { need?: string; waiting: { run_id: string; name: string }[]; now?: string; counts: string };

export function glance(body: string | undefined, runs: { run_id: string; name: string; status: string }[]): Glance {
  const lines = body ? parseBrief(body) : [];
  const count = (s: string) => runs.filter((r) => r.status === s).length;
  return {
    need: needs(lines),
    waiting: runs.filter((r) => r.status === 'waiting').map(({ run_id, name }) => ({ run_id, name })),
    now: lines.find((l) => l.label && /^(now|doing|moving)$/i.test(l.label))?.text,
    counts: (['running', 'waiting'] as const)
      .map((s) => [count(s), s] as const)
      .filter(([n]) => n)
      .map(([n, s]) => `${n} ${s}`)
      .join(' · '),
  };
}
