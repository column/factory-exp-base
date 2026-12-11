import { redirect } from 'next/navigation';

import { fromCommand } from '@/lib/view';

// Command is gone: the Chief of staff page's tree has its projects, leads
// and tasks. Old links land there with their side panel still open.
export default async function Command({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(fromCommand(await searchParams));
}
