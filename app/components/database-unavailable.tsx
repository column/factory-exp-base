import { DatabaseZap } from 'lucide-react';

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';

export function DatabaseUnavailable({ error }: { error: string }) {
  return (
    <Empty className="rounded-lg border py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <DatabaseZap />
        </EmptyMedia>
        <EmptyTitle>Connect a database</EmptyTitle>
        <EmptyDescription>
          This page reads the API DB through internalappsproxy. For local dev,
          set <code>INTERNALAPPSPROXY_DB_URL</code> in <code>.env.local</code>{' '}
          (see <code>lib/db.ts</code>) and reload. The proxy only accepts
          registered app names as the username, so before you register the
          app, connect as <code>me</code> to use your own database grant.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <code className="text-paragraph-sm text-muted-foreground">{error}</code>
      </EmptyContent>
    </Empty>
  );
}
