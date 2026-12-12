import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';

import { FileDropGuard } from '@/components/file-drop-guard';
import { Nav } from '@/components/nav';
import { SwRegister } from '@/components/sw-register';
import { Toaster } from '@/components/ui/sonner';
import { desk } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { getCurrentSession } from '@/lib/session';

import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

const APP_NAME = 'factory-exp';

// BP is the build-time basePath (next.config.js), for the URLs below that
// Next doesn't prefix itself.
const BP = process.env.BASE_PATH || '';

export const metadata: Metadata = {
  title: APP_NAME,
  description: 'Run your factory: your chief of staff, your projects and their leads, and what needs you',
  // Installed on iOS: opens standalone, named Factory, with its own icon.
  // Next 15 writes only mobile-web-app-capable; iOS before 16.4 reads the
  // apple- one.
  appleWebApp: { capable: true, title: 'Factory' },
  other: { 'apple-mobile-web-app-capable': 'yes' },
  icons: { apple: `${BP}/apple-touch-icon.png` },
};

export const viewport: Viewport = {
  themeColor: '#FFFFFF', // the kit's --color-background, as in manifest.ts
};

// inboxCount is the nav's count, worked out on the server on every page;
// none when there's no person or no database.
async function inboxCount(): Promise<number> {
  try {
    const session = await getCurrentSession();
    return session ? (await desk(dbRepo, session.user)).count : 0;
  } catch (err) {
    logger.warn({ err }, 'failed to count the inbox');
    return 0;
  }
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const count = await inboxCount();
  return (
    <html lang="en" className={inter.variable}>
      <head>
        {/* Browsers fetch the manifest without cookies unless its link says
            use-credentials, and without them the auth proxy turns it away.
            Next's own link for manifest.ts (later in the head) adds that only
            on Vercel previews, so this one comes first, and browsers use the
            first. */}
        <link rel="manifest" href={`${BP}/manifest.webmanifest`} crossOrigin="use-credentials" />
      </head>
      <body className="flex min-h-svh bg-background text-foreground">
        <Nav inbox={count} />
        <main className="min-w-0 flex-1">{children}</main>
        <Toaster />
        <FileDropGuard />
        <SwRegister />
      </body>
    </html>
  );
}
