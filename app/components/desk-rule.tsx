'use client';

import { useState } from 'react';
import { ChevronRight } from 'lucide-react';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

// DeskRule is the desk doc's What goes on the desk section, folded until
// the person opens it.
export function DeskRule({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border">
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-paragraph-sm font-medium text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />
        What goes on the desk
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}
