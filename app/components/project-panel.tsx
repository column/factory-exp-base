import { ArrowUpRight } from 'lucide-react';

import { AgentFrame } from '@/components/agent-frame';
import { BriefCard } from '@/components/brief-card';
import { Notebook } from '@/components/notebook';
import { PanelModes } from '@/components/panel-modes';
import { RunRow } from '@/components/run-row';
import { RetireProject } from '@/components/retire-project';
import { TaskList } from '@/components/task-list';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { glance } from '@/lib/brief';
import { homeSession, type Agent, type BriefNote, type NoteInfo, type Project, type Run } from '@/lib/api';

// ProjectPanel is a project opened beside the page: what it's for, its lead
// and repo, and one mode at a time, Brief first: its brief as its lead keeps
// it, the lead's chat, its tasks, and its notebook. leadName is the lead's
// name, renamed in place; tab opens a mode by name, else the panel opens
// on the project's last mode. Retire takes the project out of the factory
// once its tasks have finished.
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
      <SheetHeader className="gap-1 pr-12 pb-2">
        <SheetTitle className="text-headline-sm">{project.name}</SheetTitle>
        {project.brief ? <SheetDescription className="line-clamp-2">{project.brief}</SheetDescription> : null}
        <div className="flex flex-wrap items-center gap-3 text-paragraph-sm text-muted-foreground">
          {leadName ? <span className="flex items-center gap-1">Lead: {leadName}</span> : <span>No lead</span>}
          {project.repo ? (
            <a
              href={`https://github.com/${project.repo}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 text-primary hover:underline"
            >
              {project.repo}
              <ArrowUpRight className="size-3.5" />
            </a>
          ) : null}
          <span className="ml-auto">
            <RetireProject id={project.id} name={project.name} />
          </span>
        </div>
      </SheetHeader>
      <StatusStrip body={brief?.body} runs={runs} />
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
              <AgentFrame key={url} href={url} title={`${project.name} lead`} fill className="min-h-0 flex-1 p-4" />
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

// StatusStrip leads the panel: what needs the person, marked, then what's
// going on. Each row shows only when it has something.
function StatusStrip({ body, runs }: { body?: string; runs: Run[] }) {
  const g = glance(body, runs);
  const going = [g.now, g.counts].filter(Boolean).join(' · ');
  if (!g.need && !g.waiting.length && !going) return null;
  return (
    <div className="flex flex-col gap-0.5 px-4 pb-2 text-paragraph-sm">
      {g.need || g.waiting.length ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="Needs you" />
          {g.need ? <span className="truncate" title={g.need}>{g.need}</span> : null}
          {g.waiting.map((r) => (
            <RunRow key={r.run_id} run={r.run_id} className="px-1 text-primary hover:underline">
              {r.name}
            </RunRow>
          ))}
        </div>
      ) : null}
      {going ? (
        <p className="truncate text-muted-foreground" title={going}>
          {going}
        </p>
      ) : null}
    </div>
  );
}
