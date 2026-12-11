import {
  bigint,
  boolean,
  char,
  datetime,
  int,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

// Drizzle schema for tables the app reads. The internalappsproxy enforces
// `SET SESSION transaction_read_only = 1` on its connections and dials a
// replica, so anything you declare here is read-only at the wire level.
//
// Replace this example with your actual tables. Pull column names and
// types from the source-of-truth schema in `pkg/database/migrations/api_db/`
// in the column monorepo. Drizzle type-checks queries against these
// declarations, so they don't need to be exhaustive — only the columns
// you select.
export const wireTransfers = mysqlTable('wire_transfers', {
  wireTransferId: char('wire_transfer_id', { length: 32 }).primaryKey(),
  amount: bigint('amount', { mode: 'number', unsigned: true }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  description: varchar('description', { length: 255 }),
  status: varchar('status', { length: 127 }).notNull(),
  isIncoming: boolean('is_incoming').notNull(),
  createdAt: datetime('created_at').notNull(),
});

// `documents` indexes platform-scoped files whose bytes live in S3. The
// `app/documents` sample reads metadata from here and streams the object
// itself through internalappsproxy's S3 resource proxy (see
// `app/api/documents/[documentId]/download/route.ts`); only the columns that
// sample selects are declared.
export const documents = mysqlTable('documents', {
  documentId: char('document_id', { length: 32 }).primaryKey(),
  platformId: char('platform_id', { length: 32 }).notNull(),
  type: varchar('type', { length: 127 }).notNull(),
  description: varchar('description', { length: 127 }),
  tag: varchar('tag', { length: 255 }),
  size: int('size', { unsigned: true }).notNull(),
  filePath: varchar('file_path', { length: 1024 }).notNull(),
  createdAt: datetime('created_at').notNull(),
});
