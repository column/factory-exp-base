import { ArrowUpRight } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { homeSession, type Agent, type Project } from '@/lib/api';
import { ago } from '@/lib/view';

// Agents lists the person's agents, each with its role, project and a link
// to its session in Home.
export function Agents({ agents, projects, now }: { agents: Agent[]; projects: Project[]; now: Date }) {
  if (agents.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-headline-sm">Agents</h2>
      <div className="divide-y rounded-lg border">
        {[...agents].reverse().map((a) => {
          const url = homeSession(a.session_id);
          const project = projects.find((p) => p.id === a.project_id)?.name;
          return (
            <div key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="text-paragraph font-medium">
                  {a.role}
                  {project ? <span className="font-normal text-muted-foreground"> · {project}</span> : null}
                </p>
                <p className="truncate text-paragraph-sm text-muted-foreground">
                  {a.session_id ?? 'starting at the next pass'} · {ago(a.created_at, now)} ago
                </p>
              </div>
              {url ? (
                <Button asChild variant="secondary" size="xs">
                  <a href={url} target="_blank" rel="noreferrer">
                    Open
                    <ArrowUpRight />
                  </a>
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
