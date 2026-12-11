import Link from 'next/link';
import { Play } from 'lucide-react';

import { startRun } from '@/app/actions';
import { RefreshButton } from '@/components/refresh-button';
import { RunStatus } from '@/components/run-status';
import { NoDatabase, NoUser } from '@/components/unavailable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/textarea';
import { deriveRuns, prUrl, type RequestRow, type Run } from '@/lib/api';
import logger from '@/lib/logger';
import { dbRepo } from '@/lib/repo';
import { recipes } from '@/lib/server';
import { getCurrentSession } from '@/lib/session';

// The board: one line per run, newest first, and a form to start one.
export const dynamic = 'force-dynamic';

const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export default async function Board() {
  const session = await getCurrentSession();
  if (!session) return <NoUser />;
  let runs: Run[];
  let requests: RequestRow[];
  try {
    const [events, recent] = await Promise.all([
      dbRepo.events(session.user),
      dbRepo.recentRequests(session.user, 20),
    ]);
    runs = deriveRuns(events).reverse();
    requests = recent;
  } catch (err) {
    logger.warn({ err }, 'failed to load runs');
    return <NoDatabase error={err instanceof Error ? err.message : String(err)} />;
  }
  const recipeList = recipes.get(session.user) ?? [];

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-headline">Runs</h1>
          <p className="text-paragraph-sm text-muted-foreground">
            Your conductor picks up new requests on its next tick.
          </p>
        </div>
        <RefreshButton />
      </div>

      <section className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="h-fit space-y-4 rounded-lg border p-4">
          <h2 className="text-headline-sm">Start a run</h2>
          <form action={startRun}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="recipe">Recipe</FieldLabel>
                <NativeSelect id="recipe" name="recipe" required disabled={recipeList.length === 0}>
                  {recipeList.map((r) => (
                    <NativeSelectOption key={r.name} value={r.name}>
                      {r.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {recipeList.length === 0 ? (
                  <FieldDescription>
                    No recipes yet. Your conductor posts them from your repo each tick.
                  </FieldDescription>
                ) : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="task">Task</FieldLabel>
                <Textarea id="task" name="task" required maxLength={4000} rows={4} />
              </Field>
              <Button type="submit" disabled={recipeList.length === 0}>
                <Play />
                Start
              </Button>
            </FieldGroup>
          </form>
        </aside>

        <div className="space-y-8">
          {runs.length === 0 ? (
            <p className="rounded-lg border p-4 text-paragraph text-muted-foreground">
              No runs yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Run</TableHead>
                  <TableHead>Recipe</TableHead>
                  <TableHead>Task</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>PR</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((r) => {
                  const pr = prUrl(r.pr);
                  return (
                    <TableRow key={r.run_id}>
                      <TableCell className="font-mono text-paragraph-sm">{r.run_id}</TableCell>
                      <TableCell>{r.recipe}</TableCell>
                      <TableCell className="max-w-64 truncate" title={r.task}>
                        {r.task}
                      </TableCell>
                      <TableCell>{r.state}</TableCell>
                      <TableCell title={r.reason}>
                        {r.status === 'waiting' ? (
                          <Link href="/inbox">
                            <RunStatus status={r.status} />
                          </Link>
                        ) : (
                          <RunStatus status={r.status} />
                        )}
                      </TableCell>
                      <TableCell>
                        {pr ? (
                          <a href={pr} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                            {pr.replace('https://github.com/', '')}
                          </a>
                        ) : (
                          r.pr
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}

          <div className="space-y-3">
            <h2 className="text-headline-sm">Requests</h2>
            {requests.length === 0 ? (
              <p className="text-paragraph-sm text-muted-foreground">None yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Made</TableHead>
                    <TableHead>Kind</TableHead>
                    <TableHead>Run</TableHead>
                    <TableHead>Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {requests.map((q) => (
                    <TableRow key={q.id}>
                      <TableCell className="text-muted-foreground">{when.format(q.created_at)}</TableCell>
                      <TableCell>{q.kind}</TableCell>
                      <TableCell className="font-mono text-paragraph-sm">{q.run_id}</TableCell>
                      <TableCell className="max-w-96 whitespace-normal">
                        {!q.applied_at ? (
                          <Badge variant="secondary">pending</Badge>
                        ) : q.error ? (
                          <span className="text-destructive">{q.error}</span>
                        ) : (
                          <span className="text-muted-foreground">applied</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
