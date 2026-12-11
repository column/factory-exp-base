import Link from 'next/link';

import { Agents } from '@/components/agents';
import { NewAgent } from '@/components/new-agent';
import { NewProject } from '@/components/new-project';
import { agentName, LEAD, type Agent, type Project } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Lane } from '@/lib/view';

export const projectHref = (effort: string) => `/command?project=${encodeURIComponent(effort)}`;

// ProjectRail lists the person's projects down the left, with a dot on each
// where something needs them, and their agents at its foot. j and k move
// between projects (see Keys).
export function ProjectRail({
  lanes,
  selected,
  attention,
  roles,
  projects,
  agents,
}: {
  lanes: Lane[];
  selected: string;
  attention: Set<string>;
  roles: string[];
  projects: Project[];
  agents: Agent[];
}) {
  return (
    <aside className="flex w-60 shrink-0 flex-col gap-3 overflow-y-auto border-r border-sidebar-border bg-sidebar p-3 text-sidebar-foreground">
      <div className="flex flex-wrap gap-2">
        <NewProject canLead={roles.includes(LEAD)} />
        <NewAgent roles={roles} projects={projects} />
      </div>
      <nav className="flex flex-col gap-0.5" aria-label="Projects">
        {lanes.map((l) => {
          const current = l.effort === selected;
          return (
            <Link
              key={l.effort}
              href={projectHref(l.effort)}
              scroll={false}
              data-project
              aria-current={current ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors duration-200',
                current
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
              )}
            >
              <span className={cn('min-w-0 flex-1 truncate', !l.project && 'text-muted-foreground')}>{l.effort || 'Unfiled'}</span>
              {attention.has(l.effort) ? (
                <>
                  <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden />
                  <span className="sr-only">needs you</span>
                </>
              ) : null}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto">
        <Agents
          agents={agents.map((a) => ({
            id: a.id,
            name: agentName(a, projects),
            project: a.name ? projects.find((p) => p.id === a.project_id)?.name : undefined,
            starting: !a.session_id,
          }))}
        />
      </div>
    </aside>
  );
}
