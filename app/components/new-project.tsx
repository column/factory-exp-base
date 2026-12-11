'use client';

import { useState } from 'react';
import { FolderPlus } from 'lucide-react';

import { addProject } from '@/app/actions';
import { Textarea } from '@/components/textarea';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

// NewProject makes a project: a name its tasks are filed under, and a short
// brief. Its lead is set on the project once there is a session for it.
export function NewProject() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <FolderPlus />
          New project
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          action={async (form) => {
            await addProject(form);
            setOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>A long-running piece of work. Its tasks show together on the map.</DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor="project-name">Name</FieldLabel>
              <Input id="project-name" name="name" required maxLength={64} autoComplete="off" />
            </Field>
            <Field>
              <FieldLabel htmlFor="project-brief">Brief</FieldLabel>
              <Textarea id="project-brief" name="brief" maxLength={1000} rows={3} placeholder="What it's for, in a sentence or two" />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit">Create project</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
