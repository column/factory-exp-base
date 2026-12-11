'use client';

import { useState } from 'react';
import { Bot } from 'lucide-react';

import { newAgent } from '@/app/actions';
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
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import type { Project } from '@/lib/api';

// NewAgent starts a long-lived agent: a role from the person's repo, an
// optional project whose brief it gets, and a first message. The conductor
// creates its session in Home on its next pass.
export function NewAgent({ roles, projects }: { roles: string[]; projects: Project[] }) {
  const [open, setOpen] = useState(false);
  const none = roles.length === 0;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <Bot />
          New agent
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          action={async (form) => {
            await newAgent(form);
            setOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>New agent</DialogTitle>
            <DialogDescription>A session in Home that keeps its context. You talk to it there.</DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor="agent-role">Role</FieldLabel>
              <NativeSelect id="agent-role" name="role" required disabled={none}>
                {roles.map((r) => (
                  <NativeSelectOption key={r} value={r}>
                    {r}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {none ? <FieldDescription>Roles show up after the next tick reads agents/ in your repo.</FieldDescription> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="agent-project">Project</FieldLabel>
              <NativeSelect id="agent-project" name="project" defaultValue="">
                <NativeSelectOption value="">No project</NativeSelectOption>
                {projects.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>A lead leads one project. Each project&apos;s newest lead is the one asked.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="agent-message">First message</FieldLabel>
              <Textarea id="agent-message" name="message" maxLength={4000} rows={3} placeholder="What it should do first" />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={none}>
              Start agent
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
