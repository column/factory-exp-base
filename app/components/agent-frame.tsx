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
// nothing. With fill, the frame takes the height its container gives it;
// children go beside Open in Home, and the compact/comfortable toggle sits
// at the far end.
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
    <div className={cn('flex flex-col gap-1.5', className)}>
      <HomeFrame
        src={`${url}?embed=1`}
        title={title}
        className={cn('w-full rounded-md border bg-background', fill ? 'min-h-0 flex-1' : 'h-[28rem]')}
      />
      <div className="flex items-center gap-4 text-paragraph-sm">
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
          Open in Home
          <ArrowUpRight className="size-3.5" />
        </a>
        {children}
        <span className="ml-auto">
          <DensityToggle />
        </span>
      </div>
    </div>
  );
}
