import Link from 'next/link';

import { FlowDiagram } from '@/components/flow-diagram';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { RecipeInfo, RoleInfo } from '@/lib/api';

export const workflowHref = (name: string) => `/workflows/${encodeURIComponent(name)}`;

// WorkflowCard is one recipe: what it's for, who takes its turns, and its
// flow from step to step. On the list its title opens the workflow.
export function WorkflowCard({ recipe, link, aside }: { recipe: RecipeInfo; link?: boolean; aside?: React.ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-baseline gap-3 text-headline-sm">
          {link ? (
            <Link href={workflowHref(recipe.name)} className="hover:underline">
              {recipe.name}
            </Link>
          ) : (
            recipe.name
          )}
          {aside ? <span className="text-paragraph-sm font-normal text-muted-foreground">{aside}</span> : null}
        </CardTitle>
        {recipe.description ? <CardDescription className="text-paragraph">{recipe.description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {recipe.roles?.length ? <Roles recipe={recipe} /> : null}
        {recipe.start ? (
          <FlowDiagram recipe={recipe} />
        ) : (
          <p className="text-paragraph-sm text-muted-foreground">Its conductor posted no graph for it: update the conductor to see its flow.</p>
        )}
      </CardContent>
    </Card>
  );
}

// Roles lists a recipe's roles: the steps each one takes, its provider and
// access, and the agent, model and effort when the recipe sets them.
function Roles({ recipe }: { recipe: RecipeInfo }) {
  return (
    <ul className="space-y-1.5">
      {recipe.roles!.map((r) => {
        const steps = recipe.states.filter((s) => s.actor === r.name).map((s) => s.name);
        return (
          <li key={r.name} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-paragraph-sm">
            <span className="font-medium">{r.name}</span>
            {steps.length ? <span className="text-muted-foreground">{steps.join(', ')}</span> : null}
            {details(r).map(([k, v]) => (
              <Badge key={k} variant="outline" title={k}>
                {v}
              </Badge>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

// details are what a role sets, as [what, value] pairs.
function details(r: RoleInfo): [string, string][] {
  const out: [string, string][] = [];
  if (r.provider) out.push(['provider', r.provider]);
  if (r.access) out.push(['access', `${r.access} access`]);
  if (r.agent) out.push(['agent', r.agent]);
  if (r.model) out.push(['model', r.model_provider ? `${r.model} on ${r.model_provider}` : r.model]);
  else if (r.model_provider) out.push(['model provider', r.model_provider]);
  if (r.effort) out.push(['effort', `${r.effort} effort`]);
  if (r.fast) out.push(['fast', 'fast']);
  return out;
}
