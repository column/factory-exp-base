'use client';

import { useState } from 'react';
import { CheckIcon, CopyIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

// Click-to-copy id button. Renders `display` (e.g. a truncated id) and copies
// `value` (the full id) to the clipboard on click. Falls back to a hidden
// textarea + execCommand on http contexts where the async Clipboard API is
// blocked.
export function CopyId({
  value,
  display,
  className,
}: {
  value: string;
  display?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const el = document.createElement('textarea');
      el.value = value;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      type="button"
      onClick={onCopy}
      title={copied ? 'Copied!' : `Copy ${value}`}
      className={cn(
        'group inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground transition-colors hover:text-foreground',
        className,
      )}
    >
      <span>{display ?? value}</span>
      {copied ? (
        <CheckIcon className="size-3 text-seafoam-600" />
      ) : (
        <CopyIcon className="size-3 opacity-0 transition-opacity group-hover:opacity-100" />
      )}
    </button>
  );
}
