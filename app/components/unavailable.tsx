import { CircleAlert } from 'lucide-react';

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';

// Unavailable fills a page that can't load: no signed-in user, or no
// database.
export function Unavailable({ title, detail, error }: { title: string; detail: React.ReactNode; error?: string }) {
  return (
    <Empty className="rounded-lg border py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlert />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{detail}</EmptyDescription>
      </EmptyHeader>
      {error ? (
        <EmptyContent>
          <code className="text-paragraph-sm text-muted-foreground">{error}</code>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export function NoUser() {
  return (
    <Unavailable
      title="No signed-in user"
      detail={
        <>
          The platform signs you in. For local dev, set <code>LOCAL_USER</code> in{' '}
          <code>.env.local</code>.
        </>
      }
    />
  );
}

export function NoDatabase({ error }: { error: string }) {
  return (
    <Unavailable
      title="Can't reach the database"
      detail={
        <>
          The factory keeps its tasks in internal_apps_db. For local dev, set{' '}
          <code>INTERNALAPPSPROXY_INTERNALAPPSDB_URL</code> in <code>.env.local</code> (see{' '}
          <code>lib/db.ts</code>).
        </>
      }
      error={error}
    />
  );
}
