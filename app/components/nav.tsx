'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowLeft, FolderKanban, Link2, Network } from 'lucide-react';
import { toast } from 'sonner';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { shareUrl } from '@/lib/share';
import { cn } from '@/lib/utils';

const PAGES = [
  { href: '/', label: 'Chief of staff', icon: Network, match: (p: string) => p === '/' },
  { href: '/command', label: 'Command', icon: FolderKanban, match: (p: string) => p.startsWith('/command') },
];

const ITEM =
  'grid size-8 place-items-center rounded-md text-sidebar-foreground/60 transition-colors outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:ring-primary';

// Nav is the app's slim vertical sidebar: the Chief of staff page, and
// Command, the projects and their leads. Installed, the app opens without
// the browser's URL bar and back button, so the sidebar carries Back (only
// in standalone mode) and Copy link (the current view, to share).
export function Nav() {
  const pathname = usePathname();
  const router = useRouter();
  // A window opened straight onto a page has nothing to go back to; Back
  // goes to the Chief of staff page then.
  const back = () => (window.history.length > 1 ? router.back() : router.push('/'));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl(window.location.href));
      toast.success('Link copied');
    } catch {
      toast.error("Couldn't copy the link");
    }
  };
  return (
    <TooltipProvider>
      <nav
        aria-label="Pages"
        className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-sidebar-border bg-sidebar py-3"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Back"
              onClick={back}
              className={cn(ITEM, 'hidden [@media(display-mode:standalone)]:grid')}
            >
              <ArrowLeft className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">Back</TooltipContent>
        </Tooltip>
        {PAGES.map(({ href, label, icon: Icon, match }) => {
          const current = match(pathname);
          return (
            <Tooltip key={href}>
              <TooltipTrigger asChild>
                <Link
                  href={href}
                  aria-label={label}
                  aria-current={current ? 'page' : undefined}
                  className={cn(ITEM, current && 'bg-sidebar-accent text-sidebar-accent-foreground')}
                >
                  <Icon className="size-4" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
          );
        })}
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label="Copy link" onClick={copy} className={cn(ITEM, 'mt-auto')}>
              <Link2 className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">Copy link</TooltipContent>
        </Tooltip>
      </nav>
    </TooltipProvider>
  );
}
