import type { Metadata } from 'next';
import { Inter } from 'next/font/google';

import { Nav } from '@/components/nav';
import { Toaster } from '@/components/ui/sonner';
import { desk } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

const APP_NAME = 'factory-exp';

export const metadata: Metadata = {
  title: APP_NAME,
  description: 'Run your factory: your chief of staff, your projects and their leads, and what needs you',
};

// deskCount is the nav's badge, worked out on the server on every page;
// none when there's no person or no database.
async function deskCount(): Promise<number> {
  try {
    const session = await getCurrentSession();
    return session ? (await desk(dbRepo, session.user)).count : 0;
  } catch (err) {
    logger.warn({ err }, 'failed to count the desk');
    return 0;
  }
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const count = await deskCount();
  return (
    <html lang="en" className={inter.variable}>
      <body className="flex min-h-svh bg-background text-foreground">
        <Nav desk={count} />
        <main className="min-w-0 flex-1">{children}</main>
        <Toaster />
      </body>
    </html>
  );
}
