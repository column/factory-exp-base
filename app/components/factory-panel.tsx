import { Notebook } from '@/components/notebook';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { NoteInfo } from '@/lib/api';
import { readable } from '@/lib/notes';

// FactoryPanel is the notebook of the person's whole factory: what holds
// across every project, which the chief of staff and leads keep.
export function FactoryPanel({ notes, who }: { notes: NoteInfo[]; who: Record<string, string> }) {
  return (
    <>
      <SheetHeader className="gap-1 border-b pr-12">
        <SheetTitle className="text-headline-sm">Your factory</SheetTitle>
        <SheetDescription>What holds across every project. Your agents keep it; you can edit it.</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1">
        <Notebook scope="factory" notes={readable(notes)} who={who} />
      </div>
    </>
  );
}
