'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { AgentName } from '@/components/agent-name';
import { PANELS } from '@/components/param-link';

// Agents lists the person's agents at the foot of the rail, newest first,
// each by name with its project. A click opens the agent beside the page
// (?agent=); a double-click on its name renames it. The rail names them: a
// client component can't import lib/api. project is set only beside a name
// the agent was given, since the default one already says it.
export type RailAgent = { id: number; name: string; project?: string; starting: boolean };

export function Agents({ agents }: { agents: RailAgent[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  if (agents.length === 0) return null;
  const open = (id: number) => {
    const p = new URLSearchParams(params);
    for (const k of PANELS) p.delete(k);
    p.set('agent', String(id));
    router.push(`${pathname}?${p}`, { scroll: false });
  };
  return (
    <section className="space-y-0.5 border-t border-sidebar-border pt-3">
      <h2 className="px-3 pb-1 text-paragraph-sm font-medium text-muted-foreground">Agents</h2>
      {[...agents].reverse().map((a) => {
        const { name, project } = a;
        return (
          <div
            key={a.id}
            role="link"
            tabIndex={0}
            aria-current={params.get('agent') === String(a.id) || undefined}
            onClick={() => open(a.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target === e.currentTarget) open(a.id);
            }}
            className="flex cursor-pointer items-center gap-1 rounded-md px-3 py-1.5 text-sm outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:ring-primary aria-[current]:bg-sidebar-accent"
          >
            <AgentName key={name} id={a.id} name={name} onDouble className="flex-1" />
            {project ? <span className="max-w-24 shrink-0 truncate text-muted-foreground">{project}</span> : null}
            {a.starting ? <span className="shrink-0 text-muted-foreground">starting</span> : null}
          </div>
        );
      })}
    </section>
  );
}
