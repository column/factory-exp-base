'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';

// PANELS are the search params that open a side panel; a page has one open
// at a time. task is a link into the tree, which opens one of them.
export const PANELS = ['run', 'turn', 'agent', 'proj', 'notebook', 'tab', 'task'];

// ParamLink opens a side panel on the page the person is on: it keeps the
// page's own params, such as its project, and swaps the open panel for
// set.
export function ParamLink({
  set,
  className,
  title,
  children,
}: {
  set: Record<string, string>;
  className?: string;
  title?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const p = new URLSearchParams(params);
  for (const k of PANELS) p.delete(k);
  // On the root, project is a link into the tree, done with once followed.
  if (pathname === '/') p.delete('project');
  for (const [k, v] of Object.entries(set)) p.set(k, v);
  return (
    <Link href={`${pathname}?${p}`} scroll={false} className={className} title={title}>
      {children}
    </Link>
  );
}
