import { ActivityList } from '@/components/activity-list';
import { AgentFrame } from '@/components/agent-frame';
import { AgentName } from '@/components/agent-name';
import { BriefCard } from '@/components/brief-card';
import { Notebook } from '@/components/notebook';
import { PanelModes } from '@/components/panel-modes';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { agentName, homeSession, type Agent, type BriefNote, type NoteInfo, type Project } from '@/lib/api';
import type { ActivityItem } from '@/lib/view';

// AgentPanel is one agent opened beside the page: its name, renamed in
// place, its role and project, and one mode at a time, Brief first: its
// brief (what it's after, doing, decided, needs and does next), its chat,
// its activity from the factory's records, and its notebook. tab opens a
// mode by name; otherwise the panel opens on the agent's last mode.
export function AgentPanel({
  agent,
  projects,
  notes,
  who,
  tab,
  brief,
  activity,
  now,
}: {
  agent: Agent;
  projects: Project[];
  notes: NoteInfo[];
  who: Record<string, string>;
  tab?: string;
  brief?: BriefNote;
  activity: ActivityItem[];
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
      <PanelModes
        storageKey={`agent:${agent.id}`}
        initial={tab}
        modes={[
          {
            value: 'brief',
            label: 'Brief',
            body: (
              <BriefCard
                body={brief?.body}
                at={brief?.updated_at}
                by={brief && who[brief.updated_by]}
                now={now}
                empty="No brief yet. It writes one in its notebook once it knows its focus."
                tall
                className="p-4"
              />
            ),
          },
          {
            value: 'chat',
            label: 'Chat',
            body: url ? (
              <AgentFrame key={url} href={url} title={name} fill className="min-h-0 flex-1 p-4" />
            ) : (
              <p className="p-4 text-paragraph-sm text-muted-foreground">Its chat shows here once the factory has started its session.</p>
            ),
          },
          { value: 'activity', label: 'Activity', body: <ActivityList items={activity} agentId={agent.id} projects={projects} now={now} /> },
          {
            value: 'notebook',
            label: 'Notebook',
            body: <Notebook key={agent.id} scope={`agent:${agent.id}`} notes={notes} who={who} />,
          },
        ]}
      />
    </>
  );
}
