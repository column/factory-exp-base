import type { Metadata } from 'next';
import { Inter } from 'next/font/google';

import { Sidebar } from '@/components/sidebar';

import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

const APP_NAME = 'factory-exp';

export const metadata: Metadata = {
  title: APP_NAME,
  description: 'Run your factory: projects, the tasks that need you, and your workflows',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-svh bg-background text-foreground">
        <div className="flex min-h-[calc(100svh_-_var(--column-nav-height,0px))]">
          <Sidebar />
          <main className="flex-1 px-6 py-10">
            <div className="mx-auto w-full max-w-[1180px]">{children}</div>
          </main>
        </div>
      </body>
    </html>
  );
}
