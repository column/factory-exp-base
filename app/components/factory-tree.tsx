'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Bot, ChevronRight, FolderClosed, NotebookPen, UserRound } from 'lucide-react';

import { PANELS } from '@/components/param-link';
import { statusWord } from '@/components/run-status';
import { ago } from '@/lib/time';
import { cn } from '@/lib/utils';
import type { Status } from '@/lib/brief';
import { foldTasks, type Dot, type Tree, type TreeProject, type TreeTask } from '@/lib/view';

// FactoryTree is the person's factory as a hierarchy to explore: them and
// their chief of staff at the root, then each project with its lead, its
// tasks, and each task's agent and step. Every level folds; a dot shows
// the most urgent thing under a node, so a task waiting on the person
// marks its project and the root. Each node reads in a line: its brief's
// status, or why a task stopped. Clicking a node opens its side panel.
// Arrow keys move between nodes and fold them; Enter opens one. A node
// opened from a link, such as ?turn=, is unfolded to and scrolled into
// view. actions sit in the header, such as New project and New agent.
export function FactoryTree({ tree, person, at, actions }: { tree: Tree; person: string; at: string; actions?: React.ReactNode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      setFolds(JSON.parse(localStorage.getItem(FOLDS) ?? '{}'));
    } catch {
      // nothing kept
    }
  }, []);
  const selection = ['turn', 'run', 'proj', 'agent'].map((k) => params.get(k) ?? '').join(' ');
  useEffect(() => {
    const keys = ancestors(tree, params);
    if (!keys.length) return;
    setFolds((f) => {
      if (keys.every((k) => f[k])) return f;
      const next = { ...f, ...Object.fromEntries(keys.map((k) => [k, true])) };
      localStorage.setItem(FOLDS, JSON.stringify(next));
      return next;
    });
    requestAnimationFrame(() => document.querySelector('[role=tree] [aria-selected=true] [data-node]')?.scrollIntoView({ block: 'nearest' }));
    // Only when what is selected changes: the person's own folds win after.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);
  // The server's time, so the page hydrates with the same ages it drew.
  const now = new Date(at);

  const href = (set: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const k of [...PANELS, 'project']) p.delete(k);
    for (const [k, v] of Object.entries(set)) p.set(k, v);
    return `${pathname}?${p}`;
  };
  const current = (set: Record<string, string>) => Object.entries(set).every(([k, v]) => params.get(k) === v);
  // A node is open by default when something under it is moving or needs
  // the person; the person's own folds win, and are kept.
  const isOpen = (key: string, byDefault: boolean) => folds[key] ?? byDefault;
  const fold = (key: string, open: boolean) =>
    setFolds((f) => {
      const next = { ...f, [key]: open };
      localStorage.setItem(FOLDS, JSON.stringify(next));
      return next;
    });

  const node = (n: NodeProps) => <Node key={n.id} {...n} href={href} current={current} isOpen={isOpen} fold={fold} />;
  const counts = count(tree);
  const rootOpen = isOpen('root', true);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-node]')];
        const i = rows.indexOf(document.activeElement as HTMLElement);
        if (i < 0) return;
        e.preventDefault();
        rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
      }}
    >
      <header className="flex items-center gap-3 border-b px-4 py-2.5">
        <h2 className="text-paragraph font-medium">Your factory</h2>
        <p className="flex min-w-0 flex-1 items-center gap-3 truncate text-paragraph-sm text-muted-foreground">
          {counts.you ? <Count dot="you" n={counts.you} label="need you" /> : null}
          {counts.failed ? <Count dot="failed" n={counts.failed} label="failed" /> : null}
          {counts.lead ? <Count dot="lead" n={counts.lead} label="with leads" /> : null}
          {counts.working ? <Count dot="working" n={counts.working} label="working" /> : null}
          {!tree.dot ? <span>Quiet</span> : null}
        </p>
        {actions}
      </header>
      <ul role="tree" aria-label="Your factory" className="min-h-0 flex-1 overflow-y-auto p-3">
        <li role="treeitem" aria-expanded={rootOpen}>
          <div
            className="flex h-8 items-center gap-1.5 px-1"
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' && !rootOpen) fold('root', true);
              else if (e.key === 'ArrowLeft' && rootOpen) fold('root', false);
              else return;
              e.preventDefault();
            }}
          >
            <button
              type="button"
              tabIndex={-1}
              aria-label={rootOpen ? 'Fold' : 'Unfold'}
              onClick={() => fold('root', !rootOpen)}
              className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground"
            >
              <ChevronRight className={cn('size-3.5 transition-transform duration-150', rootOpen && 'rotate-90')} />
            </button>
            <DotMark dot={tree.dot} />
            <Link
              data-node
              href={href({ notebook: 'factory' })}
              scroll={false}
              title="Your factory's notebook"
              className={rowLink(current({ notebook: 'factory' }))}
            >
              <UserRound className="size-3.5 text-muted-foreground" />
              <span className="font-medium">{person}</span>
              <NotebookPen className="size-3 text-muted-foreground" />
            </Link>
            {tree.chief ? (
              <>
                <span className="h-px w-3 bg-border" aria-hidden />
                <Link
                  data-node
                  href={href({ agent: String(tree.chief.id) })}
                  scroll={false}
                  className={rowLink(current({ agent: String(tree.chief.id) }))}
                >
                  <Bot className="size-3.5 text-muted-foreground" />
                  <span>{tree.chief.name}</span>
                  {tree.chief.session_id ? null : <span className="text-muted-foreground">starting</span>}
                </Link>
              </>
            ) : null}
            <StatusText status={tree.status} />
          </div>
          {!rootOpen ? null : tree.projects.length ? (
            <ul role="group">
              {tree.projects.map((p) => (
                <ProjectNode key={p.effort || '-'} project={p} node={node} now={now} />
              ))}
            </ul>
          ) : (
            <p className="py-2 pl-7 text-paragraph-sm text-muted-foreground">No projects yet. Ask your chief of staff to start one.</p>
          )}
        </li>
      </ul>
    </div>
  );
}

