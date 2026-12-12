import { BRIEF } from './brief';
import { DECISIONS } from './briefing';

export type Template = { label: string; name: string; body: (scope: string) => string };

// TEMPLATES are the notebook's starting points for a new document: the
// name it prefills and the body it's made with. The decision and brief
// bodies are what parseDecision and parseBrief read.
export const TEMPLATES: Template[] = [
  { label: 'Blank', name: '', body: () => '' },
  { label: 'State', name: 'state', body: (scope) => `# ${scope} state\n\n## Now\n\n## Next\n\n## Decisions\n` },
  {
    label: 'Decision',
    name: DECISIONS,
    body: () => '---\nstatus: open\noptions: [a, b]\nrecommend: a\n---\n# Decision: \n\n## Options\n\n## Recommendation\n',
  },
  { label: 'Brief', name: BRIEF, body: () => 'Goal: \nNow: \nDecided: \nNeeds you: nothing\nNext: ' },
  { label: 'Findings', name: 'findings', body: () => '# Findings\n\n- \n' },
];
