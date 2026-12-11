'use client';

import Link from 'next/link';
import {
  Area,
  AreaChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowLeft, ArrowRight, Inbox, Send } from 'lucide-react';

import { CopyId } from '@/components/copy-id';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';
import {
  DataTable,
  type DataTableColumnDef,
} from '@/components/ui/data-table';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export type TransferRow = {
  id: string;
  displayId: string;
  direction: 'Incoming' | 'Outgoing';
  amount: string;
  status: string;
  badgeVariant: 'default' | 'secondary' | 'destructive' | 'outline';
  created: string;
};

export type HourlyVolume = {
  hour: string;
  amount: number;
};

const chartConfig = {
  amount: {
    label: 'Wire volume',
    color: 'var(--color-blue-500)',
  },
} satisfies ChartConfig;

const columns: DataTableColumnDef<TransferRow>[] = [
  {
    header: 'ID',
    accessor: 'displayId',
    width: 'minmax(132px, min-content)',
    cell: ({ row }) => <CopyId value={row.id} display={row.displayId} />,
  },
  {
    header: 'Direction',
    accessor: 'direction',
    width: 'min-content',
    cell: ({ value }) => (
      <Badge variant="outline">
        {value === 'Incoming' ? <Inbox /> : <Send />}
        {value}
      </Badge>
    ),
  },
  {
    header: 'Amount',
    accessor: 'amount',
    width: 'minmax(132px, min-content)',
    className: 'justify-end text-right',
    cell: ({ value }) => (
      <span className="font-mono tabular-nums">{value}</span>
    ),
  },
  {
    header: 'Status',
    accessor: 'status',
    width: 'min-content',
    cell: ({ row }) => <Badge variant={row.badgeVariant}>{row.status}</Badge>,
  },
  {
    header: 'Created',
    accessor: 'created',
    width: 'minmax(170px, 1fr)',
    className: 'text-muted-foreground',
  },
];

export function HomeTabs({
  rows,
  hourlyVolume,
  hasMore,
  latestHref,
  olderHref,
  showLatest,
}: {
  rows: TransferRow[];
  hourlyVolume: HourlyVolume[];
  hasMore: boolean;
  latestHref: string;
  olderHref: string | null;
  showLatest: boolean;
}) {
  const showPagination = showLatest || (hasMore && olderHref);

  return (
    <Tabs defaultValue="transfers" className="gap-6">
      <TabsList variant="line">
        <TabsTrigger value="transfers">Recent transfers</TabsTrigger>
        <TabsTrigger value="volume">Hourly volume</TabsTrigger>
      </TabsList>

      <TabsContent value="transfers">
        <div className="space-y-4">
          {rows.length === 0 ? (
            <Empty className="rounded-lg border py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Inbox />
                </EmptyMedia>
                <EmptyTitle>No wire transfers</EmptyTitle>
                <EmptyDescription>
                  Try changing the filters or confirm the read replica has data.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <DataTable
              columns={columns}
              data={rows}
              rowKey={(row) => row.id}
            />
          )}

          {showPagination ? (
            <nav className="flex items-center justify-between pt-2">
              <div>
                {showLatest ? (
                  <Button variant="secondary" asChild>
                    <Link href={latestHref}>
                      <ArrowLeft />
                      Latest
                    </Link>
                  </Button>
                ) : null}
              </div>
              <div>
                {hasMore && olderHref ? (
                  <Button variant="secondary" asChild>
                    <Link href={olderHref}>
                      Older
                      <ArrowRight />
                    </Link>
                  </Button>
                ) : null}
              </div>
            </nav>
          ) : null}
        </div>
      </TabsContent>

      <TabsContent value="volume">
        {hourlyVolume.length === 0 ? (
          <Empty className="rounded-lg border py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Send />
              </EmptyMedia>
              <EmptyTitle>No volume to chart</EmptyTitle>
              <EmptyDescription>
                Matching wire transfers will appear here as hourly volume.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="rounded-lg border p-4">
            <ChartContainer config={chartConfig} className="h-[320px] w-full">
              <AreaChart data={hourlyVolume} margin={{ left: 8, right: 8 }}>
                <defs>
                  <linearGradient id="amountFill" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="5%"
                      stopColor="var(--color-amount)"
                      stopOpacity={0.35}
                    />
                    <stop
                      offset="95%"
                      stopColor="var(--color-amount)"
                      stopOpacity={0.04}
                    />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="hour" tickLine={false} axisLine={false} />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value) =>
                    new Intl.NumberFormat('en-US', {
                      notation: 'compact',
                      style: 'currency',
                      currency: 'USD',
                    }).format(Number(value))
                  }
                />
                <ChartTooltip
                  cursor={false}
                  content={<ChartTooltipContent indicator="line" />}
                />
                <Area
                  dataKey="amount"
                  type="monotone"
                  fill="url(#amountFill)"
                  fillOpacity={1}
                  stroke="var(--color-amount)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ChartContainer>
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
}