const FOLDS = 'factory-tree-folds';

// ancestors are the nodes to unfold to show what the params select: a
// task's agent (?turn=) under its task, a task (?run=) under its project,
// and its project's done fold if it finished, and a project or agent under
// the root.
function ancestors(tree: Tree, params: URLSearchParams): string[] {
  const turn = params.get('turn');
  const id = turn ?? params.get('run');
  const p = id ? tree.projects.find((p) => p.tasks.some((t) => t.run_id === id)) : undefined;
  if (p) {
    const done = foldTasks(p.tasks).done.some((t) => t.run_id === id);
    return ['root', `p:${p.effort}`, ...(done ? [`d:${p.effort}`] : []), ...(turn ? [`t:${turn}`] : [])];
  }
  return params.get('proj') || params.get('agent') ? ['root'] : [];
}

function ProjectNode({ project: p, node, now }: { project: TreeProject; node: (n: NodeProps) => React.ReactNode; now: Date }) {
  const key = `p:${p.effort}`;
  const busy = p.tasks.some((t) => t.dot);
  const { live, done } = foldTasks(p.tasks);
  return node({
    id: key,
    dot: p.dot,
    byDefault: busy,
    open: p.project ? { proj: String(p.project.id) } : undefined,
    label: (
      <>
        <FolderClosed className="size-3.5 shrink-0 text-muted-foreground" />
        <span className={cn('truncate font-medium', !p.project && 'text-muted-foreground')}>{p.effort || 'Unfiled'}</span>
      </>
    ),
    status: p.status,
    extra: p.lead ? (
      <Leaf set={{ agent: String(p.lead.id) }} title="Open its lead">
        <Bot className="size-3.5 shrink-0" />
        <span className="truncate">{p.lead.name}</span>
        {p.lead.session_id ? null : <span>· starting</span>}
      </Leaf>
    ) : null,
    meta: p.tasks.length ? `${p.tasks.length} ${p.tasks.length === 1 ? 'task' : 'tasks'}` : 'no tasks',
    children: p.tasks.length
      ? [
          ...live.map((t) => <TaskNode key={t.run_id} task={t} node={node} now={now} />),
          ...(done.length
            ? [
                node({
                  id: `d:${p.effort}`,
                  dot: done.some((t) => t.dot === 'failed') ? 'failed' : undefined,
                  label: <span className="text-muted-foreground">done ({done.length})</span>,
                  children: done.map((t) => <TaskNode key={t.run_id} task={t} node={node} now={now} />),
                }),
              ]
            : []),
        ]
      : null,
    after: p.older ? (
      <p className="py-1 pl-7 text-paragraph-sm text-muted-foreground">
        and {p.older} older {p.older === 1 ? 'task' : 'tasks'}
      </p>
    ) : null,
  });
}

