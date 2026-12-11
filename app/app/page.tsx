import { Database } from 'lucide-react';
import { and, asc, desc, eq, gte, lt, sql, type SQL } from 'drizzle-orm';

import {
  HomeTabs,
  type HourlyVolume,
  type TransferRow,
} from '@/components/home-tabs';
import { DatabaseUnavailable } from '@/components/database-unavailable';
import { RefreshButton } from '@/components/refresh-button';
import { TransferFilterForm } from '@/components/transfer-filter-form';
import { Badge } from '@/components/ui/badge';
import { StatusIndicator } from '@/components/ui/status-indicator';
import { getDb } from '@/lib/db';
import logger from '@/lib/logger';
import { wireTransfers } from '@/lib/schema';
import { statusOptions } from '@/lib/transfer-options';

const PAGE_SIZE = 10;
const VOLUME_HOURS = 12;

// `next build` imports server components to register routes. Without
// force-dynamic Next would try to prerender this and fail when
// INTERNALAPPSPROXY_DB_URL isn't set in the build env.
export const dynamic = 'force-dynamic';

function formatAmount(microsAmount: number, currency: string): string {
  const value = microsAmount / 1_000_000;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function formatTimestamp(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function formatHour(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
  }).format(date);
}

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}...${id.slice(-4)}` : id;
}

function statusBadgeVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  const s = status.toLowerCase();
  if (s.includes('completed') || s.includes('settled')) return 'default';
  if (s.includes('rejected') || s.includes('failed') || s.includes('returned')) {
    return 'destructive';
  }
  if (
    s.includes('pending') ||
    s.includes('initiated') ||
    s.includes('submitted') ||
    s.includes('manual_review')
  ) {
    return 'secondary';
  }
  return 'outline';
}

function parseCursor(value: string | undefined): Date | null {
  if (!value) return null;
  const ts = Date.parse(value);
  return Number.isNaN(ts) ? null : new Date(ts);
}

function normalizeDirection(
  value: string | undefined,
): 'all' | 'incoming' | 'outgoing' {
  if (value === 'incoming' || value === 'outgoing') return value;
  return 'all';
}

function normalizeStatus(value: string | undefined): string {
  return statusOptions.some((option) => option.value === value) ? value! : 'all';
}

function buildPageHref(params: {
  before?: Date;
  direction: string;
  status: string;
}): string {
  const query = new URLSearchParams();
  if (params.direction !== 'all') query.set('direction', params.direction);
  if (params.status !== 'all') query.set('status', params.status);
  if (params.before) query.set('before', params.before.toISOString());
  const qs = query.toString();
  return qs ? `/?${qs}` : '/';
}

function filterConditions(direction: string, status: string): SQL[] {
  const conditions: SQL[] = [];
  if (direction === 'incoming') {
    conditions.push(eq(wireTransfers.isIncoming, true));
  } else if (direction === 'outgoing') {
    conditions.push(eq(wireTransfers.isIncoming, false));
  }
  if (status !== 'all') conditions.push(eq(wireTransfers.status, status));
  return conditions;
}

function buildHourlyVolume(
  rows: { hour: string; amount: number }[],
  start: Date,
): HourlyVolume[] {
  const byHour = new Map(
    rows.map((row) => [row.hour, Number(row.amount) / 1_000_000]),
  );

  return Array.from({ length: VOLUME_HOURS }, (_, index) => {
    const hour = new Date(start);
    hour.setHours(start.getHours() + index, 0, 0, 0);
    const key = hour.toISOString().slice(0, 13).replace('T', ' ');
    return {
      hour: formatHour(hour),
      amount: byHour.get(key) ?? 0,
    };
  });
}

function loadTransfers(
  recentConditions: SQL[],
  baseConditions: SQL[],
  volumeStart: Date,
) {
  const hourBucket = sql<string>`DATE_FORMAT(${wireTransfers.createdAt}, '%Y-%m-%d %H')`;
  return Promise.all([
    getDb()
      .select({
        id: wireTransfers.wireTransferId,
        amount: wireTransfers.amount,
        currency: wireTransfers.currency,
        status: wireTransfers.status,
        isIncoming: wireTransfers.isIncoming,
        createdAt: wireTransfers.createdAt,
      })
      .from(wireTransfers)
      .where(recentConditions.length > 0 ? and(...recentConditions) : undefined)
      .orderBy(desc(wireTransfers.createdAt))
      .limit(PAGE_SIZE + 1),
    getDb()
      .select({
        hour: hourBucket,
        amount: sql<number>`COALESCE(SUM(${wireTransfers.amount}), 0)`,
      })
      .from(wireTransfers)
      .where(and(gte(wireTransfers.createdAt, volumeStart), ...baseConditions))
      .groupBy(hourBucket)
      .orderBy(asc(hourBucket)),
  ]);
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{
    before?: string;
    direction?: string;
    status?: string;
  }>;
}) {
  const { before, direction: rawDirection, status: rawStatus } = await searchParams;
  const cursor = parseCursor(before);
  const direction = normalizeDirection(rawDirection);
  const status = normalizeStatus(rawStatus);
  const baseConditions = filterConditions(direction, status);
  const recentConditions = cursor
    ? [...baseConditions, lt(wireTransfers.createdAt, cursor)]
    : baseConditions;

  const volumeStart = new Date();
  volumeStart.setHours(volumeStart.getHours() - (VOLUME_HOURS - 1), 0, 0, 0);

  let transfers: Awaited<ReturnType<typeof loadTransfers>>;
  try {
    transfers = await loadTransfers(recentConditions, baseConditions, volumeStart);
  } catch (err) {
    logger.warn({ err }, 'failed to load wire transfers');
    return <DatabaseUnavailable error={err instanceof Error ? err.message : String(err)} />;
  }
  const [rows, volumeRows] = transfers;

  const hasMore = rows.length > PAGE_SIZE;
  const visible = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const oldest = visible[visible.length - 1]?.createdAt;
  const olderHref = oldest
    ? buildPageHref({ before: oldest, direction, status })
    : null;
  const latestHref = buildPageHref({ direction, status });

  const transferRows: TransferRow[] = visible.map((row) => ({
    id: row.id,
    displayId: shortId(row.id),
    direction: row.isIncoming ? 'Incoming' : 'Outgoing',
    amount: formatAmount(row.amount, row.currency),
    status: row.status,
    badgeVariant: statusBadgeVariant(row.status),
    created: formatTimestamp(row.createdAt),
  }));
  const hourlyVolume = buildHourlyVolume(volumeRows, volumeStart);

  return (
    <div className="space-y-8">
      <section className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="h-fit space-y-4 rounded-lg border p-4">
          <div>
            <h2 className="text-headline-sm">Filters</h2>
            <p className="text-paragraph-sm text-muted-foreground">
              Filters apply to recent transfers and hourly volume.
            </p>
          </div>
          <TransferFilterForm direction={direction} status={status} />
        </aside>

        <div className="space-y-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-headline-sm">Wire transfers</h2>
              <p className="text-paragraph-sm text-muted-foreground">
                Read from the API DB replica through internalappsproxy.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">
                <StatusIndicator mode="live" />
                Live replica
              </Badge>
              <Badge variant="outline">
                <Database />
                wire_transfers
              </Badge>
              <RefreshButton />
            </div>
          </div>

          <HomeTabs
            rows={transferRows}
            hourlyVolume={hourlyVolume}
            hasMore={hasMore}
            latestHref={latestHref}
            olderHref={olderHref}
            showLatest={Boolean(cursor)}
          />
        </div>
      </section>
    </div>
  );
}
