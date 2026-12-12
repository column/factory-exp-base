import { AgentFrame } from '@/components/agent-frame';
import { BriefCard } from '@/components/brief-card';
import { Notebook } from '@/components/notebook';
import { PanelModes } from '@/components/panel-modes';
import { RetireProject } from '@/components/retire-project';
import { TaskList } from '@/components/task-list';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { homeSession, type Agent, type BriefNote, type NoteInfo, type Project, type Run } from '@/lib/api';

// ProjectPanel is a project opened beside the page: what it's for, its lead
// and repo, and one mode at a time, Brief first: its brief as its lead keeps
// it, the lead's chat, its tasks, and its notebook. leadName is the lead's
// name, renamed in place; tab opens a mode by name, else the panel opens
// on the project's last mode. Its ... menu retires it.
export function ProjectPanel({
  project,
  lead,
  leadName,
  notes,
  who,
  brief,
  runs,
  older,
  now,
  tab,
}: {
  project: Project;
  lead?: Agent;
  leadName?: React.ReactNode;
  notes: NoteInfo[];
  who: Record<string, string>;
  brief?: BriefNote;
  runs: Run[];
  older: number;
  now: Date;
  tab?: string;
}) {
  const url = homeSession(lead?.session_id);
  return (
    <>
      <SheetHeader className="gap-0.5 pr-11 pb-1">
        <div className="flex items-center gap-2">
          <SheetTitle className="min-w-0 flex-1 truncate text-headline-sm">{project.name}</SheetTitle>
          <RetireProject id={project.id} name={project.name} />
        </div>
        {project.brief ? (
          <SheetDescription className="truncate" title={project.brief}>
            {project.brief}
          </SheetDescription>
        ) : null}
        <p className="flex min-w-0 items-center gap-1 truncate text-paragraph-sm text-muted-foreground">
          {leadName ?? 'No lead'}
          {project.repo ? (
            <>
              <span>·</span>
              <a href={`https://github.com/${project.repo}`} target="_blank" rel="noreferrer" className="truncate hover:text-foreground">
                {project.repo}
              </a>
            </>
          ) : null}
        </p>
      </SheetHeader>
      <PanelModes
        storageKey={`project:${project.id}`}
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
                empty="No project brief yet. Its lead keeps one in the notebook."
                tall
                className="p-4"
              />
            ),
          },
          {
            value: 'lead',
            label: 'Lead chat',
            body: url ? (
              <AgentFrame key={url} href={url} title={`${project.name} lead`} fill className="min-h-0 flex-1" />
            ) : (
              <p className="p-4 text-paragraph-sm text-muted-foreground">
                {lead ? 'Its lead is starting. Its chat shows here once it has a session.' : 'This project has no lead.'}
              </p>
            ),
          },
          {
            value: 'tasks',
            label: 'Tasks',
            body: <TaskList runs={runs} older={older} now={now} />,
          },
          {
            value: 'notebook',
            label: 'Notebook',
            body: <Notebook key={project.id} scope={`project:${project.id}`} notes={notes} who={who} />,
          },
        ]}
      />
    </>
  );
}
