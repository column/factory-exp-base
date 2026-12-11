import type { Metadata } from 'next';
import { Inter } from 'next/font/google';

import { FileDropGuard } from '@/components/file-drop-guard';
import { Nav } from '@/components/nav';
import { Toaster } from '@/components/ui/sonner';

import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

const APP_NAME = 'factory-exp';

export const metadata: Metadata = {
  title: APP_NAME,
  description: 'Run your factory: your chief of staff, your projects and their leads, and what needs you',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="flex min-h-svh bg-background text-foreground">
        <Nav />
        <main className="min-w-0 flex-1">{children}</main>
        <Toaster />
        <FileDropGuard />
      </body>
    </html>
  );
}
