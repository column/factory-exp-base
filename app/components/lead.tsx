import { ArrowUpRight, UserPlus } from 'lucide-react';

import { newAgent } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { homeSession, LEAD, type Agent } from '@/lib/api';

// Lead shows a project's lead agent with a link to its session in Home, or
// offers to create one when the person's repo has the lead role. A lead
// still starting can be replaced, in case its start failed (Needs you says
// so).
export function Lead({ project, lead, canLead }: { project: number; lead?: Agent; canLead: boolean }) {
  const url = homeSession(lead?.session_id);
  if (url) {
    return (
      <Button asChild variant="secondary" size="xs">
        <a href={url} target="_blank" rel="noreferrer" title={lead?.session_id ?? undefined}>
          Open lead
          <ArrowUpRight />
        </a>
      </Button>
    );
  }
  if (!canLead) return lead ? <span>Lead starting</span> : null;
  return (
    <form action={newAgent} className="flex items-center gap-2">
      {lead ? <span>Lead starting</span> : null}
      <input type="hidden" name="role" value={LEAD} />
      <input type="hidden" name="project" value={project} />
      <Button type="submit" variant="muted" size="xs">
        <UserPlus />
        {lead ? 'Start another' : 'Create lead'}
      </Button>
    </form>
  );
}
