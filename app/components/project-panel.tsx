import { ArrowUpRight } from 'lucide-react';

import { Notebook } from '@/components/notebook';
import { RetireProject } from '@/components/retire-project';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { NoteInfo, Project } from '@/lib/api';

// ProjectPanel is a project opened beside the page: its brief and repo, and
// its notebook, which its agents keep and the person can edit. lead is its
// lead's name, renamed in place. Retire takes the project out of the
// factory once its tasks have finished.
export function ProjectPanel({
  project,
  lead,
  notes,
  who,
}: {
  project: Project;
  lead?: React.ReactNode;
  notes: NoteInfo[];
  who: Record<string, string>;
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
          <span className="ml-auto">
            <RetireProject id={project.id} name={project.name} />
          </span>
        </div>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col">
        <p className="border-b px-4 py-2 text-paragraph-sm font-medium">Notebook</p>
        <div className="min-h-0 flex-1">
          <Notebook key={project.id} scope={`project:${project.id}`} notes={notes} who={who} />
        </div>
      </div>
    </>
  );
}
