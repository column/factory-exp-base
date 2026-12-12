'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { History, NotebookPen, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { noteHistory, readNote, removeNote, renameNote, writeNote } from '@/app/actions';
import { InlineEdit } from '@/components/inline-edit';
import { Markdown } from '@/components/markdown';
import { Textarea } from '@/components/textarea';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import type { Note, NoteInfo, NoteVersion } from '@/lib/api';
import { ago } from '@/lib/time';
import { TEMPLATES, type Template } from '@/lib/templates';
import { cn } from '@/lib/utils';

type Doc = Note & { action?: NoteVersion['action'] };

// Notebook is a scope's notebook (a project's, an agent's or the whole
// factory's) to browse and edit: its documents down the left, the open one
// on the right, drawn as markdown or JSON, with its history. Agents keep
// these through the API and organize them however they like; the person
// can read, edit, rename and delete them here. who names each writer
// ('person' or 'agent:<id>').
export function Notebook({ scope, notes, who }: { scope: string; notes: NoteInfo[]; who: Record<string, string> }) {
  const [open, setOpen] = useState<number | undefined>(notes[0]?.id);
  const [doc, setDoc] = useState<Doc>();
  const [version, setVersion] = useState<number>(); // an old version being read
  const [draft, setDraft] = useState<string>(); // the body being edited
  const [creating, setCreating] = useState<Template>(); // the template a new document starts from
  const [pending, start] = useTransition();
  // A document just made here is open before the page's list has it.
  const made = useRef<number>(undefined);
  // The template picked, until its menu has closed and given focus back.
  const picked = useRef<Template>(undefined);
  const listed = notes.find((n) => n.id === open);
  if (listed && made.current === open) made.current = undefined;
  const info = listed ?? (doc && doc.id === open && made.current === open ? doc : undefined);
  const now = new Date();

  // Only the latest read lands, so a slow one can't replace what was
  // picked after it.
  const reads = useRef(0);
  const load = (id: number, v?: number) => {
    const n = ++reads.current;
    start(async () => {
      const r = await readNote(id, v);
      if (n !== reads.current) return;
      if ('error' in r) toast.error(r.error);
      else setDoc(r);
    });
  };

  // Open the newest version when another document is picked, or when an
  // agent writes the open one while the person isn't editing or reading an
  // old version.
  useEffect(() => {
    if (open === undefined || !info) {
      if (open !== undefined && !info && notes.length) setOpen(notes[0].id);
      setDoc(undefined);
      return;
    }
    if (version !== undefined || draft !== undefined) return;
    if (doc?.id === open && doc.version === info.version && !doc.action) return;
    load(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, info?.version, notes.length]);

  const pick = (id: number) => {
    if (draft !== undefined && !confirm('Discard your changes?')) return;
    setDraft(undefined);
    setVersion(undefined);
    setOpen(id);
  };

  const create = (name: string) => {
    const body = creating?.body(scope) ?? '';
    setCreating(undefined);
    name = name.trim();
    if (!name) return;
    start(async () => {
      const json = !body && name.endsWith('.json');
      const r = await writeNote({ scope, name }, json ? 'json' : 'markdown', json ? '{}' : body);
      if ('error' in r) return void toast.error(r.error);
      const fresh = await readNote(r.id);
      if ('error' in fresh) return void toast.error(fresh.error);
      made.current = r.id;
      setVersion(undefined);
      setDoc(fresh);
      setOpen(r.id);
      setDraft(fresh.body);
    });
  };

  const save = () => {
    if (!doc || draft === undefined) return;
    start(async () => {
      const r = await writeNote({ id: doc.id, base: doc.version }, doc.format, draft);
      if ('error' in r) {
        // Written meanwhile: show what's there now and keep the draft, so a
        // second save replaces it.
        if (/changed since/.test(r.error)) {
          const fresh = await readNote(doc.id);
          if (!('error' in fresh)) setDoc(fresh);
          toast.error('It changed while you were editing. Save again to replace it.');
        } else toast.error(r.error);
        return;
      }
      setDraft(undefined);
      setDoc({ ...doc, body: draft, version: r.version, updated_by: 'person', updated_at: new Date(), size: draft.length });
    });
  };

  const restore = () => {
    if (!doc || !info) return;
    start(async () => {
      const r = await writeNote({ id: doc.id, base: info.version }, doc.format, doc.body);
      if ('error' in r) return void toast.error(r.error);
      setVersion(undefined);
      load(doc.id);
    });
  };

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-52 shrink-0 flex-col border-r">
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <span className="text-paragraph-sm text-muted-foreground">
            {notes.length ? `${notes.length} ${notes.length === 1 ? 'document' : 'documents'}` : 'Notebook'}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-xs" variant="muted" title="New document">
                <Plus />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(e) => {
                if (!picked.current) return;
                e.preventDefault();
                setCreating(picked.current);
                picked.current = undefined;
              }}
            >
              {TEMPLATES.map((t) => (
                <DropdownMenuItem key={t.label} onSelect={() => (picked.current = t)}>
                  {t.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {creating ? (
          <input
            key={creating.label}
            autoFocus
            defaultValue={creating.name}
            placeholder="Name, then Enter"
            maxLength={200}
            aria-label="New document name"
            onBlur={(e) => create(e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.currentTarget.value = '';
                e.currentTarget.blur();
              }
            }}
            className="mx-2 mb-1 rounded-md bg-background px-2 py-1 text-paragraph-sm ring-1 ring-primary outline-none"
          />
        ) : null}
        <nav className="min-h-0 flex-1 overflow-y-auto px-1 pb-2" aria-label="Documents">
          {notes.map((n) => {
            const slash = n.name.lastIndexOf('/');
            return (
              <button
                key={n.id}
                type="button"
                onClick={() => pick(n.id)}
                aria-current={n.id === open || undefined}
                className="block w-full rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted/60 focus-visible:ring-1 focus-visible:ring-primary aria-[current]:bg-muted"
              >
                <span className="block truncate text-paragraph-sm" title={n.name}>
                  {slash > 0 ? <span className="text-muted-foreground">{n.name.slice(0, slash + 1)}</span> : null}
                  {n.name.slice(slash + 1)}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {ago(n.updated_at, now)} ago · {who[n.updated_by] ?? n.updated_by}
                </span>
              </button>
            );
          })}
        </nav>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        {!info ? (
          <Empty className="m-auto">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <NotebookPen />
              </EmptyMedia>
              <EmptyTitle>Nothing kept here yet</EmptyTitle>
              <EmptyDescription>Agents keep what others need to know here: decisions, state, people, plans.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <header className="flex items-start gap-2 border-b px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <h3 className="flex text-paragraph font-medium">
                  <InlineEdit
                    key={info.name}
                    value={info.name}
                    label="Document name"
                    maxLength={200}
                    save={async (name) => {
                      if (!name) return;
                      const r = await renameNote(info.id, name, info.version);
                      if ('error' in r) return r;
                    }}
                  />
                </h3>
                <p className="flex items-center gap-1.5 truncate text-paragraph-sm text-muted-foreground">
                  {info.format === 'json' ? <Badge variant="outline">JSON</Badge> : null}
                  {version !== undefined && doc ? (
                    <span>
                      Version {doc.version} of {info.version}, {doc.action === 'rename' ? 'renamed' : 'written'} by {who[doc.updated_by] ?? doc.updated_by}{' '}
                      {ago(doc.updated_at, now)} ago
                    </span>
                  ) : (
                    <span>
                      Edited {ago(info.updated_at, now)} ago by {who[info.updated_by] ?? info.updated_by}
                    </span>
                  )}
                </p>
              </div>
              {draft !== undefined ? (
                <>
                  <Button size="xs" variant="secondary" onClick={() => setDraft(undefined)} disabled={pending}>
                    Cancel
                  </Button>
                  <Button size="xs" onClick={save} disabled={pending}>
                    Save
                  </Button>
                </>
              ) : version !== undefined ? (
                <>
                  <Button size="xs" variant="secondary" onClick={() => (setVersion(undefined), load(info.id))}>
                    Back to latest
                  </Button>
                  <Button size="xs" onClick={restore} disabled={pending || !doc || doc.action === 'delete'}>
                    Restore
                  </Button>
                </>
              ) : (
                <>
                  <Button size="icon-xs" variant="muted" title="Edit" disabled={!doc} onClick={() => doc && setDraft(doc.body)}>
                    <Pencil />
                  </Button>
                  <HistoryMenu key={info.id} id={info.id} who={who} now={now} onPick={(v) => (setVersion(v), load(info.id, v))} />
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button size="icon-xs" variant="muted" title="Delete">
                        <Trash2 />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete {info.name}?</AlertDialogTitle>
                        <AlertDialogDescription>Agents won’t find it anymore. Its history is kept.</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() =>
                            start(async () => {
                              const r = await removeNote(info.id, info.version);
                              if ('error' in r) toast.error(r.error);
                            })
                          }
                        >
                          Delete
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </>
              )}
            </header>
            <div className={cn('min-h-0 flex-1 overflow-y-auto', draft === undefined && 'px-4 py-3')}>
              {draft !== undefined ? (
                <Textarea
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
                    if (e.key === 'Escape') setDraft(undefined);
                  }}
                  aria-label={`Edit ${info.name}`}
                  className="h-full min-h-full resize-none rounded-none border-0 font-mono text-[12px] leading-relaxed shadow-none focus-visible:ring-0"
                />
              ) : !doc || doc.id !== info.id ? null : doc.format === 'json' ? (
                <pre className="font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{pretty(doc.body)}</pre>
              ) : doc.body.trim() ? (
                <Markdown text={doc.body} />
              ) : (
                <p className="text-paragraph-sm text-muted-foreground">Empty.</p>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

// HistoryMenu lists a document's versions, loaded when it opens.
function HistoryMenu({ id, who, now, onPick }: { id: number; who: Record<string, string>; now: Date; onPick: (v: number) => void }) {
  const [versions, setVersions] = useState<NoteVersion[]>();
  const reads = useRef(0);
  return (
    <DropdownMenu
      onOpenChange={async (o) => {
        if (!o) return;
        const n = ++reads.current;
        setVersions(undefined);
        const r = await noteHistory(id);
        if (n === reads.current) setVersions('error' in r ? [] : r);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button size="icon-xs" variant="muted" title="History">
          <History />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
        <DropdownMenuLabel>History</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {versions === undefined ? (
          <DropdownMenuItem disabled>Loading…</DropdownMenuItem>
        ) : (
          versions.map((v, i) => (
            <DropdownMenuItem key={v.version} disabled={i === 0} onSelect={() => onPick(v.version)} className="flex-col items-start gap-0">
              <span className="text-paragraph-sm">
                Version {v.version}
                {i === 0 ? ' · current' : ''}
                {v.action === 'rename' ? ` · renamed to ${v.name}` : ''}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {who[v.by] ?? v.by} · {ago(v.at, now)} ago
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}
