// A task's one-line summary, for under its name. Plain functions with
// relative imports, so `npm test` reaches them.

// SUMMARY_MAX is about how long a summary runs before it is cut.
export const SUMMARY_MAX = 120;

// taskSummary is the first sentence of a task's text, with the boilerplate
// that starts many tasks ("Task name: x." and "In column/<repo> (base <b>),")
// left out, on one line and cut at a word near max characters.
export function taskSummary(task: string, max = SUMMARY_MAX): string {
  let text = task
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^task name:\s*\S+?\.(\s+|$)/i, '')
    .replace(/^in [\w.-]+\/[\w.-]+(\s*\(base [^)]*\))?\s*[,:]\s*/i, '');
  // The first sentence ends at . ! or ? followed by a space, so a version
  // number or a file name such as run-panel.tsx doesn't end it.
  const end = /[.!?](\s|$)/.exec(text);
  if (end) text = text.slice(0, end.index + 1);
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}