function TaskNode({ task: t, node, now }: { task: TreeTask; node: (n: NodeProps) => React.ReactNode; now: Date }) {
  const a = t.agent;
  return node({
    id: `t:${t.run_id}`,
    dot: t.dot,
    byDefault: !!a,
    open: { run: t.run_id },
    label: (
      <span className="truncate" title={t.description}>
        {t.name}
      </span>
    ),
    status: t.reason && (t.status === 'waiting' || t.dot === 'failed') ? { text: t.reason, you: t.dot === 'you' } : undefined,
    meta:
      t.dot === 'lead'
        ? 'with lead'
        : t.status === 'running'
          ? `at ${t.state}`
          : t.status === 'waiting'
            ? statusWord(t.status)
            : `${statusWord(t.status)} ${ago(t.updated_at, now)} ago`,
    metaTone: t.dot === 'you' ? 'text-primary' : t.dot === 'failed' ? 'text-destructive' : undefined,
    children: a
      ? [
          node({
            id: `a:${t.run_id}`,
            open: { turn: t.run_id },
            label: (
              <>
                <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{a.role ?? 'script'}</span>
                <span className="truncate text-muted-foreground">at {a.state}</span>
              </>
            ),
            meta: `${a.status} ${ago(a.started_at, now)}`,
          }),
        ]
      : null,
  });
}

type NodeProps = {
  id: string;
  dot?: Dot;
  byDefault?: boolean;
  open?: Record<string, string>; // the side panel a click opens
  label: React.ReactNode;
  status?: Status; // the node in a line, beside its label
  extra?: React.ReactNode;
  meta?: string;
  metaTone?: string;
  children?: React.ReactNode[] | null;
  after?: React.ReactNode;
};

// Node is one row of the tree, drawn with an elbow from its parent's line,
// and its children below it when open.
function Node({
  id,
  dot,
  byDefault = false,
  open,
  label,
  status,
  extra,
  meta,
  metaTone,
  children,
  after,
  href,
  current,
  isOpen,
  fold,
}: NodeProps & {
  href: (set: Record<string, string>) => string;
  current: (set: Record<string, string>) => boolean;
  isOpen: (key: string, byDefault: boolean) => boolean;
  fold: (key: string, open: boolean) => void;
}) {
  const has = !!children?.length;
  const expanded = has && isOpen(id, byDefault);
  const selected = !!open && current(open);
  return (
    <li
      role="treeitem"
      aria-expanded={has ? expanded : undefined}
      aria-selected={selected}
      className="relative pl-6 before:absolute before:top-0 before:left-3 before:h-full before:border-l before:border-border last:before:h-4 after:absolute after:top-4 after:left-3 after:w-3 after:border-t after:border-border"
    >
      <div
        className={cn('group flex h-8 items-center gap-1.5 rounded-md px-1', selected ? 'bg-muted' : 'hover:bg-muted/50')}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' && has && !expanded) fold(id, true);
          else if (e.key === 'ArrowLeft' && expanded) fold(id, false);
          else return;
          e.preventDefault();
        }}
      >
        {has ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={expanded ? 'Fold' : 'Unfold'}
            onClick={() => fold(id, !expanded)}
            className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground"
          >
            <ChevronRight className={cn('size-3.5 transition-transform duration-150', expanded && 'rotate-90')} />
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <DotMark dot={dot} />
        {open ? (
          <Link data-node href={href(open)} scroll={false} className={rowLink(selected, 'min-w-0 flex-1')}>
            <span className={`flex min-w-0 items-center gap-1.5 ${status ? 'max-w-[55%] shrink-0' : ''}`}>{label}</span>
            <StatusText status={status} />
          </Link>
        ) : (
          <span data-node tabIndex={0} onClick={has ? () => fold(id, !expanded) : undefined} className={rowLink(false, 'min-w-0 flex-1')}>
            <span className={`flex min-w-0 items-center gap-1.5 ${status ? 'max-w-[55%] shrink-0' : ''}`}>{label}</span>
            <StatusText status={status} />
          </span>
        )}
        {extra}
        {meta ? <span className={`shrink-0 text-paragraph-sm tabular-nums ${metaTone ?? 'text-muted-foreground'}`}>{meta}</span> : null}
      </div>
      {expanded ? <ul role="group">{children}</ul> : null}
      {expanded || !has ? after : null}
    </li>
  );
}

