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
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

// NewProject makes a project, a name its tasks are filed under, a short
// brief and the repo its tasks work in, and opens it. When the person's repo
// has the lead role (canLead), it can create the project's lead too.
export function NewProject({ canLead }: { canLead: boolean }) {
  const [open, setOpen] = useState(false);
  const [lead, setLead] = useState(true);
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
            {canLead ? (
              <>
                <Field orientation="horizontal">
                  <Checkbox id="project-lead" checked={lead} onCheckedChange={(v) => setLead(v === true)} />
                  <FieldLabel htmlFor="project-lead">Create its lead</FieldLabel>
                  <input type="hidden" name="lead" value={lead ? 'on' : ''} />
                </Field>
                {lead ? (
                  <Field>
                    <FieldLabel htmlFor="project-message">First message to the lead</FieldLabel>
                    <Textarea id="project-message" name="message" maxLength={4000} rows={2} placeholder="Optional" />
                  </Field>
                ) : null}
              </>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="submit">Create project</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
