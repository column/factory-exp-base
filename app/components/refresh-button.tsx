'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { LoaderCircle, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';

export function RefreshButton() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const Icon = isPending ? LoaderCircle : RefreshCw;

  return (
    <Button
      type="button"
      variant="secondary"
      disabled={isPending}
      onClick={() => startTransition(() => router.refresh())}
    >
      <Icon className={isPending ? 'animate-spin' : undefined} />
      Refresh
    </Button>
  );
}
