'use client';

// The kit's Textarea uses hooks without "use client", so server pages render
// it through this client boundary. components/ui stays as synced.
export { Textarea } from '@/components/ui/textarea';
