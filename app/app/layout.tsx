import type { Metadata } from 'next';
import { Inter } from 'next/font/google';

import { Toaster } from '@/components/ui/sonner';

import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

const APP_NAME = 'factory-exp';

export const metadata: Metadata = {
  title: APP_NAME,
  description: 'Run your factory: your projects, their leads, and what needs you',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-svh bg-background text-foreground">
        <main>{children}</main>
        <Toaster />
      </body>
    </html>
  );
}