// Leaf is a link inside a row to a node of its own, such as a project's
// lead.
function Leaf({ set, title, children }: { set: Record<string, string>; title: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const p = new URLSearchParams(params);
  for (const k of [...PANELS, 'project']) p.delete(k);
  for (const [k, v] of Object.entries(set)) p.set(k, v);
  const selected = Object.entries(set).every(([k, v]) => params.get(k) === v);
  return (
    <Link
      data-node
      href={`${pathname}?${p}`}
      scroll={false}
      title={title}
      // Not cn: tailwind-merge takes the kit's text-paragraph-sm for a color.
      className={`flex max-w-[45%] min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-paragraph-sm outline-none hover:bg-background hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary ${
        selected ? 'bg-background text-foreground ring-1 ring-border' : 'text-muted-foreground'
      }`}
    >
      {children}
    </Link>
  );
}

// rowLink styles a node's link. Not cn: tailwind-merge takes the kit's
// text-paragraph for a color and drops it.
const rowLink = (selected: boolean, extra = '') =>
  `flex items-center gap-1.5 rounded-sm px-1 text-paragraph outline-none focus-visible:ring-1 focus-visible:ring-primary ${selected ? 'text-foreground' : ''} ${extra}`;

// StatusText is a node's line: muted, or blue when it needs the person.
// Not cn: tailwind-merge takes the kit's text-paragraph-sm for a color.
function StatusText({ status }: { status?: Status }) {
  if (!status) return null;
  return (
    <span
      title={status.text}
      className={`min-w-0 flex-1 truncate text-paragraph-sm ${status.you ? 'text-primary' : 'text-muted-foreground'}`}
    >
      {status.text}
    </span>
  );
}

const DOT: Record<Dot, string> = {
  you: 'size-2 bg-primary',
  failed: 'size-2 bg-destructive',
  lead: 'size-2 border border-primary',
  working: 'size-1.5 bg-success',
};

const DOT_WORDS: Record<Dot, string> = { you: 'needs you', failed: 'failed', lead: 'with the lead', working: 'working' };

// DotMark is a node's status: color only where it matters.
function DotMark({ dot }: { dot?: Dot }) {
  return (
    <span className="grid size-3 shrink-0 place-items-center" title={dot ? DOT_WORDS[dot] : undefined}>
      <span className={cn('rounded-full', dot ? DOT[dot] : 'size-1.5 bg-gray-300')} />
      {dot ? <span className="sr-only">{DOT_WORDS[dot]}</span> : null}
    </span>
  );
}

function Count({ dot, n, label }: { dot: Dot; n: number; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <DotMark dot={dot} />
      {n} {label}
    </span>
  );
}

function count(tree: Tree): Record<Dot, number> {
  const c: Record<Dot, number> = { you: 0, failed: 0, lead: 0, working: 0 };
  for (const p of tree.projects) for (const t of p.tasks) if (t.dot) c[t.dot]++;
  return c;
}
