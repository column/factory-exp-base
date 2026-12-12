import { ArrowUpRight } from 'lucide-react';

import { DensityToggle, HomeFrame } from '@/components/home-frame';
import { homeUrl } from '@/lib/api';
import { cn } from '@/lib/utils';

// AgentFrame is an agent's session page from Home, inside the app, so the
// person can talk to the agent where they are. Home is same-origin and
// doesn't refuse framing, so the page runs as the person. The frame loads
// Home's embed mode (?embed=1): only the conversation and its composer. Open in Home stays
// for a bigger window, or for when the frame doesn't load. href must be a
// Home session link (homeSession or homeUrl make one); anything else draws
// nothing. With fill, the frame takes the height its container gives it,
// edge to edge with no box; Open in Home, children and the
// compact/comfortable toggle sit in one small muted row at its top right.
export function AgentFrame({
  href,
  title,
  fill,
  className,
  children,
}: {
  href?: string;
  title: string;
  fill?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const url = homeUrl(href);
  if (!url) return null;
  return (
    <div className={cn('flex flex-col', className)}>
      <div className="flex h-6 shrink-0 items-center justify-end gap-3 px-3 text-paragraph-sm text-muted-foreground">
        {children}
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-foreground">
          Open in Home
          <ArrowUpRight className="size-3.5" />
        </a>
        <DensityToggle />
      </div>
      <HomeFrame
        src={`${url}?embed=1`}
        title={title}
        className={cn('w-full bg-background', fill ? 'min-h-0 flex-1' : 'h-[28rem] rounded-md border')}
      />
    </div>
  );
}
