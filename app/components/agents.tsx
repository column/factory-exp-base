import { ArrowUpRight } from 'lucide-react';

import { homeSession, type Agent, type Project } from '@/lib/api';

// Agents lists the person's agents at the foot of the rail, newest first,
// each with its role and project and a link to its session in Home.
export function Agents({ agents, projects }: { agents: Agent[]; projects: Project[] }) {
  if (agents.length === 0) return null;
  return (
    <section className="space-y-0.5 border-t border-sidebar-border pt-3">
      <h2 className="px-3 pb-1 text-paragraph-sm font-medium text-muted-foreground">Agents</h2>
      {[...agents].reverse().map((a) => {
        const url = homeSession(a.session_id);
        const project = projects.find((p) => p.id === a.project_id)?.name;
        const label = (
          <span className="min-w-0 flex-1 truncate">
            {a.role}
            {project ? <span className="text-muted-foreground"> · {project}</span> : null}
            {url ? null : <span className="text-muted-foreground"> · starting</span>}
          </span>
        );
        return url ? (
          <a
            key={a.id}
            href={url}
            target="_blank"
            rel="noreferrer"
            title={a.session_id ?? undefined}
            className="flex items-center gap-1 rounded-md px-3 py-1.5 text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          >
            {label}
            <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
          </a>
        ) : (
          <p key={a.id} className="flex px-3 py-1.5 text-sm">
            {label}
          </p>
        );
      })}
    </section>
  );
}
