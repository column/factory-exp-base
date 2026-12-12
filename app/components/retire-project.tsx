'use client';

import { useRef, useState, useTransition } from 'react';
import { Archive, Ellipsis } from 'lucide-react';
import { toast } from 'sonner';

import { retireProject } from '@/app/actions';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

// RetireProject is a project's ... menu, whose Retire retires it, once
// confirmed, when its tasks have all finished. The action goes back to the
// Chief of staff page on success, or says what is still running.
export function RetireProject({ id, name }: { id: number; name: string }) {
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState(false);
  // The dialog has no trigger of its own, so focus goes back to the menu's.
  const more = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={more} size="xs" variant="muted" aria-label="More" disabled={pending}>
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(true)}>
            <Archive />
            Retire
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialogContent
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          more.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Retire {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            It and its agents leave the factory and take no new tasks. Its tasks and notebooks are kept, and its name stays
            taken.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="danger"
            onClick={() =>
              start(async () => {
                const r = await retireProject(id);
                if (r?.error) toast.error(r.error);
              })
            }
          >
            Retire
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
