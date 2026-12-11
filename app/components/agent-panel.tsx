import { AgentFrame } from '@/components/agent-frame';
import { AgentName } from '@/components/agent-name';
import { BriefCard } from '@/components/brief-card';
import { Notebook } from '@/components/notebook';
import { PanelTabs } from '@/components/panel-tabs';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { agentName, homeSession, type Agent, type BriefNote, type NoteInfo, type Project } from '@/lib/api';

// AgentPanel is one agent opened beside the page: its name, renamed in
// place, its role and project, and its brief first, the director's view:
// what it's after, doing, decided, needs and does next. Its chat and its
// notebook sit one click below, and fold away for the brief alone. tab
// opens the notebook first.
export function AgentPanel({
  agent,
  projects,
  notes,
  who,
  tab,
  brief,
  now,
}: {
  agent: Agent;
  projects: Project[];
  notes: NoteInfo[];
  who: Record<string, string>;
  tab?: string;
  brief?: BriefNote;
  now: Date;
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
      <BriefCard
        body={brief?.body}
        at={brief?.updated_at}
        by={brief && who[brief.updated_by]}
        now={now}
        empty="No brief yet. It writes one in its notebook once it knows its focus."
        className="border-b px-4 pb-3"
      />
      <PanelTabs
        foldable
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
