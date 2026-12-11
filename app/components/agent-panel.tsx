import { AgentFrame } from '@/components/agent-frame';
import { AgentName } from '@/components/agent-name';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { agentName, homeSession, type Agent, type Project } from '@/lib/api';

// AgentPanel is one agent opened beside the page: its name, renamed in
// place, its role and project, and its chat.
export function AgentPanel({ agent, projects }: { agent: Agent; projects: Project[] }) {
  const url = homeSession(agent.session_id);
  const project = projects.find((p) => p.id === agent.project_id);
  const name = agentName(agent, projects);
  return (
    <>
      <SheetHeader className="gap-1 border-b pr-12">
        <SheetTitle className="flex text-headline-sm">
          <AgentName key={name} id={agent.id} name={name} />
        </SheetTitle>
        <SheetDescription>
          {agent.role.replace(/[_-]+/g, ' ')}
          {project ? ` · ${project.name}` : ''}
          {url ? '' : ' · starting'}
        </SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col p-4">
        {url ? (
          <AgentFrame key={url} href={url} title={name} fill className="min-h-0 flex-1" />
        ) : (
          <p className="text-paragraph-sm text-muted-foreground">Its chat shows here once the factory has started its session.</p>
        )}
      </div>
    </>
  );
}
