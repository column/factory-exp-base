import { ArrowUpRight } from 'lucide-react';

import { BriefCard } from '@/components/brief-card';
import { Notebook } from '@/components/notebook';
import { PanelTabs } from '@/components/panel-tabs';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { BriefNote, NoteInfo, Project } from '@/lib/api';

// ProjectPanel is a project opened beside the page: what it's for and its
// repo, its brief as its lead keeps it, and its notebook, which its agents
// keep and the person can edit. lead is its lead's name, renamed in place.
export function ProjectPanel({
  project,
  lead,
  notes,
  who,
  brief,
  now,
}: {
  project: Project;
  lead?: React.ReactNode;
  notes: NoteInfo[];
  who: Record<string, string>;
  brief?: BriefNote;
  now: Date;
}) {
  return (
    <>
      <SheetHeader className="gap-1 border-b pr-12">
        <SheetTitle className="text-headline-sm">{project.name}</SheetTitle>
        {project.brief ? <SheetDescription className="line-clamp-3">{project.brief}</SheetDescription> : null}
        <div className="flex flex-wrap items-center gap-3 text-paragraph-sm text-muted-foreground">
          {lead ? <span className="flex items-center gap-1">Lead: {lead}</span> : <span>No lead</span>}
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
        </div>
      </SheetHeader>
      <BriefCard
        body={brief?.body}
        at={brief?.updated_at}
        by={brief && who[brief.updated_by]}
        now={now}
        empty="No project brief yet. Its lead keeps one in the notebook."
        className="border-b px-4 py-3"
      />
      <PanelTabs
        foldable
        views={[
          {
            value: 'notebook',
            label: notes.length ? `Notebook · ${notes.length}` : 'Notebook',
            body: <Notebook key={project.id} scope={`project:${project.id}`} notes={notes} who={who} />,
          },
        ]}
      />
    </>
  );
}
