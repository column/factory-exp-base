'use client';

import { useState } from 'react';
import {
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Layers3,
  ShieldCheck,
} from 'lucide-react';

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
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
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

const APP_NAME = 'factory-exp';

const accordionItems = [
  {
    value: 'forms',
    title: 'Forms',
    body: 'Combine Field, Input, Select, Textarea, Switch, and Slider for compact internal workflows.',
  },
  {
    value: 'overlays',
    title: 'Overlays',
    body: 'Use Dialog for short confirmations and Sheet for longer side-panel context.',
  },
  {
    value: 'feedback',
    title: 'Feedback',
    body: 'Use Progress and Badge to make state visible without adding extra copy.',
  },
];

export default function Components() {
  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const [threshold, setThreshold] = useState([72]);
  const [role, setRole] = useState('viewer');

  return (
    <div className="space-y-10">
      <section className="space-y-3">
        <Badge variant="outline">
          <Layers3 />
          UI kit
        </Badge>
        <div className="space-y-2">
          <h1 className="text-display">Components</h1>
          <p className="max-w-2xl text-paragraph text-muted-foreground">
            Examples of Column UI kit components wired into a starter internal
            app. Use these patterns as building blocks for {APP_NAME}.
          </p>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-headline-sm">Cards and Progress</h2>
        <div className="grid gap-4 lg:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle>Deployment readiness</CardTitle>
              <CardDescription>Example progress state for async work.</CardDescription>
              <CardAction>
                <Badge variant="secondary">Building</Badge>
              </CardAction>
            </CardHeader>
            <CardContent className="space-y-4">
              <Progress value={68} color="seafoam" />
              <div className="grid grid-cols-3 gap-2 text-center text-sm">
                <div>
                  <div className="font-medium">Created</div>
                  <div className="text-muted-foreground">Done</div>
                </div>
                <div>
                  <div className="font-medium">Build</div>
                  <div className="text-muted-foreground">Running</div>
                </div>
                <div>
                  <div className="font-medium">Deploy</div>
                  <div className="text-muted-foreground">Queued</div>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Controls</CardTitle>
              <CardDescription>Client state with switch and slider.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">Slack alerts</div>
                  <div className="text-sm text-muted-foreground">
                    Notify when failures exceed threshold.
                  </div>
                </div>
                <Switch
                  checked={alertsEnabled}
                  onCheckedChange={setAlertsEnabled}
                />
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium">Failure threshold</span>
                  <span className="text-muted-foreground">{threshold[0]}%</span>
                </div>
                <Slider
                  value={threshold}
                  onValueChange={setThreshold}
                  min={0}
                  max={100}
                  color="orange"
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Dialog</CardTitle>
              <CardDescription>Use for short confirmations.</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">
                Dialogs keep brief actions focused without leaving the page.
              </p>
            </CardContent>
            <CardFooter>
              <Dialog>
                <DialogTrigger asChild>
                  <Button>
                    <ShieldCheck />
                    Approve
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Approve deploy?</DialogTitle>
                    <DialogDescription>
                      This example mirrors the shape of an owner approval flow.
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter showCloseButton>
                    <Button>Approve</Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardFooter>
          </Card>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-headline-sm">Forms</h2>
        <Card>
          <CardHeader>
            <CardTitle>Access request</CardTitle>
            <CardDescription>
              The Select component renders a styled Radix menu instead of a
              browser-native options list.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="grid gap-4 md:grid-cols-2">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="email">Email</FieldLabel>
                  <Input id="email" type="email" placeholder="teammate@column.com" />
                </Field>
                <Field>
                  <FieldLabel>Role</FieldLabel>
                  <Select value={role} onValueChange={setRole}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="viewer">Viewer</SelectItem>
                      <SelectItem value="operator">Operator</SelectItem>
                      <SelectItem value="owner">Owner</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </FieldGroup>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="reason">Reason</FieldLabel>
                  <Textarea
                    id="reason"
                    placeholder="What does this teammate need to inspect?"
                  />
                </Field>
                <Button type="button">
                  <ExternalLink />
                  Create request
                </Button>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <h2 className="text-headline-sm">Accordion</h2>
          <Accordion type="single" defaultValue="forms" collapsible>
            {accordionItems.map((item) => (
              <AccordionItem key={item.value} value={item.value}>
                <AccordionTrigger>{item.title}</AccordionTrigger>
                <AccordionContent>{item.body}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </div>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Sheet</CardTitle>
            <CardDescription>
              Use a sheet for side-panel context and longer workflows.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Sheet>
              <SheetTrigger asChild>
                <Button variant="secondary">
                  <ClipboardList />
                  Open checklist
                </Button>
              </SheetTrigger>
              <SheetContent>
                <SheetHeader>
                  <SheetTitle>Launch checklist</SheetTitle>
                  <SheetDescription>
                    A compact example of side-panel review content.
                  </SheetDescription>
                </SheetHeader>
                <div className="space-y-4 px-4">
                  {[
                    'Health route returns 200',
                    'Logs are searchable',
                    'Owner reviewed access',
                  ].map((item) => (
                    <div key={item} className="flex items-center gap-3 text-sm">
                      <CheckCircle2 className="size-4 text-seafoam-700" />
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
                <SheetFooter>
                  <Button>Mark reviewed</Button>
                </SheetFooter>
              </SheetContent>
            </Sheet>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
