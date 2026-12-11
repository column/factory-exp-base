import { UserPlus } from 'lucide-react';

import { newAgent } from '@/app/actions';
import { AgentFrame } from '@/components/agent-frame';
import { Button } from '@/components/ui/button';
import { homeSession, LEAD, type Agent, type Project } from '@/lib/api';

// LeadSlot is a project's lead agent, to talk to in place at full height.
// Without one there is a line to create it, when the person's repo has the
// lead role; a lead still starting can be started again, in case its start
// failed.
export function LeadSlot({ project, lead, canLead }: { project: Project; lead?: Agent; canLead: boolean }) {
  const url = homeSession(lead?.session_id);
  if (url) return <AgentFrame key={url} href={url} title={`${project.name} lead`} fill className="min-h-80 flex-1" />;
  return (
    <form action={newAgent} className="flex flex-wrap items-center gap-2 text-paragraph-sm text-muted-foreground">
      <input type="hidden" name="role" value={LEAD} />
      <input type="hidden" name="project" value={project.id} />
      <span>{lead ? 'Its lead is starting. Its chat shows here once it has a session.' : 'No lead yet.'}</span>
      {canLead ? (
        <Button type="submit" variant="secondary" size="sm">
          <UserPlus />
          {lead ? 'Start another' : 'Create lead'}
        </Button>
      ) : lead ? null : (
        <span>Add a lead role (agents/lead.md) to your repo to create one.</span>
      )}
    </form>
  );
}
