import { Play } from 'lucide-react';

import { startRun } from '@/app/actions';
import { NewProject } from '@/components/new-project';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import type { Project, RecipeInfo } from '@/lib/api';

// CommandBar starts a task in one line: a workflow, what to do, and the
// project it belongs to. n focuses it.
export function CommandBar({ recipes, projects }: { recipes: RecipeInfo[]; projects: Project[] }) {
  const none = recipes.length === 0;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <form action={startRun} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-lg border bg-background p-1.5">
        <NativeSelect name="recipe" size="sm" required disabled={none} aria-label="Workflow" className="w-40">
          {recipes.map((r) => (
            <NativeSelectOption key={r.name} value={r.name}>
              {r.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <div className="relative min-w-48 flex-1">
          <Input
            id="task-input"
            name="task"
            inputSize="sm"
            required
            maxLength={4000}
            autoComplete="off"
            disabled={none}
            placeholder={none ? 'Workflows show up after the next tick' : 'What needs doing?'}
            aria-label="Task"
          />
          <Kbd className="absolute top-1/2 right-2 -translate-y-1/2">n</Kbd>
        </div>
        <NativeSelect name="project" size="sm" aria-label="Project" className="w-44" defaultValue={projects.at(-1)?.name ?? ''}>
          <NativeSelectOption value="">No project</NativeSelectOption>
          {projects.map((p) => (
            <NativeSelectOption key={p.id} value={p.name}>
              {p.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button type="submit" size="sm" disabled={none}>
          <Play />
          Start task
        </Button>
      </form>
      <NewProject />
    </div>
  );
}
