'use client';

import { useTransition } from 'react';
import { Archive } from 'lucide-react';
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
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

// RetireProject retires a project once its tasks have all finished. The
// action goes back to /command on success, or says what is still running.
export function RetireProject({ id, name }: { id: number; name: string }) {
  const [pending, start] = useTransition();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="xs" variant="muted" className="text-destructive" disabled={pending}>
          <Archive />
          Retire
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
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
