import { ArrowUpRight } from 'lucide-react';

import { homeUrl } from '@/lib/api';
import { cn } from '@/lib/utils';

// AgentFrame is an agent's session page from Home, inside the app, so the
// person can talk to the agent where they are. Home is same-origin and
// doesn't refuse framing, so the page runs as the person. Open in Home stays
// for a bigger window, or for when the frame doesn't load. href must be a
// Home session link (homeSession or homeUrl make one); anything else draws
// nothing.
export function AgentFrame({ href, title, className }: { href?: string; title: string; className?: string }) {
  const url = homeUrl(href);
  if (!url) return null;
  return (
    <div className={cn('space-y-1.5', className)}>
      <iframe src={url} title={title} loading="lazy" className="h-[28rem] w-full rounded-md border bg-background" />
      <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-paragraph-sm text-primary hover:underline">
        Open in Home
        <ArrowUpRight className="size-3.5" />
      </a>
    </div>
  );
}
