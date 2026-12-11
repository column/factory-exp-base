import { AgentFrame } from '@/components/agent-frame';
import { AgentName } from '@/components/agent-name';
import { Notebook } from '@/components/notebook';
import { PanelTabs } from '@/components/panel-tabs';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { agentName, homeSession, type Agent, type NoteInfo, type Project } from '@/lib/api';

// AgentPanel is one agent opened beside the page: its name, renamed in
// place, its role and project, and its chat and its notebook. tab opens the
// notebook first.
export function AgentPanel({
  agent,
  projects,
  notes,
  who,
  tab,
}: {
  agent: Agent;
  projects: Project[];
  notes: NoteInfo[];
  who: Record<string, string>;
  tab?: string;
}) {
  const url = homeSession(agent.session_id);
  const project = projects.find((p) => p.id === agent.project_id);
  const name = agentName(agent, projects);
  return (
    <>
      <SheetHeader className="gap-1 pr-12 pb-2">
        <SheetTitle className="flex text-headline-sm">
          <AgentName key={name} id={agent.id} name={name} />
        </SheetTitle>
        <SheetDescription>
          {agent.role.replace(/[_-]+/g, ' ')}
          {project ? ` · ${project.name}` : ''}
          {url ? '' : ' · starting'}
        </SheetDescription>
      </SheetHeader>
      <PanelTabs
        initial={tab}
        views={[
          {
            value: 'chat',
            label: 'Chat',
            body: url ? (
              <AgentFrame key={url} href={url} title={name} fill className="min-h-0 flex-1 p-4" />
            ) : (
              <p className="p-4 text-paragraph-sm text-muted-foreground">Its chat shows here once the factory has started its session.</p>
            ),
          },
          {
            value: 'notebook',
            label: notes.length ? `Notebook · ${notes.length}` : 'Notebook',
            body: <Notebook key={agent.id} scope={`agent:${agent.id}`} notes={notes} who={who} />,
          },
        ]}
      />
    </>
  );
}
