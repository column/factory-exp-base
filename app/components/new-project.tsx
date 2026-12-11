'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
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
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

// NewProject makes a project, a name its tasks are filed under, a short
// brief and the repo its tasks work in, together with its lead, and opens
// it. It needs the lead role in the person's repo (canLead).
export function NewProject({ canLead }: { canLead: boolean }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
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
            router.push(`/?project=${encodeURIComponent(String(form.get('name')).trim())}`);
          }}
        >
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>A long-running piece of work, with a lead agent to talk to and the tasks it runs.</DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor="project-name">Name</FieldLabel>
              <Input id="project-name" name="name" required maxLength={64} autoComplete="off" />
            </Field>
            <Field>
              <FieldLabel htmlFor="project-brief">Brief</FieldLabel>
              <Textarea id="project-brief" name="brief" maxLength={1000} rows={3} placeholder="What it's for, in a sentence or two" />
              <FieldDescription>Its lead decides within this brief.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="project-repo">Repo</FieldLabel>
              <Input id="project-repo" name="repo" maxLength={200} autoComplete="off" placeholder="column/factory-exp-cyu" />
              <FieldDescription>Where its tasks work. Optional.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="project-message">First message to its lead</FieldLabel>
              <Textarea id="project-message" name="message" maxLength={4000} rows={2} placeholder="Optional" />
              {canLead ? null : (
                <FieldDescription>Add a lead role (agents/lead.md) to your repo first: every project gets a lead.</FieldDescription>
              )}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={!canLead}>
              Create project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
