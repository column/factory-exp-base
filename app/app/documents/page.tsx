import { Database, Download, Search } from 'lucide-react';
import Link from 'next/link';
import { and, desc, eq } from 'drizzle-orm';

import { DatabaseUnavailable } from '@/components/database-unavailable';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getDb } from '@/lib/db';
import logger from '@/lib/logger';
import { documents } from '@/lib/schema';

const PAGE_SIZE = 25;

// `next build` imports server components to register routes. Without
// force-dynamic Next would try to prerender this and fail when
// INTERNALAPPSPROXY_DB_URL isn't set in the build env.
export const dynamic = 'force-dynamic';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

function formatTimestamp(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

type DocumentRow = {
  documentId: string;
  platformId: string;
  type: string;
  description: string | null;
  tag: string | null;
  size: number;
  createdAt: Date;
};

async function loadDocuments(platformId: string): Promise<DocumentRow[]> {
  const conditions = platformId
    ? [eq(documents.platformId, platformId)]
    : [];
  return getDb()
    .select({
      documentId: documents.documentId,
      platformId: documents.platformId,
      type: documents.type,
      description: documents.description,
      tag: documents.tag,
      size: documents.size,
      createdAt: documents.createdAt,
    })
    .from(documents)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    // Order by the primary key, not created_at: document_id is a time-ordered
    // KSUID, so this sorts newest-first like created_at would but is served by
    // a reverse PRIMARY KEY scan. The unfiltered default would otherwise full-
    // scan and filesort the table (its only indexes start with platform_id).
    .orderBy(desc(documents.documentId))
    .limit(PAGE_SIZE);
}

function downloadHref(documentId: string, platformId: string): string {
  const path = `/api/documents/${encodeURIComponent(documentId)}/download`;
  return platformId
    ? `${path}?platform_id=${encodeURIComponent(platformId)}`
    : path;
}

export default async function Documents({
  searchParams,
}: {
  searchParams: Promise<{ platform_id?: string }>;
}) {
  const { platform_id: rawPlatformId } = await searchParams;
  const platformId = (rawPlatformId ?? '').trim();

  let rows: DocumentRow[] | null = null;
  let loadError: string | null = null;
  try {
    rows = await loadDocuments(platformId);
  } catch (err) {
    logger.warn({ err }, 'failed to load documents');
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h1 className="text-display">Documents</h1>
        <p className="max-w-2xl text-paragraph text-muted-foreground">
          Lists rows from the <code>documents</code> table and streams each
          file from S3 through internalappsproxy. To download documents from
          S3, request access to the corresponding S3 resource.
        </p>
      </section>

      <section className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="h-fit space-y-4 rounded-lg border p-4">
          <div>
            <h2 className="text-headline-sm">Filter</h2>
            <p className="text-paragraph-sm text-muted-foreground">
              Optionally scope to a single platform.
            </p>
          </div>
          <form className="space-y-4">
            <Field>
              <FieldLabel htmlFor="platform_id">Platform ID</FieldLabel>
              <Input
                id="platform_id"
                name="platform_id"
                placeholder="plfm_..."
                defaultValue={platformId}
              />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" className="flex-1">
                <Search />
                Apply
              </Button>
              <Button variant="secondary" asChild>
                <Link href="/documents">Reset</Link>
              </Button>
            </div>
          </form>
        </aside>

        <div className="space-y-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-headline-sm">Recent documents</h2>
              <p className="text-paragraph-sm text-muted-foreground">
                Read from the API DB replica through internalappsproxy.
              </p>
            </div>
            <Badge variant="outline">
              <Database />
              documents
            </Badge>
          </div>

          {loadError ? (
            <DatabaseUnavailable error={loadError} />
          ) : rows && rows.length === 0 ? (
            <Alert>
              <AlertTitle>No documents</AlertTitle>
              <AlertDescription>
                No rows matched
                {platformId ? ` platform ${platformId}` : ' the current filter'}.
              </AlertDescription>
            </Alert>
          ) : (
            <Table variant="contained">
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Tag</TableHead>
                  <TableHead className="text-right">Size</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Download</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows?.map((row) => (
                  <TableRow key={row.documentId}>
                    <TableCell className="font-medium">{row.type}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {row.description ?? '—'}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {row.tag ?? '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatBytes(row.size)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatTimestamp(row.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="secondary" size="sm" asChild>
                        <Link
                          href={downloadHref(row.documentId, platformId)}
                          prefetch={false}
                        >
                          <Download />
                          Download
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </section>
    </div>
  );
}
